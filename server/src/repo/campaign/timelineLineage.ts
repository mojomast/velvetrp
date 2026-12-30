/**
 * The story as a rewound campaign remembers it: its active timeline's own records, plus each
 * ancestor's records that already existed when the next timeline was forked from its checkpoint.
 * For reading past history only. Anything that decides or executes reads the active timeline alone.
 */
import type DatabaseDriver from "better-sqlite3";

/** Checkpoint snapshot domain holding what history existed at that moment. */
export const HISTORY_MARKS_DOMAIN = "history_marks";

/** The newest row of each history table, by identity so that compacting the database is harmless. */
const MARK_SOURCES = {
  turnEvent: {
    table: "adventure_coordination_events_v36",
    id: "event_id",
    newest: `SELECT event_id id FROM adventure_coordination_events_v36 WHERE campaign_id=? ORDER BY rowid DESC LIMIT 1`,
  },
  director: {
    table: "dm_public_history",
    id: "run_id",
    newest: `SELECT history.run_id id FROM dm_public_history history JOIN dm_runs run USING(run_id)
      WHERE run.campaign_id=? ORDER BY history.rowid DESC LIMIT 1`,
  },
  recap: {
    table: "campaign_recaps",
    id: "id",
    newest: `SELECT id FROM campaign_recaps WHERE campaign_id=? ORDER BY rowid DESC LIMIT 1`,
  },
  observation: {
    table: "agent_observations",
    id: "observation_id",
    newest: `SELECT observation_id id FROM agent_observations WHERE campaign_id=? ORDER BY rowid DESC LIMIT 1`,
  },
} as const;
type Mark = keyof typeof MARK_SOURCES;

/** What existed when a checkpoint was made. Timestamps alone cannot order records of one millisecond. */
export function historyMarks(db: DatabaseDriver.Database, campaignId: string): Record<Mark, string | null> {
  return Object.fromEntries(
    Object.entries(MARK_SOURCES).map(([name, source]) => [
      name,
      (db.prepare(source.newest).get(campaignId) as { id: string } | undefined)?.id ?? null,
    ]),
  ) as Record<Mark, string | null>;
}

/**
 * JSON for the `?`/`@lineage` parameter of the predicates below: the active timeline (`at` null,
 * unbounded), then each ancestor with the cut of the checkpoint its child was forked from. A mark is
 * the last rowid that existed then; a checkpoint without marks falls back to strictly earlier times.
 */
export function timelineLineage(db: DatabaseDriver.Database, campaignId: string): string {
  const active = db.prepare("SELECT active_timeline_id id FROM campaigns WHERE id=?").get(campaignId) as
    { id: string } | undefined;
  if (!active) return "[]";
  const segments: Record<string, string | number | null>[] = [{ timelineId: active.id, at: null }];
  const parentOf = db.prepare(
    `SELECT checkpoint.id checkpointId,checkpoint.timeline_id timelineId,checkpoint.timeline_revision revision,
      checkpoint.created_at at FROM campaign_timeline_history history
    JOIN campaign_administration_commands command ON command.command_id=history.created_by_command_id
    JOIN campaign_checkpoints checkpoint ON checkpoint.campaign_id=history.campaign_id
      AND checkpoint.id=json_extract(command.payload,'$.checkpointId')
      AND checkpoint.timeline_id=history.parent_timeline_id
    WHERE history.campaign_id=? AND history.timeline_id=?`,
  );
  const stored = db.prepare(
    "SELECT rows_json json FROM campaign_checkpoint_state_snapshots WHERE checkpoint_id=? AND domain=?",
  );
  const seen = new Set([active.id]);
  for (let child = active.id; ;) {
    const parent = parentOf.get(campaignId, child) as
      { checkpointId: string; timelineId: string; revision: number; at: string } | undefined;
    if (!parent || seen.has(parent.timelineId)) break;
    seen.add((child = parent.timelineId));
    const row = stored.get(parent.checkpointId, HISTORY_MARKS_DOMAIN) as { json: string } | undefined;
    const marks = row ? (JSON.parse(row.json) as [Record<Mark, string | null>])[0] : null;
    const rowids = Object.entries(MARK_SOURCES).map(([name, source]) => {
      if (!marks) return [name, null];
      const marked = db
        .prepare(`SELECT rowid position FROM ${source.table} WHERE ${source.id}=?`)
        .get(marks[name as Mark]) as { position: number } | undefined;
      return [name, marked?.position ?? 0];
    });
    segments.push({
      timelineId: parent.timelineId,
      at: parent.at,
      revision: parent.revision,
      ...Object.fromEntries(rowids),
    });
  }
  return JSON.stringify(segments);
}

const field = (name: string) => `json_extract(segment.value,'$.${name}')`;
/** A record of `timeline` is remembered when that timeline is active, or `within` its cut holds. */
const inLineage = (lineage: string, timeline: string, within: string) =>
  `EXISTS(SELECT 1 FROM json_each(${lineage}) segment WHERE ${field("timelineId")}=${timeline}
    AND (${field("at")} IS NULL OR (${within})))`;
const existed = (mark: Mark, rowid: string, time: string) =>
  `CASE WHEN ${field(mark)} IS NULL THEN ${time}<${field("at")} ELSE ${rowid}<=${field(mark)} END`;

/** An inherited turn must have settled by the cut: a turn still in play then was abandoned. */
export const visibleTurnSql = (turn: string, lineage: string) =>
  inLineage(
    lineage,
    `${turn}.timeline_id`,
    `EXISTS(SELECT 1 FROM adventure_coordination_events_v36 settled WHERE settled.aggregate_kind='turn'
      AND settled.campaign_id=${turn}.campaign_id AND settled.aggregate_id=${turn}.id
      AND (settled.resulting_state IN ('completed','cancelled','failed') OR settled.narration_status='failed')
      AND ${existed("turnEvent", "settled.rowid", "settled.occurred_at")})`,
  );

export const visibleDirectorRunSql = (run: string, lineage: string) =>
  inLineage(
    lineage,
    `${run}.timeline_id`,
    `EXISTS(SELECT 1 FROM dm_public_history published WHERE published.run_id=${run}.run_id
      AND ${existed("director", "published.rowid", "published.published_at")})`,
  );

export const visibleRecapSql = (recap: string, lineage: string) =>
  inLineage(
    lineage,
    `${recap}.timeline_id`,
    `${recap}.through_revision<=${field("revision")} AND ${existed("recap", `${recap}.rowid`, `${recap}.created_at`)}`,
  );

export const visibleObservationSql = (observation: string, lineage: string) =>
  inLineage(
    lineage,
    `${observation}.timeline_id`,
    existed("observation", `${observation}.rowid`, `${observation}.created_at`),
  );

/** An inherited summary must end on a remembered turn and cover no abandoned one. */
export const visibleSummarySql = (summary: string, lineage: string) =>
  inLineage(
    lineage,
    `${summary}.timeline_id`,
    `EXISTS(SELECT 1 FROM adventure_turns closing WHERE closing.id=${summary}.last_turn_id
        AND ${visibleTurnSql("closing", lineage)})
      AND NOT EXISTS(SELECT 1 FROM adventure_turns opening
        JOIN adventure_turns closing ON closing.id=${summary}.last_turn_id
        JOIN adventure_turns covered ON covered.rowid BETWEEN opening.rowid AND closing.rowid
        WHERE opening.id=${summary}.first_turn_id AND covered.campaign_id=${summary}.campaign_id
          AND covered.session_id=${summary}.session_id AND covered.timeline_id=${summary}.timeline_id
          AND covered.mode='original' AND covered.state='completed' AND NOT ${visibleTurnSql("covered", lineage)})`,
  );
