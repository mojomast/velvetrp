/**
 * Choices that come back. A ruling may say what an act leaves behind: a promise, a debt, something stolen, somebody
 * helped or crossed. Some turns later the server offers the oldest one to the game master, who says how it returns.
 * Both halves are read from the attempts of the visible timeline, so a rewind takes them back.
 */
import type DatabaseDriver from "better-sqlite3";
import type { WorldEffect } from "@velvet/contracts";
import { timelineLineage, visibleTurnSql } from "../campaign/timelineLineage.js";
import { isAutonomousCampaign } from "../encounter/enemyTactics.js";
import { defeatMarks } from "./defeat.js";
import { worldSlug } from "./worldEffects.js";

/** Turns before a choice may come back, and between two that do. */
export const TURNS_BEFORE_RETURN = 5;
/** After this many turns nobody brings it up any more. */
const FORGOTTEN_AFTER = 40;
const LOOKBACK = 60;
const COMEBACK = "comeback-";
export const isComeback = (predicate: string): boolean => predicate.startsWith(COMEBACK);

export interface EarlierChoice {
  turnId: string;
  text: string;
  turnsAgo: number;
}

export const isComebackFact = (predicate: string) => predicate.startsWith(COMEBACK);
export const comebackSummary = (text: string) => `An earlier choice comes back: ${text}`;
export const comebackFact = (campaignId: string, text: string): WorldEffect => ({
  kind: "fact.set",
  subjectKind: "campaign",
  subjectId: campaignId,
  predicate: `${COMEBACK}${worldSlug(text, 44)}`,
  value: text,
  visibility: "public",
  significance: "minor",
});

/** The choice whose time has come, or null. */
export function dueChoice(db: DatabaseDriver.Database, campaignId: string, sessionId: string): EarlierChoice | null {
  if (!isAutonomousCampaign(db, campaignId)) return null;
  const rows = db
    .prepare(
      `SELECT turn.id turnId,json_extract(attempt.result_json,'$.result.mark') mark,
        json_extract(attempt.result_json,'$.result.answers') answers,
        EXISTS(SELECT 1 FROM json_each(attempt.result_json,'$.applied') applied
          WHERE json_extract(applied.value,'$.effect.predicate') LIKE '${COMEBACK}%') returned
      FROM adventure_turns turn
      LEFT JOIN turn_attempt_executions attempt ON attempt.turn_id=turn.id AND attempt.state='committed'
      WHERE turn.campaign_id=? AND turn.session_id=? AND turn.mode='original' AND turn.state='completed'
        AND ${visibleTurnSql("turn", "?")} ORDER BY turn.rowid DESC LIMIT ${LOOKBACK}`,
    )
    .all(campaignId, sessionId, timelineLineage(db, campaignId)) as {
    turnId: string;
    mark: string | null;
    answers: string | null;
    returned: number;
  }[];
  // A comeback whose turn fell through still waits to be told.
  const told = new Set(rows.flatMap((row) => (row.returned && row.answers ? [row.answers] : [])));
  const latest = rows.findIndex((row) => row.returned);
  if (latest >= 0 && latest + 1 < TURNS_BEFORE_RETURN) return null;
  // A defeat is left behind like any choice, on the turn it happened.
  const defeats = defeatMarks(db, campaignId);
  // The newest completed turn is one turn ago.
  for (let index = Math.min(rows.length, FORGOTTEN_AFTER) - 1; index >= TURNS_BEFORE_RETURN - 1; index -= 1) {
    const row = rows[index]!;
    const mark = defeats.get(row.turnId) ?? row.mark;
    if (mark && !told.has(row.turnId)) return { turnId: row.turnId, text: mark, turnsAgo: index + 1 };
  }
  return null;
}
