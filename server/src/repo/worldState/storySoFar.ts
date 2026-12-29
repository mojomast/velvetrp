/**
 * What a returning player needs to pick the story up again, read from what is already recorded: the summaries
 * written as play went on, the last few turns, and what each hero has open. Nothing is generated here.
 */
import type DatabaseDriver from "better-sqlite3";
import type { StorySoFar } from "@velvet/contracts";
import { timelineLineage, visibleTurnSql } from "../campaign/timelineLineage.js";
import { isAutonomousCampaign } from "../encounter/enemyTactics.js";
import { aimsOf } from "./heroGoals.js";
import { followersOf } from "./partyFollowers.js";
import { locationOfActor } from "./partyTravel.js";
import { publicNameOf } from "./worldStateNames.js";

const MAX_ARCS = 3;
const MAX_SCENES = 8;
const LATEST_TURNS = 4;

interface Summary {
  tier: "scene" | "arc";
  lastTurnId: string;
  text: string;
  createdAt: string;
}

/** The latest arcs, then the scenes they do not cover yet, oldest first. */
function chapters(summaries: readonly Summary[]): StorySoFar["chapters"] {
  const arcs = summaries.filter((entry) => entry.tier === "arc");
  const scenes = summaries.filter((entry) => entry.tier === "scene");
  const covered = scenes.findIndex((scene) => scene.lastTurnId === arcs.at(-1)?.lastTurnId) + 1;
  return [...arcs.slice(-MAX_ARCS), ...scenes.slice(covered).slice(-MAX_SCENES)].map(({ text, createdAt }) => ({
    text,
    createdAt,
  }));
}

/** Null in an assisted campaign, whose game master tells the story, and before the first turn is over. */
export function storySoFar(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  summaries: readonly Summary[],
): StorySoFar | null {
  if (!isAutonomousCampaign(db, campaignId)) return null;
  const turns = (
    db
      .prepare(
        `SELECT turn.actor_id actorId,turn.declaration,turn.updated_at at,attempt.result_json result
        FROM adventure_turns turn LEFT JOIN turn_attempt_executions attempt
          ON attempt.turn_id=turn.id AND attempt.state='committed'
        WHERE turn.campaign_id=? AND turn.session_id=? AND turn.mode='original' AND turn.state='completed'
          AND ${visibleTurnSql("turn", "?")} ORDER BY turn.rowid DESC LIMIT ${LATEST_TURNS}`,
      )
      .all(campaignId, sessionId, timelineLineage(db, campaignId)) as {
      actorId: string;
      declaration: string;
      at: string;
      result: string | null;
    }[]
  ).reverse();
  if (!turns.length) return null;
  const hero = (id: string) => publicNameOf(db, campaignId, "actor", id)?.name ?? "A hero";
  const actors = db
    .prepare("SELECT id FROM campaign_actors WHERE campaign_id=? ORDER BY id LIMIT 12")
    .all(campaignId) as { id: string }[];
  return {
    lastPlayedAt: turns.at(-1)!.at,
    chapters: chapters(summaries),
    latest: turns.map((turn) => ({
      hero: hero(turn.actorId),
      declaration: turn.declaration.slice(0, 500),
      // Only what players were already told: a secret change has no summary.
      changes: turn.result
        ? (JSON.parse(turn.result) as { applied: { summary: string | null }[] }).applied.flatMap((entry) =>
            entry.summary ? [entry.summary.slice(0, 600)] : [],
          )
        : [],
    })),
    heroes: actors.flatMap(({ id }) => {
      const here = locationOfActor(db, campaignId, sessionId, id);
      if (!here) return [];
      const place = publicNameOf(db, campaignId, "location", here);
      return [
        {
          name: hero(id),
          place: place && !place.hidden ? place.name : null,
          aims: aimsOf(db, campaignId, id).map((aim) => ({
            title: aim.title,
            open: aim.steps.filter((step) => !step.done).map((step) => step.text),
          })),
        },
      ];
    }),
    companions: followersOf(db, campaignId).flatMap((npc) =>
      publicNameOf(db, campaignId, "npc", npc.id)?.hidden ? [] : [npc.name],
    ),
    clocks: db
      .prepare(
        `SELECT name,segments,filled FROM world_clocks WHERE campaign_id=? AND status='active' AND visibility='public'
        ORDER BY updated_at DESC,rowid DESC LIMIT 6`,
      )
      .all(campaignId) as StorySoFar["clocks"],
  };
}
