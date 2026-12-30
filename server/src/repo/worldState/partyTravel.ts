import type DatabaseDriver from "better-sqlite3";
import { isPlayableAlly } from "../autopilotReadRepo.js";
import { foldName } from "../foldName.js";
import { hasParted } from "./companions.js";
import { publicNameOf } from "./worldStateNames.js";

export const locationOfActor = (
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  actorId: string,
): string | null =>
  (
    db
      .prepare(
        "SELECT location_id id FROM campaign_actor_locations_v28 WHERE campaign_id=? AND session_id=? AND actor_id=?",
      )
      .get(campaignId, sessionId, actorId) as { id: string } | undefined
  )?.id ?? null;

/** The other heroes standing with this one. They are characters, not NPCs, so presence rows never list them. */
export function companionsOf(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  actorId: string,
): { id: string; name: string }[] {
  const here = locationOfActor(db, campaignId, sessionId, actorId);
  if (here === null) return [];
  const rows = db
    .prepare(
      `SELECT actor_id id FROM campaign_actor_locations_v28 WHERE campaign_id=? AND session_id=? AND location_id=?
      AND actor_id<>? ORDER BY actor_id LIMIT 12`,
    )
    .all(campaignId, sessionId, here, actorId) as { id: string }[];
  return rows.flatMap(({ id }) => {
    const name = publicNameOf(db, campaignId, "actor", id)?.name;
    return name ? [{ id, name }] : [];
  });
}

/** Who moves together: the hero and the companions nobody else is playing. */
export const travellingParty = (
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  actorId: string,
): string[] => [
  actorId,
  ...companionsOf(db, campaignId, sessionId, actorId)
    .map(({ id }) => id)
    .filter((id) => isPlayableAlly(db, campaignId, sessionId, id, actorId) && !hasParted(db, campaignId, id)),
];

/** The party for a trip the server resolves itself; an assisted campaign still moves one hero at a time. */
export function autonomousParty(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  actorId: string,
): string[] {
  const autonomy = db.prepare("SELECT level FROM campaign_autonomy WHERE campaign_id=?").get(campaignId) as
    { level: string } | undefined;
  return !autonomy || autonomy.level === "assisted" ? [actorId] : travellingParty(db, campaignId, sessionId, actorId);
}

const words = (name: string): string[] =>
  foldName(name)
    .replace(/[^a-z0-9' ]+/g, " ")
    .split(/\s+/)
    .filter((word) => word && !["the", "a", "an", "of", "to"].includes(word));

/** The longest trip across known places that one journey may cover. */
const MAX_LEGS = 6;

/** The shortest open way between two places over roads and places the players may know of; null without one. */
export function wayTo(
  db: DatabaseDriver.Database,
  campaignId: string,
  fromLocationId: string,
  toLocationId: string,
): string[] | null {
  const leaving = db.prepare(
    `SELECT connection_id connectionId,to_location_id place FROM campaign_location_connections_v28
    WHERE campaign_id=? AND from_location_id=? AND visibility<>'gm' AND route_state='open' ORDER BY connection_id`,
  );
  const seen = new Set([fromLocationId]);
  let edge: { place: string; way: string[] }[] = [{ place: fromLocationId, way: [] }];
  for (let leg = 0; leg < MAX_LEGS && edge.length; leg += 1) {
    const next: typeof edge = [];
    for (const { place, way } of edge)
      for (const road of leaving.all(campaignId, place) as { connectionId: string; place: string }[]) {
        if (seen.has(road.place) || publicNameOf(db, campaignId, "location", road.place)?.hidden !== false) continue;
        seen.add(road.place);
        const there = [...way, road.connectionId];
        if (road.place === toLocationId) return there;
        next.push({ place: road.place, way: there });
      }
    edge = next;
  }
  return null;
}

export type KnownPlace = { id: string; name: string; hidden: boolean; connectionId: string | null };

/** The existing place a destination names: exactly, or as an unambiguous short form of somewhere next door. */
export function knownPlace(
  db: DatabaseDriver.Database,
  campaignId: string,
  fromLocationId: string,
  destination: string,
): KnownPlace | null {
  const wanted = words(destination);
  if (wanted.length === 0) return null;
  const places = db
    .prepare(
      `SELECT place.location_id id,place.public_name name,place.visibility='gm' hidden,
      (SELECT connection_id FROM campaign_location_connections_v28 route WHERE route.campaign_id=place.campaign_id
        AND route.from_location_id=? AND route.to_location_id=place.location_id AND route.visibility<>'gm'
        ORDER BY connection_id LIMIT 1) connectionId
      FROM campaign_locations_v28 place WHERE place.campaign_id=? ORDER BY place.location_id`,
    )
    .all(fromLocationId, campaignId) as (Omit<KnownPlace, "hidden"> & { hidden: number })[];
  const exact = places.filter((place) => words(place.name).join(" ") === wanted.join(" "));
  const near = places.filter(
    (place) =>
      !place.hidden &&
      (place.connectionId !== null || place.id === fromLocationId) &&
      wanted.every((word) => words(place.name).includes(word)),
  );
  const found = exact[0] ?? (near.length === 1 ? near[0] : undefined);
  return found ? { ...found, hidden: Boolean(found.hidden) } : null;
}
