import type DatabaseDriver from "better-sqlite3";
import type { WorldSubjectKind } from "@velvet/contracts";

export interface PublicName {
  name: string;
  /** True when players must not learn that this entity exists. */
  hidden: boolean;
}

/** Resolves an entity of this campaign to its public name; null when it does not belong to the campaign. */
export function publicNameOf(
  db: DatabaseDriver.Database,
  campaignId: string,
  kind: WorldSubjectKind | "shop",
  id: string,
): PublicName | null {
  const one = <T>(sql: string, ...values: string[]) => db.prepare(sql).get(...values) as T | undefined;
  const plain = (row: { name: string } | undefined): PublicName | null =>
    row ? { name: row.name, hidden: false } : null;
  // A GM-only generated artifact (NPC or location) stays hidden from players, whatever its public fields say.
  const gmGenerated = (artifactKind: "npc" | "location") =>
    Boolean(
      db
        .prepare(
          `SELECT 1 FROM campaign_generation_accepted_artifacts_v52 generated
          WHERE generated.campaign_id=? AND generated.server_resource_id=? AND generated.artifact_kind=? AND generated.visibility='gm'`,
        )
        .get(campaignId, id, artifactKind),
    );
  switch (kind) {
    case "npc": {
      const row = one<{ name: string }>(
        "SELECT public_name name FROM campaign_npcs_v28 WHERE campaign_id=? AND npc_id=?",
        campaignId,
        id,
      );
      return row ? { name: row.name, hidden: gmGenerated("npc") } : null;
    }
    case "shop": {
      const row = one<{ name: string }>(
        "SELECT name FROM rpg_shop_definitions_v25 WHERE campaign_id=? AND shop_id=?",
        campaignId,
        id,
      );
      if (!row) return null;
      // A shop kept by a hidden NPC is itself hidden.
      const keepers = db
        .prepare("SELECT npc_id FROM campaign_npc_shop_bindings_v57 WHERE campaign_id=? AND shop_id=?")
        .all(campaignId, id) as { npc_id: string }[];
      const hidden = keepers.some((keeper) => publicNameOf(db, campaignId, "npc", keeper.npc_id)?.hidden === true);
      return { name: row.name, hidden };
    }
    case "campaign":
      return id === campaignId ? plain(one("SELECT name FROM campaigns WHERE id=?", id)) : null;
    case "actor":
      return plain(
        one(
          `SELECT persona.name name FROM campaign_actors actor
          JOIN campaign_characters character ON character.campaign_id=actor.campaign_id AND character.id=actor.campaign_character_id
          JOIN characters persona ON persona.id=character.character_id WHERE actor.campaign_id=? AND actor.id=?`,
          campaignId,
          id,
        ),
      );
    case "location": {
      const row = one<{ name: string; visibility: string; discovered: number }>(
        `SELECT public_name name,visibility,EXISTS(SELECT 1 FROM campaign_location_discoveries_v28 seen
          WHERE seen.campaign_id=place.campaign_id AND seen.location_id=place.location_id) discovered
        FROM campaign_locations_v28 place WHERE campaign_id=? AND location_id=?`,
        campaignId,
        id,
      );
      return row
        ? {
            name: row.name,
            hidden:
              row.visibility === "gm" ||
              (row.visibility === "discovered" && !row.discovered) ||
              gmGenerated("location"),
          }
        : null;
    }
    case "route": {
      const row = one<{ source: string; target: string; visibility: string }>(
        `SELECT from_location_id source,to_location_id target,visibility FROM campaign_location_connections_v28
        WHERE campaign_id=? AND connection_id=?`,
        campaignId,
        id,
      );
      if (!row) return null;
      const from = publicNameOf(db, campaignId, "location", row.source)!;
      const to = publicNameOf(db, campaignId, "location", row.target)!;
      return {
        name: `the route from ${from.name} to ${to.name}`,
        hidden: row.visibility === "gm" || from.hidden || to.hidden,
      };
    }
    case "faction": {
      const row = one<{ name: string; visibility: string }>(
        "SELECT public_name name,visibility FROM campaign_factions_v28 WHERE campaign_id=? AND faction_id=?",
        campaignId,
        id,
      );
      return row ? { name: row.name, hidden: row.visibility === "gm" } : null;
    }
    case "quest": {
      const row = one<{ name: string; visibility: string | null }>(
        `SELECT quest.title name,definition.visibility FROM quests quest LEFT JOIN quest_definitions_v33 definition
          ON definition.campaign_id=quest.campaign_id AND definition.quest_id=quest.id
        WHERE quest.campaign_id=? AND quest.id=?`,
        campaignId,
        id,
      );
      return row ? { name: row.name, hidden: row.visibility === "gm" } : null;
    }
    case "item": {
      // An item subject is either a carried inventory entry or a definition pinned by the campaign.
      const row = one<{ json: string }>(
        `SELECT definition.definition_json json FROM rpg_inventory_entries_v25 entry
          JOIN rpg_catalog_definitions definition ON definition.pack_id=entry.item_pack_id
            AND definition.pack_version=entry.item_pack_version AND definition.kind='item'
            AND definition.definition_id=entry.item_definition_id
        WHERE entry.campaign_id=? AND entry.entry_id=?
        UNION ALL
        SELECT definition.definition_json FROM campaign_catalog_current_pins pin
          JOIN rpg_catalog_definitions definition ON definition.pack_id=pin.pack_id
            AND definition.pack_version=pin.pack_version AND definition.kind='item'
        WHERE pin.campaign_id=? AND definition.definition_id=? LIMIT 1`,
        campaignId,
        id,
        campaignId,
        id,
      );
      if (!row) return null;
      const name = (JSON.parse(row.json) as { name?: unknown }).name;
      return { name: typeof name === "string" ? name : "an item", hidden: false };
    }
  }
}
