import type DatabaseDriver from "better-sqlite3";
import { refusalToDeal } from "./deeds.js";
import { fatesOf, isHelpless } from "./fates.js";

/**
 * Read-only status lookups over world_entity_status. A missing row means the first value of the
 * entity's status vocabulary (alive, intact, open), so only explicit rows can restrict anything.
 */

const statusOf = (
  db: DatabaseDriver.Database,
  campaignId: string,
  kind: "npc" | "location" | "route" | "shop",
  id: string,
): string | null =>
  (
    db
      .prepare("SELECT status FROM world_entity_status WHERE campaign_id=? AND entity_kind=? AND entity_id=?")
      .get(campaignId, kind, id) as { status: string } | undefined
  )?.status ?? null;

export const isNpcDead = (db: DatabaseDriver.Database, campaignId: string, npcId: string): boolean =>
  statusOf(db, campaignId, "npc", npcId) === "dead";

/**
 * Why a shop cannot trade right now, or null when it is open. A shop is closed when its own status is
 * 'closed', when any NPC bound to it is dead, captured or fled, or when they want nothing to do with the hero.
 */
export function shopClosedReason(
  db: DatabaseDriver.Database,
  campaignId: string,
  shopId: string,
  actorId: string,
): string | null {
  if (statusOf(db, campaignId, "shop", shopId) === "closed") return "shop is closed";
  const unavailable = db
    .prepare(
      `SELECT status.status FROM campaign_npc_shop_bindings_v57 binding
        JOIN world_entity_status status ON status.campaign_id=binding.campaign_id
          AND status.entity_kind='npc' AND status.entity_id=binding.npc_id
      WHERE binding.campaign_id=? AND binding.shop_id=? AND status.status<>'alive' LIMIT 1`,
    )
    .get(campaignId, shopId) as { status: string } | undefined;
  if (unavailable) return `shop's keeper is ${unavailable.status}`;
  const fates = fatesOf(db, campaignId);
  const keepers = db
    .prepare("SELECT npc_id id FROM campaign_npc_shop_bindings_v57 WHERE campaign_id=? AND shop_id=?")
    .all(campaignId, shopId) as { id: string }[];
  if (keepers.some(({ id }) => isHelpless(fates.get(id)))) return "shop's keeper is in no state to trade";
  return refusalToDeal(db, campaignId, shopId, actorId);
}

/** Whether travel may arrive at a location: only a closed location is refused; ruins stay reachable. */
export const isLocationClosed = (db: DatabaseDriver.Database, campaignId: string, locationId: string): boolean =>
  statusOf(db, campaignId, "location", locationId) === "closed";

/** Whether a route may be used: blocked and destroyed routes are impassable. */
export const isRouteImpassable = (db: DatabaseDriver.Database, campaignId: string, routeId: string): boolean => {
  const status = statusOf(db, campaignId, "route", routeId);
  return status === "blocked" || status === "destroyed";
};
