/**
 * Current-state projections a checkpoint captures. Each entry is one snapshot domain: how to read a
 * campaign's rows, which columns are state (as opposed to revisions, clocks and provenance) and what
 * happens to a row that did not exist at the checkpoint.
 *
 * Ledgers, receipts, commands and events are never listed here: a rewind leaves them untouched.
 */
export type Row = Record<string, string | number | null>;

export interface TableDomain {
  table: string;
  /** Defaults to the rows with this campaign_id. Takes the campaign id as its only parameter. */
  select?: string;
  /** Columns identifying a row within one campaign. */
  key: readonly string[];
  /** Columns that must equal the checkpoint after a restore. */
  state: readonly string[];
  /** A row created after the checkpoint is deleted, rewritten with these values, or kept. */
  extra: "delete" | "keep" | ((at: string) => Row);
  /** Rows are immutable: a differing one is removed and inserted again instead of updated. */
  replace?: true;
  /** Written to every differing row first, so that two of them can trade places a unique index guards. */
  release?: Row;
  /** A row equivalent to having none, so it is ignored when snapshots are compared. */
  neutral?: (row: Row) => boolean;
  /** Revision and timestamp columns written together with a restored row. */
  touch?: (current: Row, at: string) => Row;
}

const later = (current: Row, column: string, at: string) =>
  typeof current[column] === "string" && current[column] > at ? current[column] : at;
const touchUpdated = (current: Row, at: string): Row => ({ updated_at: later(current, "updated_at", at) });
const touchRevision = (current: Row, at: string): Row => ({
  ...touchUpdated(current, at),
  state_revision: Number(current.state_revision) + 1,
});

const viaProgression = (table: string) =>
  `SELECT item.* FROM ${table} item JOIN character_progression_v23 root
    ON root.campaign_character_id=item.campaign_character_id WHERE root.campaign_id=?`;
const powerKey = ["campaign_character_id", "kind", "pack_id", "pack_version", "definition_id"] as const;
const resourceKey = ["actor_id", "resource_name"] as const;
const DEFAULT_STATUSES = new Set(["alive", "intact", "open"]);

export const TABLE_DOMAINS: readonly TableDomain[] = [
  { table: "rpg_character_attributes", key: ["sheet_id", "attribute_id"], state: ["value"], extra: "delete" },
  {
    table: "rpg_character_classes",
    select: `SELECT class.* FROM rpg_character_classes class JOIN rpg_campaign_sheets sheet ON sheet.id=class.sheet_id
      WHERE sheet.campaign_id=?`,
    key: ["sheet_id", "position"],
    state: ["level"],
    extra: "delete",
  },
  { table: "rpg_actor_resources", key: ["actor_id", "name"], state: ["current", "max"], extra: "delete" },
  {
    table: "rpg_actor_resource_charges_v25",
    key: resourceKey,
    state: ["current_charges", "maximum_charges"],
    extra: "delete",
  },
  {
    table: "rpg_actor_resource_ammunition_v25",
    key: resourceKey,
    state: ["current_ammunition", "maximum_ammunition"],
    extra: "delete",
  },
  {
    table: "rpg_actor_resource_capacities_v25",
    key: resourceKey,
    state: ["used_capacity", "maximum_capacity"],
    extra: "delete",
  },
  {
    table: "rpg_actor_resource_bindings_v25",
    key: resourceKey,
    state: ["binding_key", "binding_json"],
    extra: "delete",
  },
  {
    table: "rpg_inventory_entries_v25",
    key: ["entry_id"],
    state: ["actor_id", "quantity", "slot_key", "hand_key", "grip_key", "equipped"],
    extra: "delete",
    release: { equipped: 0, slot_key: null, hand_key: null, grip_key: null },
  },
  { table: "actor_item_attunements_v65", key: ["actor_id", "item_key"], state: ["definition_id"], extra: "delete" },
  {
    table: "rpg_shop_stock_v25",
    key: ["stock_id"],
    state: ["available_quantity", "unit_price_minor"],
    extra: () => ({ available_quantity: 0 }),
    neutral: (row) => row.available_quantity === 0,
  },
  {
    table: "rpg_active_effects_v26",
    key: ["effect_id"],
    state: ["status", "remaining_rounds"],
    extra: (at) => ({ status: "removed", ended_at: at }),
    neutral: (row) => row.status !== "active",
    touch: touchRevision,
  },
  {
    table: "campaign_actor_locations_v28",
    key: ["actor_id", "session_id"],
    state: ["location_id"],
    extra: "delete",
    touch: touchRevision,
  },
  {
    table: "campaign_location_connections_v28",
    key: ["connection_id"],
    state: ["route_state"],
    extra: "keep",
  },
  {
    table: "campaign_location_discoveries_v28",
    key: ["actor_id", "location_id"],
    state: [],
    extra: "delete",
  },
  {
    table: "world_expeditions_v60",
    key: ["session_id"],
    state: ["elapsed_minutes", "camp_location_id"],
    extra: "delete",
    neutral: (row) => row.elapsed_minutes === 0 && row.camp_location_id === null,
  },
  {
    table: "world_entity_status",
    key: ["entity_kind", "entity_id"],
    state: ["status"],
    extra: "delete",
    neutral: (row) => DEFAULT_STATUSES.has(String(row.status)),
    touch: touchUpdated,
  },
  {
    table: "world_clocks",
    key: ["clock_id"],
    state: ["filled", "carried_minutes", "status"],
    extra: () => ({ status: "cancelled" }),
    neutral: (row) => row.status === "cancelled",
    touch: touchUpdated,
  },
  {
    table: "world_scheduled_events",
    key: ["event_id"],
    state: ["status", "due_minutes"],
    extra: () => ({ status: "cancelled", fired_at: null }),
    neutral: (row) => row.status === "cancelled",
  },
  {
    table: "campaign_npc_relationships_v28",
    key: ["actor_id", "npc_id"],
    state: ["disposition"],
    extra: "delete",
    touch: touchUpdated,
  },
  {
    table: "campaign_npc_relationships_v32",
    key: ["npc_id", "actor_id"],
    state: ["affinity", "trust", "fear"],
    extra: "delete",
    touch: touchUpdated,
  },
  {
    table: "campaign_faction_relations_v28",
    key: ["from_faction_id", "to_faction_id"],
    state: ["relation"],
    extra: "delete",
    touch: touchUpdated,
  },
  {
    table: "campaign_faction_relations_v32",
    key: ["from_faction_id", "to_faction_id"],
    state: ["relation"],
    extra: "delete",
    touch: touchUpdated,
  },
  // A quest that did not exist yet cannot be taken back out of the journal, so it is given up.
  {
    table: "quests",
    key: ["id"],
    state: ["status"],
    extra: () => ({ status: "failed" }),
    neutral: (row) => row.status === "failed",
    touch: touchUpdated,
  },
  {
    table: "quest_objective_progress_v33",
    key: ["quest_id", "objective_id"],
    state: ["progress", "completed_at"],
    extra: "delete",
    touch: touchUpdated,
  },
  { table: "quest_clues", key: ["id"], state: ["discovered_by_character_id", "discovered_at"], extra: "keep" },
  { table: "quest_rewards", key: ["id"], state: ["granted_to_character_id", "granted_at"], extra: "keep" },
  {
    table: "quest_reward_claims_v33",
    key: ["quest_id", "reward_id"],
    state: ["actor_id"],
    replace: true,
    extra: "delete",
  },
  {
    table: "quest_objective_completions",
    select: `SELECT completion.* FROM quest_objective_completions completion
      JOIN quests quest ON quest.id=completion.quest_id WHERE quest.campaign_id=?`,
    key: ["id"],
    state: ["completed_at"],
    extra: "delete",
  },
  { table: "story_node_state_v34", key: ["storyline_id", "node_id"], state: ["status"], extra: "keep" },
  { table: "story_discoveries_v34", key: ["storyline_id", "clue_id"], state: [], replace: true, extra: "delete" },
  {
    table: "story_plot_point_answers_v34",
    key: ["storyline_id", "plot_point_id"],
    state: ["player_answer"],
    replace: true,
    extra: "delete",
  },
  // Children of character_known_powers_v23 come first so their rows are removed before the parent's.
  {
    table: "character_known_power_sources_v24",
    select: viaProgression("character_known_power_sources_v24"),
    key: powerKey,
    state: ["source_kind"],
    replace: true,
    extra: "delete",
  },
  {
    table: "character_known_options_v25",
    select: viaProgression("character_known_options_v25"),
    key: powerKey,
    state: ["source_level"],
    replace: true,
    extra: "delete",
  },
  {
    table: "character_known_powers_v23",
    select: viaProgression("character_known_powers_v23"),
    key: powerKey,
    state: ["source_level"],
    replace: true,
    extra: "delete",
  },
  {
    table: "character_level_advancements_v23",
    select: viaProgression("character_level_advancements_v23"),
    key: ["campaign_character_id", "level"],
    state: ["advancement_id"],
    replace: true,
    extra: "delete",
  },
  {
    table: "character_progression_v23",
    key: ["campaign_character_id"],
    state: ["level", "total_xp", "milestone_count", "derived_json"],
    extra: "keep",
    touch: (current, at) => ({ ...touchUpdated(current, at), revision: Number(current.revision) + 1 }),
  },
];
