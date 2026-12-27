import type DatabaseDriver from "better-sqlite3";
import { resolveSrdEquipment } from "../srdEquipmentRuntime.js";
import { resolveCombatArmorClassBonus } from "./combatConditionRuntime.js";
import { EncounterConflictError } from "./encounterErrors.js";

/** What it takes to hit a combatant: a hero's worn armour, or the pinned template's defense. */
export function combatantArmorClass(
  db: DatabaseDriver.Database,
  encounterId: string,
  campaignId: string,
  target: any,
  at: string,
): number {
  if (target.actor_id)
    return (
      resolveSrdEquipment(db, campaignId, target.actor_id).armorClass +
      resolveCombatArmorClassBonus(db, campaignId, target.actor_id, at)
    );
  const row = db
    .prepare(
      `SELECT definition.definition_json FROM encounter_enemy_provenance_v31 provenance
    JOIN rpg_catalog_definitions definition ON definition.pack_id=provenance.pack_id AND definition.pack_version=provenance.pack_version
    AND definition.kind=provenance.kind AND definition.definition_id=provenance.definition_id
    WHERE provenance.encounter_id=? AND provenance.combatant_id=?`,
    )
    .get(encounterId, target.combatant_id) as { definition_json: string } | undefined;
  const value = Number(row && JSON.parse(row.definition_json).mechanics.defense);
  if (!Number.isInteger(value)) throw new EncounterConflictError("combatant armor class is unavailable");
  return value;
}
