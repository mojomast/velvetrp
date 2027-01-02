import type DatabaseDriver from "better-sqlite3";
import {
  characterBuilderAllocationSchema,
  characterBuilderCompletionSchema,
  characterBuilderSelectionsSchema,
  characterDraftPinSchema,
  characterDraftViewSchema,
  type CatalogDefinition,
  type CharacterBuilderAllocation,
  type CharacterDraftPin,
  type CharacterDraftView,
  type CharacterStartingGrant,
} from "@velvet/contracts";
import { calculateCharacterDerivedStats } from "../../characterBuilderCalculator.js";
import { resolveProfileRulesetIdentity } from "../../rulesets/campaignBinding.js";
import { startingGrantsFor } from "./characterBuilderStartingGrants.js";

/** Campaign membership roles that can be represented in a draft view. */
export type CharacterBuilderRole = "owner" | "gm" | "player" | "observer";

/** Raw `character_drafts_v19` database projection. */
export interface DraftRow {
  id: string;
  campaign_id: string;
  persona_id: string;
  controller_principal_id: string;
  created_by_principal_id: string;
  status: "active" | "abandoned" | "finalized";
  durability: "durable" | "expiring";
  expires_at: string | null;
  revision: number;
  rules_profile_id: string;
  allocation_json: string;
  selections_json: string;
  created_at: string;
  updated_at: string;
}

type RaceCatalogDefinition = Extract<CatalogDefinition, { reference: { kind: "race" } }>;
type BackgroundCatalogDefinition = Extract<CatalogDefinition, { reference: { kind: "background" } }>;
type ClassCatalogDefinition = Extract<CatalogDefinition, { reference: { kind: "class" } }>;
type ClassLevelCatalogDefinition = Extract<CatalogDefinition, { reference: { kind: "class-level" } }>;
type SpellCatalogDefinition = Extract<CatalogDefinition, { reference: { kind: "spell" } }>;
type SelectedDefinitions = {
  race: RaceCatalogDefinition;
  background: BackgroundCatalogDefinition;
  klass: ClassCatalogDefinition;
  level: ClassLevelCatalogDefinition;
};

/** Collaborators used to map a persisted draft to its authoritative view. */
export interface CharacterBuilderViewMappers {
  catalogForPins(db: DatabaseDriver.Database, rulesProfileId: string, pins: CharacterDraftPin[]): CatalogDefinition[];
  pinsMatchCurrent(
    db: DatabaseDriver.Database,
    campaignId: string,
    rulesProfileId: string,
    pins: CharacterDraftPin[],
  ): boolean;
  selectedDefinitions(
    definitions: CatalogDefinition[],
    selections: ReturnType<typeof characterBuilderSelectionsSchema.parse>,
  ): SelectedDefinitions | null;
  preparedSpellDefinitions(
    definitions: CatalogDefinition[],
    selections: ReturnType<typeof characterBuilderSelectionsSchema.parse>,
  ): SpellCatalogDefinition[];
  raceAbilityDefinitions(race: RaceCatalogDefinition, definitions: CatalogDefinition[]): CatalogDefinition[] | null;
  grantsFor(background: BackgroundCatalogDefinition, choice: "kit" | "currency"): CharacterStartingGrant[];
}

/**
 * The newest immutable allocation row for a draft: a server reroll (v49) or a player reallocation
 * (character_draft_allocations_v1). Revisions are unique per draft, so the two never tie.
 */
const NEWEST_ALLOCATION_SQL = `SELECT latest.allocation_json FROM (
    SELECT reroll.revision,reroll.allocation_json FROM character_draft_rerolls_v49 reroll WHERE reroll.draft_id=draft.id
    UNION ALL
    SELECT change.revision,change.allocation_json FROM character_draft_allocations_v1 change WHERE change.draft_id=draft.id
  ) latest ORDER BY latest.revision DESC LIMIT 1`;

/** Reads a draft's raw database projection by identifier, with its effective allocation. */
export function rowFor(db: DatabaseDriver.Database, draftId: string): DraftRow | undefined {
  return db
    .prepare(
      `SELECT draft.*,COALESCE((${NEWEST_ALLOCATION_SQL}),draft.allocation_json) allocation_json
    FROM character_drafts_v19 draft WHERE draft.id=?`,
    )
    .get(draftId) as DraftRow | undefined;
}

/** Resolves the newest of creation, reroll and reallocation for a draft. */
export function allocationFor(db: DatabaseDriver.Database, row: DraftRow) {
  const latest = db
    .prepare(`SELECT (${NEWEST_ALLOCATION_SQL}) allocation_json FROM character_drafts_v19 draft WHERE draft.id=?`)
    .get(row.id) as { allocation_json: string | null } | undefined;
  return characterBuilderAllocationSchema.parse(JSON.parse(latest?.allocation_json ?? row.allocation_json));
}

/** In-memory replacements used to preview a change without writing it. */
export interface CharacterBuilderViewOverrides {
  allocation?: CharacterBuilderAllocation;
  selections?: ReturnType<typeof characterBuilderSelectionsSchema.parse>;
}

/** Reads and validates the ordered content-publication pins stored for a draft. */
export function pinsFor(db: DatabaseDriver.Database, draftId: string): CharacterDraftPin[] {
  return (
    db
      .prepare(
        `SELECT pack_id,pack_version,publication_digest FROM character_draft_pins_v19 WHERE draft_id=? ORDER BY position`,
      )
      .all(draftId) as Array<{ pack_id: string; pack_version: string; publication_digest: string }>
  ).map((row) =>
    characterDraftPinSchema.parse({
      packId: row.pack_id,
      packVersion: row.pack_version,
      publicationDigest: row.publication_digest,
    }),
  );
}

/** Maps a persisted draft and its pinned catalog state to the validated public draft view. */
export function buildView(
  db: DatabaseDriver.Database,
  row: DraftRow,
  role: CharacterBuilderRole,
  now: string,
  mappers: CharacterBuilderViewMappers,
  overrides: CharacterBuilderViewOverrides = {},
): CharacterDraftView {
  const pins = pinsFor(db, row.id);
  const allocation = overrides.allocation ?? allocationFor(db, row);
  const selections = overrides.selections ?? characterBuilderSelectionsSchema.parse(JSON.parse(row.selections_json));
  const definitions = mappers.catalogForPins(db, row.rules_profile_id, pins);
  const effectiveExpiry = row.expires_at !== null && row.expires_at <= now;
  let pinChanged = false;
  try {
    pinChanged = !mappers.pinsMatchCurrent(db, row.campaign_id, row.rules_profile_id, pins);
  } catch {
    pinChanged = true;
  }
  const chosen = mappers.selectedDefinitions(definitions, selections);
  const preparedSpells = mappers.preparedSpellDefinitions(definitions, selections);
  const issues: Array<{
    code:
      | "missing-race"
      | "missing-background"
      | "missing-class"
      | "missing-starter-grant"
      | "missing-prepared-spells"
      | "expired"
      | "pins-changed"
      | "definition-unavailable"
      | "persona-unavailable"
      | "controller-unavailable";
    path: string;
    message: string;
  }> = [];
  if (!selections.race) issues.push({ code: "missing-race", path: "selections.race", message: "Select one race." });
  if (!selections.background)
    issues.push({ code: "missing-background", path: "selections.background", message: "Select one background." });
  if (!selections.class) issues.push({ code: "missing-class", path: "selections.class", message: "Select one class." });
  if (!selections.starterGrant)
    issues.push({
      code: "missing-starter-grant",
      path: "selections.starterGrant",
      message: "Select a starter kit or currency.",
    });
  if (preparedSpells.length) {
    const permitted = new Set(
      preparedSpells.map(
        ({ reference }) =>
          `${reference.packId}\0${reference.packVersion}\0${reference.kind}\0${reference.definitionId}`,
      ),
    );
    const selected = selections.preparedSpells.map(
      (reference) => `${reference.packId}\0${reference.packVersion}\0${reference.kind}\0${reference.definitionId}`,
    );
    if (
      selected.length !== preparedSpells.length ||
      new Set(selected).size !== selected.length ||
      selected.some((key) => !permitted.has(key))
    )
      issues.push({
        code: "missing-prepared-spells",
        path: "selections.preparedSpells",
        message: "Select each exact prepared spell for this bounded class.",
      });
  }
  if (effectiveExpiry)
    issues.push({ code: "expired", path: "expiresAt", message: "This expiring draft is no longer effective." });
  if (pinChanged)
    issues.push({ code: "pins-changed", path: "pins", message: "Campaign content pins no longer match this draft." });
  const persona = db
    .prepare("SELECT fictional_confirmed,is_real_person FROM characters WHERE id=?")
    .get(row.persona_id) as { fictional_confirmed: number; is_real_person: number } | undefined;
  if (
    !persona ||
    persona.fictional_confirmed !== 1 ||
    persona.is_real_person !== 0 ||
    (row.status === "active" &&
      !!db
        .prepare("SELECT 1 FROM campaign_characters WHERE campaign_id=? AND character_id=?")
        .get(row.campaign_id, row.persona_id))
  ) {
    issues.push({
      code: "persona-unavailable",
      path: "personaId",
      message: "The selected persona is no longer eligible.",
    });
  }
  const controller = db
    .prepare(
      `SELECT membership.role,principal.id parent_id FROM campaign_memberships membership
    LEFT JOIN principals principal ON principal.id=membership.principal_id WHERE membership.campaign_id=? AND membership.principal_id=?`,
    )
    .get(row.campaign_id, row.controller_principal_id) as
    { role: CharacterBuilderRole; parent_id: string | null } | undefined;
  if (
    !controller ||
    controller.parent_id !== row.controller_principal_id ||
    !["owner", "gm", "player"].includes(controller.role)
  ) {
    issues.push({
      code: "controller-unavailable",
      path: "controllerPrincipalId",
      message: "The selected controller is no longer eligible.",
    });
  }
  if (selections.race && selections.background && selections.class && selections.starterGrant && !chosen) {
    issues.push({
      code: "definition-unavailable",
      path: "selections",
      message: "A selected definition is unavailable or not a valid level-one choice.",
    });
  }
  const [rulesetId, rulesetVersion] = resolveProfileRulesetIdentity(db, row.rules_profile_id);
  const derived = chosen
    ? calculateCharacterDerivedStats({
        rulesetId,
        rulesetVersion,
        scores: allocation.scores,
        racialBonuses: chosen.race.mechanics.attributeBonuses,
        classHp: chosen.level.mechanics.hpGain,
        raceSpeed: chosen.race.mechanics.speed,
        proficiencyBonus: chosen.level.mechanics.proficiencyBonus,
        spellcastingAttribute: chosen.klass.mechanics.primaryAttribute,
      })
    : null;
  const grants =
    chosen && selections.starterGrant
      ? startingGrantsFor(
          row.rules_profile_id,
          chosen.klass.reference,
          selections.starterGrant,
          mappers.grantsFor(chosen.background, selections.starterGrant),
        )
      : [];
  const option = (definition: CatalogDefinition) => ({
    reference: definition.reference,
    name: definition.name,
    description: definition.description,
  });
  return characterDraftViewSchema.parse({
    id: row.id,
    campaignId: row.campaign_id,
    personaId: row.persona_id,
    controllerPrincipalId: row.controller_principal_id,
    role,
    status: row.status,
    durability: row.durability,
    expiresAt: row.expires_at,
    effectivelyExpired: effectiveExpiry,
    revision: row.revision,
    rulesProfileId: row.rules_profile_id,
    rulesetId,
    rulesetVersion,
    pins,
    allocation,
    selections,
    choiceGroups: [
      {
        id: "race",
        required: true,
        options: definitions.filter((value) => value.reference.kind === "race").map(option),
      },
      {
        id: "background",
        required: true,
        options: definitions.filter((value) => value.reference.kind === "background").map(option),
      },
      {
        id: "class",
        required: true,
        options: definitions.filter((value) => value.reference.kind === "class").map(option),
      },
      { id: "starter-grant", required: true, options: ["kit", "currency"] },
      ...(preparedSpells.length
        ? [{ id: "prepared-spells" as const, required: true as const, options: preparedSpells.map(option) }]
        : []),
    ],
    completion: characterBuilderCompletionSchema.parse({ complete: issues.length === 0, issues }),
    derivedPreview: derived,
    startingGrants: grants,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}
