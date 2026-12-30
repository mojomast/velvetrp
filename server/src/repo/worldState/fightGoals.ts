/**
 * What a fight is about besides blows: hold out, stop somebody's work, keep a person alive, get to a thing, or bring
 * down whoever leads. The goal belongs to the fight, not to one hero. One secret fact per fight holds the goal and
 * its count, so a rewind takes both back; the players read only the lines made from it.
 */
import type DatabaseDriver from "better-sqlite3";
import type { FightGoal, WorldEffect, WorldVisibility } from "@velvet/contracts";
import { activeEncounterOf, combatantsOf, npcBehindCombatant, type AutopilotCombatant } from "../autopilotReadRepo.js";
import { isDuel } from "../encounter/duel.js";
import { isAutonomousCampaign } from "../encounter/enemyTactics.js";
import { activePlans } from "./plans.js";
import { refSlug, sha, worldSlug } from "./worldEffects.js";

/** Won acts that undo somebody's work, or get the heroes where they want to be. */
export const STEPS_NEEDED = 3;
/** Kinds that a clever act can bring closer. */
const BY_STEPS: ReadonlySet<string> = new Set(["hold", "stop", "reach"]);
/** Kinds against the clock of the fight. */
const BY_ROUNDS: ReadonlySet<string> = new Set(["hold", "stop"]);

export interface GoalState {
  fight: string;
  /** Null once the fight was called a plain brawl. */
  kind: FightGoal["kind"] | null;
  text: string;
  rounds: number;
  /** The round in which it was set. */
  since: number;
  steps: number;
  /** The last round in which holding out was made easier. */
  stepped?: number;
  /** The combatant to protect or to bring down. */
  who?: string;
  /** Somebody's plan that hangs on this fight. */
  planId?: string;
  state: "open" | "met" | "failed";
}

const predicateOf = (encounterId: string) => `fight-goal-${sha(encounterId).slice(0, 12)}`;
export const isFightGoalFact = (fact: { subjectKind: string; predicate: string }) =>
  fact.subjectKind === "campaign" && /^fight-goal-[0-9a-f]{12}$/.test(fact.predicate);

/** What was decided about a fight; null while nobody has. */
export function fightGoalOf(db: DatabaseDriver.Database, campaignId: string, encounterId: string): GoalState | null {
  const row = db
    .prepare(
      `SELECT value_text value FROM world_facts WHERE campaign_id=? AND subject_kind='campaign' AND predicate=?
      AND superseded_at IS NULL`,
    )
    .get(campaignId, predicateOf(encounterId)) as { value: string } | undefined;
  return row ? (JSON.parse(row.value) as GoalState) : null;
}

/** A fight whose goal is met is won, whoever still stands. */
export const isGoalMet = (db: DatabaseDriver.Database, campaignId: string, encounterId: string): boolean =>
  fightGoalOf(db, campaignId, encounterId)?.state === "met";

export const takesSteps = (goal: GoalState | null): boolean =>
  goal?.state === "open" && goal.kind !== null && BY_STEPS.has(goal.kind);

/** Rounds behind the heroes; a clever act counts as one more when it is about holding out. */
const roundsGone = (goal: GoalState, round: number) => round - goal.since + (goal.kind === "hold" ? goal.steps : 0);

/** The goal and how far it has come: "Hold the door: round 2 of 4". */
export function goalProgress(goal: GoalState, round: number): string {
  const count = `round ${Math.min(goal.rounds, roundsGone(goal, round) + 1)} of ${goal.rounds}`;
  const done = `${Math.min(STEPS_NEEDED, goal.steps)} of ${STEPS_NEEDED} done`;
  const said = { hold: count, stop: `${done}, ${count}`, reach: done, protect: null, break: null }[goal.kind!];
  return said ? `${goal.text}: ${said}` : goal.text;
}

/** The line shown beside a running fight; null when there is nothing at stake (any more). */
export function standingGoal(
  db: DatabaseDriver.Database,
  campaignId: string,
  encounterId: string,
  round: number,
): string | null {
  const goal = fightGoalOf(db, campaignId, encounterId);
  return goal?.kind && goal.state === "open" ? goalProgress(goal, round) : null;
}

const isDown = (status: string) => status !== "active" && status !== "fled";

/** Whether an open goal has just been decided. */
export function goalVerdict(
  goal: GoalState,
  round: number,
  combatants: readonly AutopilotCombatant[],
): "met" | "failed" | null {
  if (goal.state !== "open") return null;
  const who = combatants.find((value) => value.combatantId === goal.who);
  switch (goal.kind) {
    case "hold":
      return roundsGone(goal, round) >= goal.rounds ? "met" : null;
    case "stop":
      return goal.steps >= STEPS_NEEDED ? "met" : roundsGone(goal, round) >= goal.rounds ? "failed" : null;
    case "reach":
      return goal.steps >= STEPS_NEEDED ? "met" : null;
    case "protect":
      return who && isDown(who.status) ? "failed" : null;
    case "break":
      return who && who.status !== "active" ? "met" : null;
    case null:
      return null;
  }
}

/** Whether a new round has anything to tell. The round in which the goal was set has told it already. */
export const tellsRound = (goal: GoalState, round: number): boolean =>
  goal.state === "open" && goal.kind !== null && BY_ROUNDS.has(goal.kind) && round > goal.since;

/** The parts of a world command this module needs; its writers stay with the command. */
export interface FightGoalScope {
  db: DatabaseDriver.Database;
  campaignId: string;
  sessionId: string;
  origin: string;
  /** The trick of this very command came to nothing. */
  trickFailed: boolean;
  write(predicate: string, value: string, visibility: WorldVisibility, major: boolean): void;
  drop(predicate: string): void;
  changePlan(planId: string, change: "setback" | "stop"): string;
  /** Puts somebody present into the fight on the heroes' side; null when they cannot be. */
  shelter(reference: string): string | null;
  reject(reason: string): never;
}

const NOTHING = { kind: null, text: "", rounds: 0, steps: 0, state: "open" } as const;

/** Looks up who the goal is about and what hangs on it. A goal that makes no sense here leaves a plain brawl. */
function settled(
  scope: FightGoalScope,
  goal: FightGoal | null | undefined,
  fight: NonNullable<ReturnType<typeof activeEncounterOf>>,
): GoalState {
  const { db, campaignId } = scope;
  const base = { fight: fight.encounterId, since: fight.round };
  const plain: GoalState = { ...NOTHING, ...base };
  if (!goal || isDuel(db, campaignId, fight.encounterId)) return plain;
  const people = fight.combatants.map((value) => ({
    ...value,
    npcId: value.kind === "enemy" ? npcBehindCombatant(db, campaignId, value.combatantId) : null,
  }));
  const named = people.find(
    (value) =>
      goal.npcId !== null &&
      ([value.combatantId, value.npcId].includes(goal.npcId) || refSlug(value.name) === refSlug(goal.npcId)),
  );
  const enemies = people.filter((value) => value.team === "enemies" && value.status === "active");
  const heroes = people.filter((value) => value.team === "allies" && value.kind === "actor").length;
  let who: string | null = null;
  if (goal.kind === "break") {
    // With nobody to follow, bringing down the leader is just the fight itself.
    if (!named || !enemies.includes(named) || enemies.length < 2) return plain;
    who = named.combatantId;
  }
  if (goal.kind === "protect") {
    if (!goal.npcId || (named && (named.team !== "allies" || named.status !== "active"))) return plain;
    who = named?.combatantId ?? scope.shelter(goal.npcId);
    if (!who) return plain;
  }
  const plan = activePlans(db, campaignId).find(({ text }) => enemies.some((value) => value.npcId === text.npcId));
  return {
    ...plain,
    kind: goal.kind,
    text: goal.text.replace(/["\\]/g, "'").replace(/[.!]+$/, ""),
    rounds: goal.kind === "stop" && heroes === 1 ? Math.max(ROUNDS_ALONE, goal.rounds) : goal.rounds,
    ...(who ? { who } : {}),
    ...(plan ? { planId: plan.planId } : {}),
  };
}

/** A lone hero has one try a round, so stopping something needs more rounds than acts. */
const ROUNDS_ALONE = 5;

const TERMS: Record<FightGoal["kind"], (goal: GoalState) => string> = {
  hold: ({ rounds }) => `stay standing for ${rounds} rounds`,
  stop: ({ rounds }) => `${STEPS_NEEDED} acts against it have to work within ${rounds} rounds`,
  reach: () => `${STEPS_NEEDED} acts toward it have to work`,
  protect: () => "they must not go down",
  break: () => "without their leader the others give up",
};
const LEFT_STANDING: Record<FightGoal["kind"], string> = {
  hold: "Whoever still stands against you draws off",
  reach: "Whoever still stands against you falls behind",
  stop: "Whoever still stands against you gives up",
  break: "Whoever still stands against you gives up",
  protect: "",
};
/** Whether those still standing give themselves up, rather than get away. */
export const givesUp = (goal: GoalState): boolean => goal.kind === "stop" || goal.kind === "break";

/** Sets the goal, counts toward it or decides it, and returns the line the players read. */
export function applyFightGoal(
  scope: FightGoalScope,
  effect: Extract<WorldEffect, { kind: "fight.goal" }>,
): string | null {
  const { db, campaignId, sessionId } = scope;
  if (scope.origin === "director" || scope.origin === "reconcile") scope.reject("goals are not set this way");
  if (!isAutonomousCampaign(db, campaignId)) scope.reject("the game master decides what is at stake here");
  const fight = activeEncounterOf(db, campaignId, sessionId);
  const encounterId = effect.encounterId ?? fight?.encounterId ?? scope.reject("there is no fight");
  const goal = fightGoalOf(db, campaignId, encounterId);
  const record = (value: GoalState) => scope.write(predicateOf(encounterId), JSON.stringify(value), "gm", false);
  if (effect.does === "set") {
    if (!fight || goal) return scope.reject("what this fight is about has been decided");
    const chosen = settled(scope, effect.goal, fight);
    record(chosen);
    return chosen.kind ? `At stake in this fight: ${chosen.text} (${TERMS[chosen.kind](chosen)})` : null;
  }
  if (!goal) return scope.reject("nothing is at stake in this fight");
  if (effect.does === "over") {
    scope.drop(predicateOf(encounterId));
    return null;
  }
  if (!goal.kind || goal.state !== "open") return scope.reject("the goal of this fight is settled");
  const round = effect.round ?? fight?.round ?? goal.since;
  switch (effect.does) {
    case "round":
      return goalProgress(goal, round);
    case "step": {
      if (!takesSteps(goal)) scope.reject("no act counts toward this goal");
      if (scope.trickFailed) scope.reject("the trick did not land");
      // However many heroes lend a hand, a door is only held one round at a time.
      if (goal.kind === "hold" && goal.stepped === round) scope.reject("this round has been won already");
      const further = { ...goal, steps: goal.steps + 1, stepped: round };
      record(further);
      return goalProgress(further, round);
    }
    case "met": {
      record({ ...goal, state: "met" });
      scope.write(`fight-won-${worldSlug(goal.text, 44)}`, `The heroes managed it: ${goal.text}`, "public", false);
      const standing = fight?.combatants.some((value) => value.team === "enemies" && value.status === "active");
      const planned = goal.planId && activePlans(db, campaignId).some((plan) => plan.planId === goal.planId);
      return [
        `${goal.text}: done`,
        ...(standing && LEFT_STANDING[goal.kind] ? [LEFT_STANDING[goal.kind]] : []),
        ...(planned ? [scope.changePlan(goal.planId!, goal.kind === "stop" ? "stop" : "setback")] : []),
      ].join(". ");
    }
    case "failed": {
      record({ ...goal, state: "failed" });
      const who = combatantsOf(db, encounterId).find((value) => value.combatantId === goal.who)?.name ?? "Somebody";
      const [told, line] =
        goal.kind === "protect"
          ? [`${who} went down while the heroes stood guard`, `${goal.text}: ${who} is down`]
          : [`Nobody put an end to it in time: ${goal.text}`, `${goal.text}: too late`];
      scope.write(`fight-lost-${worldSlug(goal.text, 44)}`, told, "public", true);
      return line;
    }
  }
}

/** What became of a fight's goal since a moment, in the players' words. */
export const goalLinesSince = (
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  since: string,
): string[] =>
  (
    db
      .prepare(
        `SELECT json_extract(applied.value,'$.summary') line FROM world_effect_commands command,
          json_each(command.result_json,'$.applied') applied
        WHERE command.campaign_id=? AND command.session_id=? AND command.origin='combat' AND command.occurred_at>=?
          AND json_extract(applied.value,'$.effect.kind')='fight.goal'
          AND json_extract(applied.value,'$.summary') IS NOT NULL ORDER BY command.rowid`,
      )
      .all(campaignId, sessionId, since) as { line: string }[]
  ).map((row) => row.line);
