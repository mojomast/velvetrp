/** Taking a carried weapon in hand as part of an act, and putting away what was there. */
import type DatabaseDriver from "better-sqlite3";
import type { itemCatalogDefinitionSchema } from "@velvet/contracts";
import type { z } from "zod";
import { getM15ActorRevision, type M15Dependencies } from "../actorResourceRepo.js";
import { createInventoryRepository } from "../inventoryRepo.js";

export type EquipmentProfile = NonNullable<
  NonNullable<z.infer<typeof itemCatalogDefinitionSchema>["mechanics"]["engineDetails"]>["equipmentProfile"]
>;
export interface HandThing {
  entryId: string;
  name: string;
  quantity: number;
  equipped: number;
  profile: EquipmentProfile | null;
}

/** Everything a character carries that goes in a hand. */
export function handThings(db: DatabaseDriver.Database, campaignId: string, actorId: string): HandThing[] {
  const rows = db
    .prepare(
      `SELECT entry.entry_id entryId,entry.quantity,entry.equipped,
        json_extract(definition.definition_json,'$.name') name,
        json_extract(definition.definition_json,'$.mechanics.engineDetails.equipmentProfile') profile
      FROM rpg_inventory_entries_v25 entry
      JOIN campaign_catalog_current_pins pin ON pin.campaign_id=entry.campaign_id
        AND pin.pack_id=entry.item_pack_id AND pin.pack_version=entry.item_pack_version
      JOIN rpg_catalog_definitions definition ON definition.pack_id=pin.pack_id
        AND definition.pack_version=pin.pack_version AND definition.kind='item'
        AND definition.definition_id=entry.item_definition_id
      WHERE entry.campaign_id=? AND entry.actor_id=?
        AND json_extract(definition.definition_json,'$.mechanics.slot')='hand' ORDER BY entry.rowid`,
    )
    .all(campaignId, actorId) as (Omit<HandThing, "profile"> & { profile: string | null })[];
  return rows.map((row) => ({ ...row, profile: row.profile ? (JSON.parse(row.profile) as EquipmentProfile) : null }));
}

const twoHanded = ({ profile }: HandThing) =>
  profile?.kind === "weapon" && profile.properties.some(({ property }) => property === "two-handed");
const isShield = ({ profile }: HandThing) => profile?.kind === "armor";

export type Readiness = { inHand: boolean; name: string } | { refusal: string };

export const weaponReadiness = (
  db: DatabaseDriver.Database,
  campaignId: string,
  actorId: string,
  entryId: string,
): Readiness | null => readinessAmong(handThings(db, campaignId, actorId), entryId);

/** Whether a weapon is in hand, can be taken in hand at once, or why not. Null for anything that is no weapon. */
export function readinessAmong(things: readonly HandThing[], entryId: string): Readiness | null {
  const weapon = things.find((thing) => thing.entryId === entryId);
  if (weapon?.profile?.kind !== "weapon") return null;
  if (weapon.equipped) return { inHand: true, name: weapon.name };
  if (weapon.quantity !== 1) return { refusal: `The ${weapon.name} cannot be taken in hand as it is.` };
  const shield = things.find((thing) => thing.equipped && isShield(thing));
  return twoHanded(weapon) && shield
    ? { refusal: `The ${weapon.name} needs both hands, and your ${shield.name} is on your arm. Take that off first.` }
    : { inHand: false, name: weapon.name };
}

/** Draws the weapon and says its name. The caller has made sure that it can be done, and runs the transaction. */
export function wieldWeapon(
  db: DatabaseDriver.Database,
  deps: M15Dependencies,
  who: { principalId: string; campaignId: string; actorId: string },
  entryId: string,
): void {
  const { principalId, campaignId, actorId } = who;
  const inventory = createInventoryRepository(db, deps, () => {});
  const things = handThings(db, campaignId, actorId);
  const weapon = things.find((thing) => thing.entryId === entryId)!;
  const command = () => ({
    slot: "hand",
    expectedRevision: getM15ActorRevision(db, campaignId, actorId),
    idempotencyKey: `wield:${deps.ids.nextId()}`,
  });
  const held = things.filter((thing) => thing.equipped);
  for (const thing of held)
    inventory.mutateInventoryForActor(principalId, campaignId, actorId, {
      kind: "unequip",
      entryId: thing.entryId,
      ...command(),
    });
  inventory.mutateInventoryForActor(principalId, campaignId, actorId, {
    kind: "equip",
    entryId,
    hand: "main",
    grip: twoHanded(weapon) ? "two-handed" : "one-handed",
    ...command(),
  });
  // The shield stays on the arm; it only had to make room for the change of hands.
  for (const shield of held.filter(isShield))
    inventory.mutateInventoryForActor(principalId, campaignId, actorId, {
      kind: "equip",
      entryId: shield.entryId,
      hand: "off",
      ...command(),
    });
}
