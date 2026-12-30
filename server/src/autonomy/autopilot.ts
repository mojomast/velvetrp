/**
 * The autopilot driver: everything a game master would otherwise click between player turns.
 *
 * The server decides what is due and issues ordinary idempotent repository commands. No function here
 * trusts model output for a mechanic, and every entry point swallows its own failures so that a
 * player's turn never depends on the driver succeeding.
 */
import type { StuntResult } from "../repo/encounter/stunts.js";
import type { Repository } from "../repo/index.js";
import { getRepositoryDatabase } from "../repo/repoContext.js";
import { getM15ActorRevision } from "../repo/actorResource/m15Protocol.js";
import * as read from "../repo/autopilotReadRepo.js";
import { duelEnding, duelIsOver, settleDuel } from "./heroDuel.js";
import { attackerOf, type DeedInput } from "../repo/worldState/deeds.js";
import { followersOf } from "../repo/worldState/partyFollowers.js";
import { fallOf, laidLowIn } from "../repo/worldState/fates.js";
import { concludeGoal, followGoal, goalFacts } from "./fightGoals.js";
import { letLawCatchUp } from "./lawAnswers.js";
import { resistedOfficer } from "../repo/worldState/law.js";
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

export function isCombatTurnOf(campaignId: string, sessionId: string, actorId: string): boolean {
  const encounter = read.activeEncounterOf(getRepositoryDatabase(), campaignId, sessionId);
  return encounter?.combatants.find((value) => value.combatantId === encounter.currentCombatantId)?.actorId === actorId;
}

/** The hold for a declaration made while the fight waits on another hero's person, or null. */
export function waitingTurnHold(campaignId: string, sessionId: string, actorId: string) {
  const encounter = read.activeEncounterOf(getRepositoryDatabase(), campaignId, sessionId);
  const current = encounter?.combatants.find((value) => value.combatantId === encounter.currentCombatantId);
  if (!current?.actorId || current.actorId === actorId || current.status !== "active") return null;
  return {
    reason: "combat-waiting" as const,
    message: `It is ${current.name}'s turn in the fight, and the fight is waiting for them. Your action has not been taken.`,
    suggestedNextStep: null,
    suggestedCandidateId: null,
  };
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
 * Plays a hero nobody is there to play: attacks the weakest opponent it can get to, otherwise runs toward the
 * nearest, otherwise passes.
 */
function playAlly(
  repository: Repository,
  gm: string,
  encounter: read.AutopilotEncounter,
  state: ReturnType<Repository["getCombatState"]>,
): void {
  const { encounterId, revision } = encounter;
  const current = encounter.combatants.find((value) => value.combatantId === encounter.currentCombatantId)!;
  const foes = encounter.combatants
    .filter((value) => value.team !== current.team && value.status === "active")
    .sort((left, right) => left.hitPoints - right.hitPoints);
  const command = {
    choices: [] as [],
    expectedRevision: revision,
    idempotencyKey: `autopilot-ally:${encounterId}:${revision}`,
  };
  for (const foe of foes) {
    const attack = state?.legalActions.find(
      (action) => action.kind === "attack" && action.targetIds.includes(foe.combatantId),
    );
    if (!attack) continue;
    try {
      repository.resolveCombatAction(gm, encounterId, {
        ...command,
        legalActionId: attack.legalActionId,
        targetIds: [foe.combatantId],
      });
      return;
    } catch {
      // A refused attack (range, cover) leaves the revision unchanged; try the next foe or pass.
    }
  }
  const charge = state?.legalActions.find((action) => action.legalActionId.startsWith("dash:"));
  repository.resolveCombatAction(gm, encounterId, {
    ...command,
    legalActionId: charge?.legalActionId ?? "end-turn",
    targetIds: [] as string[],
  });
}

/**
 * Plays every server-owned step of the room's encounter until a player has a decision to make or the
 * fight is over: enemy turns, a dying character's death save, ending a spent player turn, allied
 * heroes other than the focus actor, then ending the encounter, paying rewards and recording the
 * world outcome. Without a focus actor no ally is played.
 */
export function advanceCombat(
  repository: Repository,
  campaignId: string,
  sessionId: string,
  focusActorId?: string,
): void {
  if (!isAutonomous(repository, campaignId)) return;
  try {
    const db = getRepositoryDatabase();
    const gm = read.gmPrincipalOf(db, campaignId)!;
    for (let step = 0; step < AUTOPILOT_MAX_COMBAT_STEPS; step += 1) {
      const encounter = read.activeEncounterOf(db, campaignId, sessionId);
      if (!encounter) break;
      const { encounterId, revision } = encounter;
      const current = encounter.combatants.find((value) => value.combatantId === encounter.currentCombatantId);
      const won = followGoal(repository, gm, { campaignId, sessionId }, encounter);
      if (won || !current || partyDefeated(encounter.combatants) || duelIsOver(encounter.combatants)) {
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
      if (!forced) {
        if (
          !focusActorId ||
          !current.actorId ||
          current.actorId === focusActorId ||
          !read.isPlayableAlly(db, campaignId, sessionId, current.actorId, focusActorId)
        )
          break;
        playAlly(repository, gm, encounter, state);
        continue;
      }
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
  const fight = { campaignId, sessionId, encounterId, idempotencyKey: `${OUTCOME_KEY}${encounterId}` };
  if (settleDuel(repository, gm, fight, combatants)) return;
  const effects: WorldEffect[] = [];
  const defeat = partyDefeated(combatants);
  const won = !defeat && read.hasCombatCommand(db, encounterId, `${END_KEY}${encounterId}`);
  concludeGoal(repository, gm, fight, combatants, won);
  if (!defeat) claimRewards(repository, campaignId, encounterId, gm);
  for (const enemy of combatants) {
    // Someone who fell fighting for the party is tended to, like any of its heroes.
    if (enemy.kind !== "enemy" || enemy.team !== "enemies" || !["defeated", "dead"].includes(enemy.status)) continue;
    const npcId = read.npcBehindCombatant(db, campaignId, enemy.combatantId);
    if (!npcId || !repository.isNpcAvailable(campaignId, npcId)) continue;
    const fall = fallOf(db, { campaignId, sessionId, encounterId, combatantId: enemy.combatantId, npcId });
    // The winners look after their own.
    if (!defeat || fall.kind !== "npc.fate") effects.push(fall);
  }
  // Someone the party fought and spared does not walk on with them as if nothing had happened.
  const followers = new Set(followersOf(db, campaignId).map((follower) => follower.id));
  for (const enemy of followers.size ? combatants : []) {
    const opposed = enemy.kind === "enemy" && enemy.team === "enemies";
    const npcId = opposed ? read.npcBehindCombatant(db, campaignId, enemy.combatantId) : null;
    if (npcId && followers.has(npcId) && !["defeated", "dead"].includes(enemy.status))
      effects.push({ kind: "npc.leave", npcId });
  }
  if (defeat) {
    const victors = combatants.filter((value) => value.team === "enemies" && value.status === "active");
    const foe = victors[0]!.name;
    // Whoever resisted the law and lost wakes up in its cells, with nothing left to answer for.
    const jailed = victors
      .map((value) => read.npcBehindCombatant(db, campaignId, value.combatantId))
      .flatMap((npcId) => (npcId && resistedOfficer(db, campaignId, npcId)) || [])[0];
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
    const taken = jailed !== undefined && survivors.some((value) => value.actorId === jailed);
    if (taken) effects.push({ kind: "law.change", does: "come-quietly", actorId: jailed });
    else if (survivors.length) effects.push({ kind: "time.advance", minutes: RECOVERY_MINUTES });
    effects.push({
      kind: "fact.set",
      subjectKind: "campaign",
      subjectId: campaignId,
      predicate: survivors.length ? "party-defeated" : "party-slain",
      value: (survivors.length
        ? `The party was defeated by ${foe} and ${taken ? "taken in" : "left for dead"}`
        : `The party was slain by ${foe}`
      ).slice(0, 300),
      visibility: "public",
      significance: "major",
    });
  }
  // A death is held against the hero who started the fight. If somebody else did, nobody blames them.
  const slain = effects.flatMap((effect) =>
    effect.kind === "entity.status" && effect.status === "dead" ? [effect.entityId] : [],
  );
  const deed = slain.flatMap((npcId): DeedInput[] => {
    const actorId = attackerOf(db, campaignId, sessionId, npcId) ?? resistedOfficer(db, campaignId, npcId);
    return actorId ? [{ actorId, kind: "killing", npcId }] : [];
  })[0];
  repository.applyWorldEffects(gm, {
    campaignId,
    sessionId,
    actorId: null,
    origin: "combat",
    sourceId: encounterId,
    idempotencyKey: `${OUTCOME_KEY}${encounterId}`,
    effects: effects.slice(0, 6),
    ...(deed ? { deed } : {}),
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
    // A rewound timeline replays the same minutes, so the timeline is part of the tick's identity.
    const source = `room:${sessionId}:${read.activeTimelineOf(db, campaignId)}:${from}:${elapsed}`;
    repository.tickWorldTime(gm, campaignId, sessionId, from, elapsed, source);
  } catch {
    // The same range is retried by the next turn.
  }
}

/** Server work owed before a turn is planned: elapsed world time, then any unfinished combat steps. */
export function settleRoom(repository: Repository, campaignId: string, sessionId: string, focusActorId: string): void {
  tickWorld(repository, campaignId, sessionId);
  advanceCombat(repository, campaignId, sessionId, focusActorId);
  letLawCatchUp(repository, campaignId, sessionId);
}

/** After a player's combat command: play the opposition's reply before anyone narrates it. */
export function afterCombatCommand(
  repository: Repository,
  campaignId: string,
  encounterId: string,
  actingCombatantId: string,
): void {
  try {
    const db = getRepositoryDatabase();
    const sessionId = read.sessionOfEncounter(db, encounterId);
    const focus = read.combatantsOf(db, encounterId).find((value) => value.combatantId === actingCombatantId)?.actorId;
    if (sessionId) advanceCombat(repository, campaignId, sessionId, focus ?? undefined);
  } catch {
    // The committed player command stands regardless.
  }
}

interface MovementResult {
  combatantId: string;
  feet: number;
  fell: boolean;
  reactions: Array<{ reactorCombatantId: string; outcome: { hit: boolean; damage: number } }>;
}

interface EnemyResolution {
  actingCombatantId: string;
  kind: string;
  targetIds: string[];
  outcomes: Array<{
    kind: string;
    targetId: string;
    hit?: boolean;
    applied?: number;
    statusAfter?: string;
    roll?: number;
  }>;
}

export interface CombatFact {
  line: string;
  /** Names the prose must mention so the player learns who was hit. */
  hit: string[];
  /** Names the prose must say went down. */
  fell: string[];
  /** Somebody the prose must not call dead. */
  lives?: string;
}

/** Compact, player-safe facts describing what the driver resolved during this turn. */
export function combatFacts(campaignId: string, sessionId: string, since: string): CombatFact[] {
  try {
    const db = getRepositoryDatabase();
    const facts: CombatFact[] = [];
    const add = (line: string, hit: string[] = [], fell: string[] = []) => facts.push({ line, hit, fell });
    for (const receipt of read.driverCombatReceiptsSince(db, campaignId, sessionId, since)) {
      const combatants = read.combatantsOf(db, receipt.encounterId);
      const nameOf = (id: string) => combatants.find((value) => value.combatantId === id)?.name ?? "someone";
      if (receipt.key.startsWith(END_KEY)) {
        const beaten = combatants.filter(
          (value) => value.team === "enemies" && ["defeated", "dead"].includes(value.status),
        );
        const duel = duelEnding(combatants);
        if (duel) add(duel.line, [], duel.fell);
        else if (partyDefeated(combatants)) {
          add("The party has been defeated.");
          if (combatants.some((value) => value.team === "allies" && ["unconscious", "stable"].includes(value.status)))
            add("Their enemies do not finish off the fallen.");
        } else
          add(
            `The fight is over.${beaten.length ? " Your side stands victorious." : ""}`,
            [],
            beaten.map((value) => value.name),
          );
        for (const name of laidLowIn(db, campaignId, `${OUTCOME_KEY}${receipt.encounterId}`))
          facts.push({ line: `${name} is out cold, not dead.`, hit: [], fell: [], lives: name });
        continue;
      }
      const { resolution, movement, stunt } = receipt.result as {
        resolution?: EnemyResolution;
        movement?: MovementResult;
        stunt?: StuntResult;
      };
      const actingId = resolution?.actingCombatantId ?? movement?.combatantId;
      if (!actingId || receipt.key.startsWith("autopilot-end:")) continue;
      const actor = nameOf(actingId);
      if (movement) {
        const targetId = stunt?.targetId ?? resolution?.targetIds[0];
        const target = targetId ? nameOf(targetId) : null;
        add(
          movement.fell
            ? `${actor} breaks away at a run.`
            : target
              ? `${actor} closes in on ${target}.`
              : resolution
                ? `${actor} runs closer to the fight.`
                : `${actor} steps away.`,
        );
        movement.reactions.forEach((reaction, index) => {
          const reactor = nameOf(reaction.reactorCombatantId);
          const fell = movement.fell && index === movement.reactions.length - 1;
          if (reaction.outcome.hit)
            add(
              `${reactor} strikes ${actor} as they turn away, for ${reaction.outcome.damage} damage.${fell ? ` ${actor} falls.` : ""}`,
              [actor],
              fell ? [actor] : [],
            );
          else add(`${reactor} swings at ${actor} as they turn away, and misses.`);
        });
        if (movement.fell) continue;
      }
      if (stunt?.damage !== undefined) {
        const target = nameOf(stunt.targetId);
        add(
          `${target} is hurt for ${stunt.damage} damage.${stunt.felled ? ` ${target} falls.` : ""}`,
          [target],
          stunt.felled ? [target] : [],
        );
      }
      // The hero's own blow is told from its receipt.
      if (!resolution || !receipt.key.startsWith("autopilot-")) continue;
      if (resolution.kind === "flee") add(`${actor} flees the fight.`);
      else if (read.surrenderedAt(db, campaignId, resolution.actingCombatantId, receipt))
        add(`${actor} surrenders, and the fight is over.`);
      for (const outcome of resolution.outcomes) {
        if (outcome.kind === "damage") {
          const target = nameOf(outcome.targetId);
          const fell = Boolean(outcome.statusAfter && down(outcome.statusAfter));
          if (outcome.hit)
            add(
              `${actor} hits ${target} for ${outcome.applied ?? 0} damage.${fell ? ` ${target} falls.` : ""}`,
              [target],
              fell ? [target] : [],
            );
          else add(`${actor} misses ${target}.`);
        } else if (outcome.kind === "survival") add(`${actor} makes a death saving throw.`);
      }
    }
    for (const line of goalFacts(campaignId, sessionId, since)) add(line);
    return facts.slice(-12);
  } catch {
    return [];
  }
}

const FALL_WORDS =
  /\b(?:falls?|fell|fallen|drops?|dropped|collapses?|collapsed|crumples?|crumpled|down|slain|dies|died|dead|unconscious|defeated|lifeless)\b/iu;

const DEATH_WORDS = /\b(?:slain|dies|died|dead|lifeless|corpse|killed|kills)\b/iu;
const NOT_DEAD = /\b(?:not|n['’]t|never|isn['’]t|hardly|nearly|almost|half)[\s-]+(?:quite\s+)?(?:dead|killed)\b/giu;

/** True when the prose leaves out somebody who was hit or who went down, or calls somebody dead who is not. */
export function proseOmitsCombatFacts(prose: string, facts: readonly CombatFact[], selfName: string | null): boolean {
  const sentences = prose.toLocaleLowerCase("en-US").split(/(?<=[.!?])\s+|\n+/u);
  const mentions = (sentence: string, name: string) =>
    sentence.includes(name.toLocaleLowerCase("en-US")) || (name === selfName && /\byou(?:r)?\b/u.test(sentence));
  return facts.some(
    (fact) =>
      (fact.lives !== undefined &&
        sentences.some(
          (sentence) => mentions(sentence, fact.lives!) && DEATH_WORDS.test(sentence.replace(NOT_DEAD, " ")),
        )) ||
      fact.hit.some((name) => !sentences.some((sentence) => mentions(sentence, name))) ||
      fact.fell.some((name) => !sentences.some((sentence) => mentions(sentence, name) && FALL_WORDS.test(sentence))),
  );
}
