import type DatabaseDriver from "better-sqlite3";

/**
 * Whether a room has append-only world-state rows. Those rows reference campaign_sessions with
 * ON DELETE RESTRICT and can never be removed, so a room with such history cannot be detached.
 */
export function hasWorldSessionHistory(db: DatabaseDriver.Database, campaignId: string, sessionId: string): boolean {
  return Boolean(
    db
      .prepare(
        `SELECT 1 WHERE EXISTS(SELECT 1 FROM world_effect_commands WHERE campaign_id=? AND session_id=?)
          OR EXISTS(SELECT 1 FROM world_scheduled_events WHERE campaign_id=? AND session_id=?)
          OR EXISTS(SELECT 1 FROM turn_attempt_executions WHERE campaign_id=? AND session_id=?)
          OR EXISTS(SELECT 1 FROM campaign_scene_summaries WHERE campaign_id=? AND session_id=?)`,
      )
      .get(campaignId, sessionId, campaignId, sessionId, campaignId, sessionId, campaignId, sessionId),
  );
}

export const WORLD_HISTORY_DETACH_MESSAGE = "rooms with world-state history cannot be detached";
