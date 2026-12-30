/** Keeps a run of bad rolls from becoming the whole story, without touching a single die. */
import type { AttemptRuling } from "@velvet/contracts";
import { isAutonomousCampaign } from "../repo/encounter/enemyTactics.js";
import { getRepositoryDatabase } from "../repo/repoContext.js";

/**
 * After a try that went wrong, the same hero's next ordinary one is easy. A capable hero wins fewer than half of
 * their medium checks at low levels; with this it is somewhat more than half.
 */
export function afterBadLuck(
  ruling: AttemptRuling,
  hero: { campaignId: string; sessionId: string; actorId: string },
): AttemptRuling {
  const { check } = ruling;
  if (check?.difficulty !== "medium") return ruling;
  const db = getRepositoryDatabase();
  if (!isAutonomousCampaign(db, hero.campaignId)) return ruling;
  const last = db
    .prepare(
      `SELECT json_extract(result_json,'$.result.check.outcome') outcome FROM turn_attempt_executions
      WHERE campaign_id=? AND session_id=? AND actor_id=? AND json_extract(result_json,'$.result.check.outcome') IS NOT NULL
      ORDER BY rowid DESC LIMIT 1`,
    )
    .get(hero.campaignId, hero.sessionId, hero.actorId) as { outcome: string } | undefined;
  return last?.outcome === "failure" ? { ...ruling, check: { ...check, difficulty: "easy" } } : ruling;
}
