/** The goal of a fight on autopilot: what the ruling is asked about it, when it is decided, and what winning it brings. */
import type { AttemptRuling, FightGoal, WorldEffect } from "@velvet/contracts";
import * as read from "../repo/autopilotReadRepo.js";
import type { Repository } from "../repo/index.js";
import { isDuel } from "../repo/encounter/duel.js";
import { getRepositoryDatabase } from "../repo/repoContext.js";
import {
  fightGoalOf,
  givesUp,
  goalLinesSince,
  goalVerdict,
  isGoalMet,
  standingGoal,
  takesSteps,
  tellsRound,
} from "../repo/worldState/fightGoals.js";

const KEY = "fight-goal:";

/** What a ruling is asked about the goal of a fight just now. */
export interface GoalQuestions {
  /** Nobody has decided yet what this fight is about. */
  goal: boolean;
  /** An act can count toward the goal, the one there is or the one this ruling sets. */
  step: boolean;
}
export function goalQuestions(campaignId: string, encounterId: string): GoalQuestions {
  const db = getRepositoryDatabase();
  if (isDuel(db, campaignId, encounterId)) return { goal: false, step: false };
  const goal = fightGoalOf(db, campaignId, encounterId);
  return { goal: goal === null, step: goal === null || takesSteps(goal) };
}

const BLOWS =
  /\b(?:attack|hit|strike|punch|kick|slap|shove|push|trip|tackle|grab|seize|throw|hurl|stab|slash|swing|smash|charge|ambush|wrestle|choke|knock|draw my|fight|kill|headbutt|resist)(?:s|es|ing)?\b/iu;
/** Outside a fight the question is asked only of words that may well start one. */
export const mayComeToBlows = (declaration: string): boolean => BLOWS.test(declaration);

export const GOAL_RULE =
  "fightGoal decides once what this fight is about besides blows, and the players are told; null for a plain brawl, as most fights are. Fill it only when something is truly at stake, above all when a plan of somebody in the fight or one of actor.aims is: hold = stay standing for rounds (3-6), stop = undo what the enemies are doing before rounds are over, protect = npcId, somebody here, must not go down, reach = get away or to a thing, break = npcId leads the enemies, who give up without them. text is a short order such as Hold the door and gives away nothing private.";
export const STEP_RULE =
  "goalStep is true when this act, if it works, truly brings the goal of the fight closer. A blow at somebody alone does not.";

/** Adds the questions a ruling has to answer about the goal. */
export const withGoal = <T extends { properties: object; required: readonly string[] }>(
  parameters: T,
  { goal, step }: GoalQuestions,
) => ({
  ...parameters,
  properties: {
    ...parameters.properties,
    ...(goal
      ? {
          fightGoal: {
            type: ["object", "null"],
            properties: {
              kind: { type: "string", enum: ["hold", "stop", "protect", "reach", "break"] },
              text: { type: "string", maxLength: 60 },
              rounds: { type: "integer", minimum: 3, maximum: 6 },
              npcId: { type: ["string", "null"] },
            },
            required: ["kind", "text", "rounds", "npcId"],
            additionalProperties: false,
          },
        }
      : {}),
    ...(step ? { goalStep: { type: "boolean" } } : {}),
  },
  required: [...parameters.required, ...(goal ? ["fightGoal"] : []), ...(step ? ["goalStep"] : [])],
});

const KINDS: readonly string[] = ["hold", "stop", "protect", "reach", "break"];
const PLAIN_WORDS: Record<FightGoal["kind"], string> = {
  hold: "Hold your ground",
  stop: "Stop what they are doing",
  protect: "Keep them alive",
  reach: "Get through",
  break: "Bring down their leader",
};

/** Reads the answer leniently: a usable goal with its rounds kept in bounds, or a plain brawl. */
export function tidyFightGoal(value: unknown): FightGoal | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { kind: said, text, rounds, npcId } = value as Record<string, unknown>;
  const kind = typeof said === "string" ? said.trim().toLowerCase() : "";
  if (!KINDS.includes(kind)) return null;
  const words = typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
  const count = Math.round(Number(rounds));
  return {
    kind: kind as FightGoal["kind"],
    // Cut between words, so that an order too long still reads like one.
    text:
      (words.length > 60
        ? words
            .slice(0, 61)
            .replace(/\s+\S*$/, "")
            .slice(0, 60)
        : words
      ).trim() || PLAIN_WORDS[kind as FightGoal["kind"]],
    rounds: Number.isFinite(count) ? Math.min(6, Math.max(3, count)) : 4,
    npcId: typeof npcId === "string" && npcId.trim() ? npcId.trim().slice(0, 160) : null,
  };
}

/** The same goal in words that give nothing away. */
export const plainGoal = (goal: FightGoal): FightGoal => ({ ...goal, text: PLAIN_WORDS[goal.kind] });

/** What a ruling's own answers do to the goal: it is set whatever the dice say, and only a won act counts toward it. */
export function goalEffects(
  ruling: AttemptRuling,
  fight: { on: boolean; round: number; won: boolean; ends: boolean },
): { set: WorldEffect[]; step: WorldEffect[] } {
  if (!fight.on || fight.ends) return { set: [], step: [] };
  return {
    set: ruling.fightGoal === undefined ? [] : [{ kind: "fight.goal", does: "set", goal: ruling.fightGoal }],
    step: fight.won && ruling.goalStep ? [{ kind: "fight.goal", does: "step", round: fight.round }] : [],
  };
}

type Room = { campaignId: string; sessionId: string };
const apply = (
  repository: Repository,
  gm: string,
  { campaignId, sessionId }: Room,
  encounterId: string,
  key: string,
  effects: WorldEffect[],
) => {
  const db = getRepositoryDatabase();
  const idempotencyKey = `${KEY}${encounterId}:${key}`;
  if (read.hasWorldCommand(db, campaignId, idempotencyKey)) return;
  repository.applyWorldEffects(gm, {
    campaignId,
    sessionId,
    actorId: null,
    origin: "combat",
    // Plans count the turns since the one that touched them last.
    sourceId: read.latestTurnId(db, campaignId, sessionId) ?? encounterId,
    idempotencyKey,
    effects,
  });
};

/** Keeps count between two steps of a fight. True once the goal is met, which wins it for the heroes. */
export function followGoal(
  repository: Repository,
  gm: string,
  room: Room,
  encounter: read.AutopilotEncounter,
): boolean {
  const { encounterId, round, combatants } = encounter;
  const db = getRepositoryDatabase();
  try {
    const standing = (team: string) => combatants.some((value) => value.team === team && value.status === "active");
    const goal = fightGoalOf(db, room.campaignId, encounterId);
    if (!goal?.kind || !standing("allies") || !standing("enemies")) return false;
    const verdict = goalVerdict(goal, round, combatants);
    if (verdict) apply(repository, gm, room, encounterId, verdict, [{ kind: "fight.goal", does: verdict }]);
    else if (tellsRound(goal, round))
      apply(repository, gm, room, encounterId, `round-${round}`, [{ kind: "fight.goal", does: "round", round }]);
    return isGoalMet(db, room.campaignId, encounterId);
  } catch (error) {
    // A fight goes on without its goal rather than not at all.
    console.warn("[fight-goal]", error instanceof Error ? error.message.slice(0, 200) : "unknown");
    return false;
  }
}

/** Somewhere next door for people who draw off; null when there is no way out. */
const wayOut = (campaignId: string, npcId: string, sessionId: string): string | null =>
  (
    getRepositoryDatabase()
      .prepare(
        `SELECT road.to_location_id id FROM campaign_npc_presence_v43 here
        JOIN campaign_location_connections_v28 road ON road.campaign_id=here.campaign_id
          AND road.from_location_id=here.location_id AND road.visibility<>'gm' AND road.route_state='open'
        WHERE here.campaign_id=? AND here.session_id=? AND here.npc_id=? AND here.state='present'
        ORDER BY road.connection_id LIMIT 1`,
      )
      .get(campaignId, sessionId, npcId) as { id: string } | undefined
  )?.id ?? null;

/** Settles the goal of a fight that is over: what is still open is met by winning, and the beaten give up or draw off. */
export function concludeGoal(
  repository: Repository,
  gm: string,
  fight: Room & { encounterId: string },
  combatants: readonly read.AutopilotCombatant[],
  won: boolean,
): void {
  const { campaignId, sessionId, encounterId } = fight;
  const db = getRepositoryDatabase();
  const goal = fightGoalOf(db, campaignId, encounterId);
  if (!goal) return;
  const open = won && goal.kind !== null && goal.state === "open";
  // The last blow of a fight can bring down both the enemy and whoever was to live.
  const outcome = goal.kind === "protect" ? (goalVerdict(goal, goal.since, combatants) ?? "met") : "met";
  const standing =
    goal.state === "met"
      ? combatants.flatMap((value) => {
          const beaten = value.kind === "enemy" && value.team === "enemies" && value.status === "active";
          const npcId = beaten ? read.npcBehindCombatant(db, campaignId, value.combatantId) : null;
          return npcId && repository.isNpcAvailable(campaignId, npcId) ? [npcId] : [];
        })
      : [];
  const effects: WorldEffect[] = [
    ...(open ? [{ kind: "fight.goal" as const, does: outcome, encounterId }] : []),
    { kind: "fight.goal", does: "over", encounterId },
    ...standing.map((npcId): WorldEffect =>
      givesUp(goal)
        ? { kind: "npc.fate", npcId, does: "yield" }
        : { kind: "npc.move", npcId, locationId: wayOut(campaignId, npcId, sessionId) },
    ),
  ];
  apply(repository, gm, fight, encounterId, "over", effects.slice(0, 6));
}

/** What the narrator has to know about the goal: what became of it this turn, or how it stands. */
export function goalFacts(campaignId: string, sessionId: string, since: string): string[] {
  const db = getRepositoryDatabase();
  const told = goalLinesSince(db, campaignId, sessionId, since);
  if (told.length) return told;
  const fight = read.activeEncounterOf(db, campaignId, sessionId);
  const standing = fight && standingGoal(db, campaignId, fight.encounterId, fight.round);
  return standing ? [`At stake: ${standing}`] : [];
}
