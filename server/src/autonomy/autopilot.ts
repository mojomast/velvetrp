/**
 * The autopilot driver: everything a game master would otherwise click between player turns.
 *
 * The server decides what is due and issues ordinary idempotent repository commands. No function here
 * trusts model output for a mechanic, and every entry point swallows its own failures so that a
 * player's turn never depends on the driver succeeding.
 */
import type { Repository } from "../repo/index.js";
import { getRepositoryDatabase } from "../repo/repoContext.js";
import { getM15ActorRevision } from "../repo/actorResource/m15Protocol.js";
import * as read from "../repo/autopilotReadRepo.js";
import type { WorldEffect } from "@velvet/contracts";

export const AUTOPILOT_MAX_COMBAT_STEPS = 24;
const END_KEY = "autopilot-end-combat:";
const OUTCOME_KEY = "combat-outcome:";
const RECOVERY_MINUTES = 480;

export interface AutopilotTurn {
  turnId: string;
  campaignId: string;
  sessionId: string;
  actorId: string;
  createdAt: string;
}

export function isAutonomous(repository: Repository, campaignId: string): boolean {
  try {
    const principal = read.gmPrincipalOf(getRepositoryDatabase(), campaignId);
    return principal !== null && repository.getCampaignAutonomy(principal, campaignId).level !== "assisted";
  } catch {
    return false;
  }
}

/** The hold a dead character's declaration receives at every autonomy level. */
export function deadActorHold(campaignId: string, actorId: string) {
  try {
    if (!read.isActorDead(getRepositoryDatabase(), campaignId, actorId)) return null;
  } catch {
    return null;
  }
  return {
    reason: "campaign-over-for-character" as const,
    message:
      "This character has died, and their part in the story is over. Create or choose another character to keep playing.",
    suggestedNextStep: null,
    suggestedCandidateId: null,
  };
}

const down = (status: string) => ["unconscious", "stable", "dead", "defeated"].includes(status);
function partyDefeated(combatants: readonly read.AutopilotCombatant[]): boolean {
  const allies = combatants.filter((value) => value.team === "allies");
  return (
    !allies.some((value) => value.status === "active") &&
    allies.some((value) => down(value.status)) &&
    combatants.some((value) => value.team === "enemies" && value.status === "active")
  );
}

/**
 * Plays every server-owned step of the room's encounter until a player has a decision to make or the
 * fight is over: enemy turns, a dying character's death save, ending a spent player turn, then ending
 * the encounter, paying rewards and recording the world outcome.
 */
export function advanceCombat(repository: Repository, campaignId: string, sessionId: string): void {
  if (!isAutonomous(repository, campaignId)) return;
  try {
    const db = getRepositoryDatabase();
    const gm = read.gmPrincipalOf(db, campaignId)!;
    for (let step = 0; step < AUTOPILOT_MAX_COMBAT_STEPS; step += 1) {
      const encounter = read.activeEncounterOf(db, campaignId, sessionId);
      if (!encounter) break;
      const { encounterId, revision } = encounter;
      const current = encounter.combatants.find((value) => value.combatantId === encounter.currentCombatantId);
      if (!current || partyDefeated(encounter.combatants)) {
        repository.endCombat(gm, encounterId, {
          expectedRevision: revision,
          idempotencyKey: `${END_KEY}${encounterId}`,
        });
        break;
      }
      if (current.kind === "enemy") {
        repository.executeCombatEnemyTurn(gm, encounterId, {
          expectedRevision: revision,
          idempotencyKey: `autopilot-enemy:${encounterId}:${revision}`,
        });
        continue;
      }
      const state = repository.getCombatState(gm, encounterId);
      // Dying is not a choice, and a turn whose action is spent has nothing left to decide.
      const forced =
        current.status === "unconscious"
          ? { legalActionId: "death-save", kind: "death" }
          : state?.turnEconomy && !state.turnEconomy.action.available
            ? { legalActionId: "end-turn", kind: "end" }
            : null;
      if (!forced) break;
      repository.resolveCombatAction(gm, encounterId, {
        legalActionId: forced.legalActionId,
        targetIds: [],
        choices: [],
        expectedRevision: revision,
        idempotencyKey: `autopilot-${forced.kind}:${encounterId}:${revision}`,
      });
    }
  } catch {
    // A refused command leaves durable state as it was; the next turn settles it again.
  }
  try {
    const db = getRepositoryDatabase();
    for (const encounterId of read.unsettledEncounters(db, campaignId, sessionId, END_KEY, OUTCOME_KEY))
      settleOutcome(repository, campaignId, sessionId, encounterId);
  } catch {
    // Settlement is re-derived from the completed encounter on the next call.
  }
}

function claimRewards(repository: Repository, campaignId: string, encounterId: string, gm: string): void {
  const db = getRepositoryDatabase();
  for (const reward of repository.listCombatRewards(gm, encounterId) ?? []) {
    if (reward.claim.state !== "unclaimed") continue;
    const identity = `autopilot:${reward.rewardBundleId}`.slice(0, 128);
    try {
      repository.claimCombatReward(
        read.controllerOf(db, campaignId, reward.recipientActorId) ?? gm,
        encounterId,
        reward.rewardBundleId,
        {
          rewardClaimId: identity,
          expectedRevision: read.combatRevisionOf(db, encounterId),
          idempotencyKey: identity,
        },
      );
    } catch {
      // An unclaimable bundle stays visible for the player to claim by hand.
    }
  }
}

function settleOutcome(repository: Repository, campaignId: string, sessionId: string, encounterId: string): void {
  const db = getRepositoryDatabase();
  const gm = read.gmPrincipalOf(db, campaignId)!;
  const combatants = read.combatantsOf(db, encounterId);
  const effects: WorldEffect[] = [];
  const defeat = partyDefeated(combatants);
  if (!defeat) claimRewards(repository, campaignId, encounterId, gm);
  for (const enemy of combatants) {
    if (enemy.kind !== "enemy" || !["defeated", "dead"].includes(enemy.status)) continue;
    const npcId = read.npcBehindCombatant(db, campaignId, sessionId, enemy.combatantId);
    if (npcId && repository.isNpcAvailable(campaignId, npcId))
      effects.push({ kind: "entity.status", entityKind: "npc", entityId: npcId, status: "dead" });
  }
  if (defeat) {
    const foe = combatants.find((value) => value.team === "enemies" && value.status === "active")!.name;
    const survivors = combatants.filter(
      (value) => value.team === "allies" && value.actorId && ["unconscious", "stable"].includes(value.status),
    );
    for (const survivor of survivors) {
      const actorId = survivor.actorId!;
      if (read.healthOf(db, campaignId, actorId) !== 0) continue;
      repository.mutateActorResource(gm, {
        type: "set_actor_resource",
        campaignId,
        actorId,
        resourceId: "health",
        current: 1,
        expectedRevision: getM15ActorRevision(db, campaignId, actorId),
        idempotencyKey: `autopilot-recover:${encounterId}:${actorId}`.slice(0, 128),
      });
    }
    if (survivors.length) effects.push({ kind: "time.advance", minutes: RECOVERY_MINUTES });
    effects.push({
      kind: "fact.set",
      subjectKind: "campaign",
      subjectId: campaignId,
      predicate: survivors.length ? "party-defeated" : "party-slain",
      value: (survivors.length
        ? `The party was defeated by ${foe} and left for dead`
        : `The party was slain by ${foe}`
      ).slice(0, 300),
      visibility: "public",
      significance: "major",
    });
  }
  repository.applyWorldEffects(gm, {
    campaignId,
    sessionId,
    actorId: null,
    origin: "combat",
    sourceId: encounterId,
    idempotencyKey: `${OUTCOME_KEY}${encounterId}`,
    effects: effects.slice(0, 6),
  });
}

/** Fires clocks and scheduled events for any world time that has passed since the last tick. */
export function tickWorld(repository: Repository, campaignId: string, sessionId: string): void {
  try {
    const db = getRepositoryDatabase();
    const gm = read.gmPrincipalOf(db, campaignId);
    if (!gm) return;
    const elapsed = read.elapsedMinutesOf(db, campaignId, sessionId);
    const ticked = read.lastTickedMinutes(db, campaignId, sessionId);
    if (ticked !== null && elapsed <= ticked) return;
    // The first tick of a room only records where its clock stands.
    const from = ticked ?? elapsed;
    repository.tickWorldTime(gm, campaignId, sessionId, from, elapsed, `room:${sessionId}:${from}:${elapsed}`);
  } catch {
    // The same range is retried by the next turn.
  }
}

/** Server work owed before a turn is planned: elapsed world time, then any unfinished combat steps. */
export function settleRoom(repository: Repository, campaignId: string, sessionId: string): void {
  tickWorld(repository, campaignId, sessionId);
  advanceCombat(repository, campaignId, sessionId);
}

/** After a player's combat command: play the opposition's reply before anyone narrates it. */
export function afterCombatCommand(repository: Repository, campaignId: string, encounterId: string): void {
  try {
    const sessionId = read.sessionOfEncounter(getRepositoryDatabase(), encounterId);
    if (sessionId) advanceCombat(repository, campaignId, sessionId);
  } catch {
    // The committed player command stands regardless.
  }
}

interface EnemyResolution {
  actingCombatantId: string;
  kind: string;
  outcomes: Array<{
    kind: string;
    targetId: string;
    hit?: boolean;
    applied?: number;
    statusAfter?: string;
    roll?: number;
  }>;
}

/** Compact, player-safe lines describing what the driver resolved during this turn. */
export function combatFacts(campaignId: string, sessionId: string, since: string): string[] {
  try {
    const db = getRepositoryDatabase();
    const lines: string[] = [];
    for (const receipt of read.driverCombatReceiptsSince(db, campaignId, sessionId, since)) {
      const combatants = read.combatantsOf(db, receipt.encounterId);
      const nameOf = (id: string) => combatants.find((value) => value.combatantId === id)?.name ?? "someone";
      if (receipt.key.startsWith(END_KEY)) {
        lines.push(
          partyDefeated(combatants)
            ? "The party has been defeated."
            : `The fight is over.${combatants.some((value) => value.team === "enemies" && ["defeated", "dead"].includes(value.status)) ? " Your side stands victorious." : ""}`,
        );
        continue;
      }
      const resolution = (receipt.result as { resolution?: EnemyResolution }).resolution;
      if (!resolution || receipt.key.startsWith("autopilot-end:")) continue;
      const actor = nameOf(resolution.actingCombatantId);
      for (const outcome of resolution.outcomes) {
        if (outcome.kind === "damage") {
          const target = nameOf(outcome.targetId);
          const fell = outcome.statusAfter && down(outcome.statusAfter) ? ` ${target} falls.` : "";
          lines.push(
            outcome.hit
              ? `${actor} hits ${target} for ${outcome.applied ?? 0} damage.${fell}`
              : `${actor} misses ${target}.`,
          );
        } else if (outcome.kind === "survival") lines.push(`${actor} makes a death saving throw.`);
      }
    }
    return lines.slice(-12);
  } catch {
    return [];
  }
}
