/**
 * Where a turn was told, for a party that has split up. Nothing records it with the turn, so it is read back from
 * the journeys: the last one that hero made before the turn ended.
 */
import type DatabaseDriver from "better-sqlite3";
import { publicNameOf } from "./worldStateNames.js";

interface Move {
  at: string;
  from: string;
  to: string;
}

/** Names the place of any turn of this room; null where it is unknown or players have not been told of it. */
export function turnPlaces(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
): (actorId: string, at: string) => string | null {
  const moves = db.prepare(
    `SELECT receipt.occurred_at at,road.from_location_id "from",destination.destination_location_id "to"
    FROM world_travel_party_members_v28 party
    JOIN world_receipts_v28 receipt USING(campaign_id,session_id,command_id)
    JOIN world_travel_destinations_v28 destination USING(campaign_id,session_id,command_id)
    JOIN campaign_location_connections_v28 road ON road.campaign_id=party.campaign_id
      AND road.connection_id=destination.connection_id
    WHERE party.campaign_id=? AND party.session_id=? AND party.actor_id=? ORDER BY receipt.occurred_at,receipt.resulting_revision`,
  );
  const now = db.prepare(
    `SELECT location_id id,updated_at at FROM campaign_actor_locations_v28
    WHERE campaign_id=? AND session_id=? AND actor_id=?`,
  );
  const names = new Map<string, string | null>();
  const nameOf = (id: string) => {
    if (!names.has(id)) {
      const place = publicNameOf(db, campaignId, "location", id);
      names.set(id, place && !place.hidden ? place.name : null);
    }
    return names.get(id)!;
  };
  const known = new Map<string, { moves: Move[]; now: { id: string; at: string } | undefined }>();
  return (actorId, at) => {
    let hero = known.get(actorId);
    if (!hero) {
      hero = {
        moves: moves.all(campaignId, sessionId, actorId) as Move[],
        now: now.get(campaignId, sessionId, actorId) as { id: string; at: string } | undefined,
      };
      known.set(actorId, hero);
    }
    // Since then the hero has not moved. A rewind also sets this time, so a journey it undid does not count.
    if (hero.now && (at >= hero.now.at || !hero.moves.length)) return nameOf(hero.now.id);
    const last = hero.moves.filter((move) => move.at <= at).at(-1);
    const id = last?.to ?? hero.moves[0]?.from;
    return id ? nameOf(id) : null;
  };
}
