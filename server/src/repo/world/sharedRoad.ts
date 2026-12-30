/**
 * Heroes of different players each set off by their own turn. When one takes the road another has just taken from
 * the same place, they were walking side by side all along, so the world's clock does not count the way twice.
 */
import type DatabaseDriver from "better-sqlite3";
import { timelineLineage, visibleTurnSql } from "../campaign/timelineLineage.js";
import { isAutonomousCampaign } from "../encounter/enemyTactics.js";
import { publicNameOf } from "../worldState/worldStateNames.js";

/** How many finished turns ago the other hero may have arrived. */
const RECENT_TURNS = 6;

/** Who walked exactly this way just now while the traveller stood at its start; null when nobody did. */
export function walkedAhead(
  db: DatabaseDriver.Database,
  input: { campaignId: string; sessionId: string; actorId: string; way: readonly string[] },
): string | null {
  const { campaignId, sessionId, actorId, way } = input;
  if (!way.length || !isAutonomousCampaign(db, campaignId)) return null;
  const legs = db
    .prepare(
      `SELECT turn.id turnId,command.actor_id hero,destination.connection_id connection,
        command.resulting_revision revision,command.created_at at
      FROM (SELECT turn.* FROM adventure_turns turn WHERE turn.campaign_id=? AND turn.session_id=?
          AND turn.mode='original' AND turn.state='completed' AND ${visibleTurnSql("turn", "?")}
          ORDER BY turn.rowid DESC LIMIT ${RECENT_TURNS}) turn
      JOIN world_commands_v28 command ON command.campaign_id=turn.campaign_id AND command.session_id=turn.session_id
        AND command.actor_id=turn.actor_id AND command.command_type='travel'
        AND command.created_at BETWEEN turn.created_at AND turn.updated_at
      JOIN world_travel_destinations_v28 destination ON destination.campaign_id=command.campaign_id
        AND destination.session_id=command.session_id AND destination.command_id=command.command_id
      WHERE turn.actor_id<>? ORDER BY command.resulting_revision`,
    )
    .all(campaignId, sessionId, timelineLineage(db, campaignId), actorId) as {
    turnId: string;
    hero: string;
    connection: string;
    revision: number;
    at: string;
  }[];
  const stoodHere = (left: { revision: number; at: string }) =>
    Boolean(
      db
        .prepare(
          `SELECT 1 FROM campaign_actor_locations_v28 place WHERE place.campaign_id=? AND place.session_id=?
            AND place.actor_id=? AND place.updated_at<=? AND NOT EXISTS(SELECT 1 FROM world_travel_party_members_v28 party
              JOIN world_commands_v28 command USING(campaign_id,session_id,command_id)
              WHERE party.campaign_id=place.campaign_id AND party.session_id=place.session_id
                AND party.actor_id=place.actor_id AND command.resulting_revision>=?)`,
        )
        .get(campaignId, sessionId, actorId, left.at, left.revision),
    );
  // A turn holds one trip, however many roads it leads over.
  for (const turnId of new Set(legs.map((leg) => leg.turnId).reverse())) {
    const trip = legs.filter((leg) => leg.turnId === turnId);
    if (trip.map((leg) => leg.connection).join("\0") === way.join("\0") && stoodHere(trip[0]!))
      return publicNameOf(db, campaignId, "actor", trip[0]!.hero)?.name ?? null;
  }
  return null;
}
