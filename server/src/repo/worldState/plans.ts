/**
 * What people who are not heroes are up to. A plan is a few steps somebody takes whether or not the heroes look
 * their way. Its text lives in the command that made it and never changes; how far it has come is one secret fact,
 * so a rewind takes it back with everything else.
 */
import type DatabaseDriver from "better-sqlite3";
import type { WorldEffect } from "@velvet/contracts";
import { timelineLineage, visibleTurnSql } from "../campaign/timelineLineage.js";
import { isAutonomousCampaign } from "../encounter/enemyTactics.js";
import { elapsedMinutes, isNpcAlive, sha } from "./worldEffects.js";
import { companionsToDescribe } from "./companions.js";
import { fatesOf } from "./fates.js";
import { followersOf } from "./partyFollowers.js";
import { publicNameOf } from "./worldStateNames.js";

/** Turns between two steps of one plan. */
export const PLAN_PACE = 5;
/** The world makes one move at a time, and lets the players breathe in between. */
const TURNS_BETWEEN_MOVES = 2;
/** A long rest gives everybody else time to act, however few turns it took. */
const MINUTES_PER_STEP = 480;
/** A plan that is thwarted this often is given up. */
export const SETBACKS_TO_STOP = 2;
export const MAX_PLANS = 2;

type PlanText = Extract<WorldEffect, { kind: "plan.create" }>;
export interface PlanProgress {
  commandId: string;
  done: number;
  /** The turn of the latest move, and the world's time then. */
  turnId: string;
  minutes: number;
  /** Turns lost to whoever got in the way. */
  delay: number;
  setbacks: number;
}
export interface ActivePlan extends PlanProgress {
  planId: string;
  text: PlanText;
}

export const isPlanFact = (fact: { subjectKind: string; predicate: string }) =>
  fact.subjectKind === "campaign" && /^plan-[0-9a-f]{12}$/.test(fact.predicate);
export const planIdOf = (commandId: string, text: PlanText): string =>
  `plan-${sha(`${commandId}\0${text.npcId}\0${text.aim}`).slice(0, 12)}`;

/** Plans under way, oldest first. */
export function activePlans(db: DatabaseDriver.Database, campaignId: string): ActivePlan[] {
  const rows = db
    .prepare(
      `SELECT predicate,value_text value FROM world_facts WHERE campaign_id=? AND subject_kind='campaign'
      AND predicate LIKE 'plan-%' AND visibility='gm' AND superseded_at IS NULL ORDER BY created_at,rowid`,
    )
    .all(campaignId) as { predicate: string; value: string }[];
  const command = db.prepare(
    "SELECT request_json json FROM world_effect_commands WHERE campaign_id=? AND command_id=?",
  );
  return rows.flatMap(({ predicate, value }): ActivePlan[] => {
    if (!isPlanFact({ subjectKind: "campaign", predicate })) return [];
    const progress = JSON.parse(value) as PlanProgress;
    const row = command.get(campaignId, progress.commandId) as { json: string } | undefined;
    const text = (row ? (JSON.parse(row.json) as { effects: WorldEffect[] }).effects : []).find(
      (effect): effect is PlanText =>
        effect.kind === "plan.create" && planIdOf(progress.commandId, effect) === predicate,
    );
    return text ? [{ ...progress, planId: predicate, text }] : [];
  });
}

/** The plan whose next step is taken now, if one is: the one that has waited longest. */
export function duePlan(db: DatabaseDriver.Database, campaignId: string, sessionId: string): ActivePlan | null {
  if (!isAutonomousCampaign(db, campaignId)) return null;
  // Whoever is out cold or a captive gets nothing done until they are free again.
  const held = fatesOf(db, campaignId);
  const plans = activePlans(db, campaignId).filter(
    ({ text }) => isNpcAlive(db, campaignId, text.npcId) && !held.has(text.npcId),
  );
  if (!plans.length) return null;
  const since = db.prepare(
    `SELECT count(*) n FROM adventure_turns turn WHERE turn.campaign_id=? AND turn.session_id=?
      AND turn.mode='original' AND turn.state='completed'
      AND turn.rowid>COALESCE((SELECT rowid FROM adventure_turns WHERE id=?),0) AND ${visibleTurnSql("turn", "?")}`,
  );
  const lineage = timelineLineage(db, campaignId);
  const now = elapsedMinutes(db, campaignId, sessionId);
  const waited = plans.map((plan) => ({
    plan,
    turns: (since.get(campaignId, sessionId, plan.turnId, lineage) as { n: number }).n,
    minutes: now - plan.minutes,
  }));
  if (waited.some(({ plan, turns }) => plan.done > 0 && turns < TURNS_BETWEEN_MOVES)) return null;
  return (
    waited
      .filter(
        ({ plan, turns, minutes }) =>
          turns >= PLAN_PACE + plan.delay || (plan.delay === 0 && turns > 0 && minutes >= MINUTES_PER_STEP),
      )
      .sort((a, b) => b.turns - b.plan.delay - (a.turns - a.plan.delay))[0]?.plan ?? null
  );
}

/** A plan as whoever judges the heroes' acts knows it. */
export interface PlanBrief {
  planId: string;
  who: string;
  aim: string;
  /** What has been seen of it so far. */
  seen: string[];
  /** The step being worked on. */
  next: string;
}
export const planBriefs = (db: DatabaseDriver.Database, campaignId: string): PlanBrief[] =>
  isAutonomousCampaign(db, campaignId)
    ? activePlans(db, campaignId).map(({ planId, text, done }) => ({
        planId,
        who: publicNameOf(db, campaignId, "npc", text.npcId)?.name ?? "somebody",
        aim: text.aim,
        seen: text.steps.slice(0, done).map((step) => step.sign),
        next: text.steps[done]!.does,
      }))
    : [];

/** What somebody inventing plans needs to know: who is around, what they want and where they could go. */
export interface PlanningMaterial {
  people: { npcId: string; name: string; hidden: boolean; wants: string; at: string | null }[];
  places: { locationId: string; name: string }[];
  plans: PlanBrief[];
  /** Whoever travels with a hero and has no principles yet. */
  companions: ReturnType<typeof companionsToDescribe>;
}
export function planningMaterial(db: DatabaseDriver.Database, campaignId: string, sessionId: string): PlanningMaterial {
  const busy = new Set([
    ...activePlans(db, campaignId).map((plan) => plan.text.npcId),
    ...followersOf(db, campaignId).map((npc) => npc.id),
    ...fatesOf(db, campaignId).keys(),
  ]);
  const people = db
    .prepare(
      `SELECT npc.npc_id id,COALESCE(private.private_goals,'') wants,presence.location_id at FROM campaign_npcs_v28 npc
      LEFT JOIN campaign_npc_private_state_v28 private ON private.campaign_id=npc.campaign_id AND private.npc_id=npc.npc_id
      LEFT JOIN campaign_npc_presence_v43 presence ON presence.campaign_id=npc.campaign_id
        AND presence.npc_id=npc.npc_id AND presence.session_id=? AND presence.state='present'
      WHERE npc.campaign_id=? ORDER BY length(COALESCE(private.private_goals,''))=0,npc.created_at,npc.rowid LIMIT 30`,
    )
    .all(sessionId, campaignId) as { id: string; wants: string; at: string | null }[];
  const place = (id: string | null) => {
    const found = id ? publicNameOf(db, campaignId, "location", id) : null;
    return found && !found.hidden ? found.name : null;
  };
  const places = db
    .prepare(
      `SELECT location_id id FROM campaign_locations_v28 WHERE campaign_id=? AND visibility<>'gm'
      ORDER BY created_at,rowid LIMIT 16`,
    )
    .all(campaignId) as { id: string }[];
  return {
    people: people
      .filter((row) => !busy.has(row.id) && isNpcAlive(db, campaignId, row.id))
      .slice(0, 10)
      .map((row) => {
        const name = publicNameOf(db, campaignId, "npc", row.id)!;
        return { npcId: row.id, ...name, wants: row.wants.slice(0, 300), at: place(row.at) };
      }),
    places: places.flatMap(({ id }) => {
      const name = place(id);
      return name ? [{ locationId: id, name }] : [];
    }),
    plans: planBriefs(db, campaignId),
    companions: companionsToDescribe(db, campaignId),
  };
}
