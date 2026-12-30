import type DatabaseDriver from "better-sqlite3";
import type { Clock, IdGenerator } from "../../runtime.js";
import { createNpcPresenceRepository } from "../world/npcPresenceRepo.js";
import { captivesAt } from "./fates.js";
import { publicNameOf } from "./worldStateNames.js";

/** The public fact on an NPC that says whose company they keep; its value is that hero's name. */
export const TRAVELS_WITH = "travels-with";
/** At or below this trust an NPC refuses to come along, and one who came along leaves. */
export const TRUST_TO_LEAVE = -20;
export const MAX_FOLLOWERS = 6;

type Follower = { id: string; name: string; leader: string };

/** NPCs who travel with somebody and are free to; the dead, captured and fled follow nobody. */
export function followersOf(db: DatabaseDriver.Database, campaignId: string): Follower[] {
  const rows = db
    .prepare(
      `SELECT fact.subject_id id,fact.value_text leader FROM world_facts fact
      JOIN campaign_npcs_v28 npc ON npc.campaign_id=fact.campaign_id AND npc.npc_id=fact.subject_id
      WHERE fact.campaign_id=? AND fact.subject_kind='npc' AND fact.predicate=? AND fact.superseded_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM world_entity_status status WHERE status.campaign_id=fact.campaign_id
          AND status.entity_kind='npc' AND status.entity_id=fact.subject_id AND status.status<>'alive')
      ORDER BY fact.subject_id`,
    )
    .all(campaignId, TRAVELS_WITH) as Omit<Follower, "name">[];
  return rows.flatMap((row) => {
    const npc = publicNameOf(db, campaignId, "npc", row.id);
    return npc ? [{ ...row, name: npc.name }] : [];
  });
}

/** The followers standing at a place whose leader is one of these heroes. */
export function followersAt(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  locationId: string,
  actorIds: readonly string[],
): Follower[] {
  const followers = followersOf(db, campaignId);
  if (followers.length === 0) return [];
  const leaders = new Set(actorIds.map((id) => publicNameOf(db, campaignId, "actor", id)?.name));
  const here = db.prepare(
    `SELECT 1 FROM campaign_npc_presence_v43 WHERE campaign_id=? AND session_id=? AND npc_id=? AND state='present'
    AND location_id=?`,
  );
  return followers.filter(
    (follower) => leaders.has(follower.leader) && here.get(campaignId, sessionId, follower.id, locationId),
  );
}

/** Takes the followers, and any captives brought along, when their hero travels. Runs inside the journey's own transaction. */
export function moveFollowersInTransaction(
  db: DatabaseDriver.Database,
  deps: { clock: Clock; ids: IdGenerator },
  trip: {
    campaignId: string;
    sessionId: string;
    actorIds: readonly string[];
    fromLocationId: string;
    toLocationId: string;
  },
): void {
  const { campaignId, sessionId } = trip;
  const place = [db, campaignId, sessionId, trip.fromLocationId, trip.actorIds] as const;
  const followers = [...followersAt(...place), ...captivesAt(...place)];
  if (followers.length === 0) return;
  // Presence commands need game master authority, whoever set out on the road.
  const owner = db.prepare("SELECT owner_principal_id id FROM campaigns WHERE id=?").get(campaignId) as { id: string };
  for (const follower of followers) {
    const { revision } = db
      .prepare("SELECT revision FROM npc_presence_session_revisions_v43 WHERE campaign_id=? AND session_id=?")
      .get(campaignId, sessionId) as { revision: number };
    createNpcPresenceRepository(db, deps, () => {}).mutateNpcPresence(owner.id, {
      campaignId,
      sessionId,
      npcId: follower.id,
      expectedRevision: revision,
      idempotencyKey: `follow:${deps.ids.nextId()}`.slice(0, 128),
      mutation: { kind: "move", locationId: trip.toLocationId },
    });
  }
}
