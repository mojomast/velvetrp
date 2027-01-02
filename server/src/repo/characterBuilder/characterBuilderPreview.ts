import type DatabaseDriver from "better-sqlite3";
import { z } from "zod";
import {
  MAX_CHARACTER_DRAFT_LIST,
  MAX_CHARACTER_DRAFT_PREVIEW_CANDIDATES,
  MAX_CHARACTER_DRAFT_PRESETS,
  characterBuilderSelectionsSchema,
  characterDraftChangeSchema,
  characterDraftListHttpResponseSchema,
  characterDraftPresetsHttpResponseSchema,
  characterDraftPreviewEntrySchema,
  characterDraftPreviewHttpResponseSchema,
  characterDraftPreviewKeySchema,
  classCatalogDefinitionSchema,
  classLevelCatalogDefinitionSchema,
  raceCatalogDefinitionSchema,
  resourceIdSchema,
  revisionSchema,
  utcIsoTimestampSchema,
  type CatalogDefinition,
  type CharacterBuilderAllocation,
  type CharacterDerivedStats,
  type CharacterDraftChange,
  type CharacterDraftListHttpResponse,
  type CharacterDraftPresetsHttpResponse,
  type CharacterDraftPreviewEntry,
  type CharacterDraftPreviewHttpResponse,
  type CharacterDraftPreviewIssue,
  type CharacterDraftView,
} from "@velvet/contracts";
import { calculateCharacterDerivedStats } from "../../characterBuilderCalculator.js";
import { characterBuildPresetCandidates } from "../../characterBuild/presets.js";
import type { Clock } from "../../runtime.js";
import { characterBuilderAbilityIds, checkAllocationChange } from "./characterBuilderAllocation.js";
import { CharacterBuilderAuthorizationError, CharacterBuilderStaleError } from "./characterBuilderErrors.js";
import type { CharacterBuilderAuthority, CharacterBuilderReadRepository } from "./characterBuilderReadRepo.js";
import { buildView, pinsFor, rowFor, type DraftRow } from "./characterBuilderRowTypes.js";

type Selections = ReturnType<typeof characterBuilderSelectionsSchema.parse>;

/** Dependencies for the builder's pure reads: list, preview and quick-build presets. */
export interface CharacterBuilderPreviewDependencies {
  clock: Clock;
  reads: CharacterBuilderReadRepository;
}

/** Reads that never write: the resume list, what-if previews and quick builds. */
export interface CharacterBuilderPreviewRepository {
  /** Active, unexpired drafts the actor may control in a campaign, newest first (owner and GM see all). */
  listCharacterDrafts(actorPrincipalId: string, campaignId: string): CharacterDraftListHttpResponse;
  /** Applies each candidate change in memory to the current draft. Writes nothing; the revision stays. */
  previewCharacterDraft(actorPrincipalId: string, draftId: string, input: unknown): CharacterDraftPreviewHttpResponse;
  /** One complete quick build per class in the draft's pinned catalog, each checked through the preview. */
  getCharacterDraftPresets(actorPrincipalId: string, draftId: string): CharacterDraftPresetsHttpResponse;
}

/**
 * The envelope is checked here; each change is checked one by one so that a direct caller (the build
 * assistant) learns which candidate is malformed instead of losing the whole preview.
 */
const previewEnvelopeSchema = z
  .object({
    basedOnRevision: revisionSchema,
    candidates: z
      .array(z.object({ key: characterDraftPreviewKeySchema, change: z.unknown() }).strict())
      .max(MAX_CHARACTER_DRAFT_PREVIEW_CANDIDATES),
  })
  .strict()
  .refine(
    (value) => new Set(value.candidates.map((candidate) => candidate.key)).size === value.candidates.length,
    "candidate keys must be unique",
  );

function issue(code: CharacterDraftPreviewIssue["code"], path: string, message: string): CharacterDraftPreviewIssue {
  return { code, path, message };
}

/** Creates the builder's non-mutating reads over the shared authorization and catalog helpers. */
export function createCharacterBuilderPreviewRepository(
  db: DatabaseDriver.Database,
  dependencies: CharacterBuilderPreviewDependencies,
): CharacterBuilderPreviewRepository {
  const { reads } = dependencies;
  const nowIso = () => utcIsoTimestampSchema.parse(dependencies.clock.now().toISOString());

  /** Race and level-one class numbers need only race and class; the background changes none of them. */
  const derivedFor = (
    view: CharacterDraftView,
    definitions: CatalogDefinition[],
    selections: Selections,
    allocation: CharacterBuilderAllocation,
  ): { finalScores: Record<string, number>; derived: CharacterDerivedStats | null } => {
    const map = new Map(definitions.map((definition) => [reads.refKey(definition.reference), definition]));
    const race = selections.race
      ? raceCatalogDefinitionSchema.safeParse(map.get(reads.refKey(selections.race)))
      : undefined;
    const bonuses = (race?.success ? race.data.mechanics.attributeBonuses : {}) as Record<string, number | undefined>;
    const finalScores = Object.fromEntries(
      Object.entries(allocation.scores as Record<string, number>).map(([id, score]) => [
        id,
        score + (bonuses[id] ?? 0),
      ]),
    );
    const klass = selections.class
      ? classCatalogDefinitionSchema.safeParse(map.get(reads.refKey(selections.class)))
      : undefined;
    if (!race?.success || !klass?.success || !reads.raceAbilityDefinitions(race.data, definitions))
      return { finalScores, derived: null };
    const levels = klass.data.mechanics.levelRefs
      .map((reference) => classLevelCatalogDefinitionSchema.safeParse(map.get(reads.refKey(reference))))
      .filter((value) => value.success)
      .map((value) => value.data!)
      .filter(
        (value) =>
          value.mechanics.level === 1 && reads.refKey(value.mechanics.classRef) === reads.refKey(klass.data.reference),
      );
    if (levels.length !== 1) return { finalScores, derived: null };
    const derived = calculateCharacterDerivedStats({
      rulesetId: view.rulesetId,
      rulesetVersion: view.rulesetVersion,
      scores: allocation.scores,
      racialBonuses: race.data.mechanics.attributeBonuses,
      classHp: levels[0]!.mechanics.hpGain,
      raceSpeed: race.data.mechanics.speed,
      proficiencyBonus: levels[0]!.mechanics.proficiencyBonus,
      spellcastingAttribute: klass.data.mechanics.primaryAttribute,
    });
    return { finalScores, derived };
  };

  /** Fills the prepared spells a class change implies, so the saved change leaves the draft complete. */
  const normalize = (change: CharacterDraftChange, current: Selections, definitions: CatalogDefinition[]) => {
    if (change.selections?.class === undefined || change.selections.preparedSpells !== undefined)
      return characterDraftChangeSchema.parse(change);
    const spells = reads
      .preparedSpellDefinitions(definitions, { ...current, class: change.selections.class })
      .map((definition) => definition.reference);
    if (spells.length === 0 && current.preparedSpells.length === 0) return characterDraftChangeSchema.parse(change);
    return characterDraftChangeSchema.parse({
      ...change,
      selections: { ...change.selections, preparedSpells: spells },
    });
  };

  /** Applies candidates in memory to one authorized draft row. */
  const previewRow = (
    row: DraftRow,
    auth: CharacterBuilderAuthority,
    candidates: Array<{ key: string; change: unknown }>,
  ): Omit<CharacterDraftPreviewHttpResponse, "basedOnRevision"> => {
    const now = nowIso();
    const view = buildView(db, row, auth.role, now, reads.viewMappers);
    const definitions = reads.catalogForPins(row.rules_profile_id, pinsFor(db, row.id));
    const locked = row.status !== "active" || view.effectivelyExpired;
    const lockIssue = issue(
      "draft-locked",
      "status",
      row.status === "active" ? "This draft has expired." : `This draft is ${row.status} and can no longer change.`,
    );
    const baseline = derivedFor(view, definitions, view.selections, view.allocation);
    const current = characterDraftPreviewEntrySchema.parse({
      valid: !locked,
      issues: locked ? [lockIssue] : [],
      normalizedChange: null,
      finalScores: baseline.finalScores,
      derived: baseline.derived,
      completion: view.completion,
    });
    const kinds = new Map<string, string>();
    for (const definition of definitions) kinds.set(reads.refKey(definition.reference), definition.reference.kind);
    const entries = candidates.map(({ key, change }): CharacterDraftPreviewEntry & { key: string } => {
      const issues: CharacterDraftPreviewIssue[] = locked ? [lockIssue] : [];
      const parsed = characterDraftChangeSchema.safeParse(change);
      if (!parsed.success) {
        const first = parsed.error.issues[0];
        const where = first?.path.length ? first.path.join(".") : "change";
        issues.push(issue("invalid-change", where.slice(0, 200), "This change is not in a shape the builder accepts."));
      } else {
        const patch = parsed.data.selections ?? {};
        for (const field of ["race", "background", "class"] as const) {
          const reference = patch[field];
          if (reference && kinds.get(reads.refKey(reference)) !== field)
            issues.push(issue("option-unavailable", `selections.${field}`, `That ${field} is not offered here.`));
        }
        if ((patch.preparedSpells ?? []).some((reference) => kinds.get(reads.refKey(reference)) !== "spell"))
          issues.push(
            issue("option-unavailable", "selections.preparedSpells", "A prepared spell is not offered here."),
          );
        if (parsed.data.allocation !== undefined) {
          const checked = checkAllocationChange(row.rules_profile_id, parsed.data.allocation);
          if (!checked.ok) issues.push(issue("allocation-invalid", "allocation", checked.message));
        }
      }
      if (issues.length || !parsed.success)
        return {
          key,
          valid: false,
          issues: issues.slice(0, 16),
          normalizedChange: null,
          finalScores: null,
          derived: null,
          completion: view.completion,
        };
      const normalized = normalize(parsed.data, view.selections, definitions);
      const selections = characterBuilderSelectionsSchema.parse({ ...view.selections, ...normalized.selections });
      const allocation = (normalized.allocation ?? view.allocation) as CharacterBuilderAllocation;
      const candidateView = buildView(db, row, auth.role, now, reads.viewMappers, { selections, allocation });
      const numbers = derivedFor(candidateView, definitions, selections, allocation);
      return {
        key,
        valid: true,
        issues: [],
        normalizedChange: normalized,
        finalScores: numbers.finalScores,
        derived: numbers.derived,
        completion: candidateView.completion,
      };
    });
    return { current, candidates: entries };
  };

  const authorized = (actorPrincipalId: string, draftId: string) => {
    const found = reads.getAuthorized(actorPrincipalId, draftId);
    if (!found) throw new CharacterBuilderAuthorizationError();
    return found;
  };

  return {
    listCharacterDrafts(actorPrincipalId, campaignId) {
      const actor = resourceIdSchema.parse(actorPrincipalId);
      const campaign = resourceIdSchema.parse(campaignId);
      return db.transaction(() => {
        const auth = reads.authority(actor, campaign);
        if (!auth) throw new CharacterBuilderAuthorizationError();
        if (!["owner", "gm", "player"].includes(auth.role)) return { drafts: [] };
        const now = nowIso();
        const privileged = auth.role === "owner" || auth.role === "gm";
        const ids = db
          .prepare(
            `SELECT id FROM character_drafts_v19 WHERE campaign_id=? AND status='active'
            AND (expires_at IS NULL OR expires_at>?) AND (?=1 OR controller_principal_id=?)
            ORDER BY updated_at DESC, id DESC LIMIT ?`,
          )
          .all(campaign, now, privileged ? 1 : 0, actor, MAX_CHARACTER_DRAFT_LIST) as Array<{ id: string }>;
        const drafts = ids.map(({ id }) => {
          const row = rowFor(db, id)!;
          if (!reads.mayControl(actor, auth, row.controller_principal_id))
            throw new Error("character draft list authority is malformed");
          const view = buildView(db, row, auth.role, now, reads.viewMappers);
          const nameOf = (group: "race" | "class") => {
            const reference = view.selections[group];
            const options = view.choiceGroups.find((value) => value.id === group)?.options as
              | Array<{
                  reference: { packId: string; packVersion: string; kind: string; definitionId: string };
                  name: string;
                }>
              | undefined;
            if (!reference) return null;
            return options?.find((option) => reads.refKey(option.reference) === reads.refKey(reference))?.name ?? null;
          };
          return {
            id: view.id,
            personaId: view.personaId,
            status: "active" as const,
            revision: view.revision,
            updatedAt: view.updatedAt,
            complete: view.completion.complete,
            raceName: nameOf("race"),
            className: nameOf("class"),
          };
        });
        return characterDraftListHttpResponseSchema.parse({ drafts });
      })();
    },
    previewCharacterDraft(actorPrincipalId, draftId, input) {
      return db.transaction(() => {
        const found = authorized(actorPrincipalId, draftId);
        const envelope = previewEnvelopeSchema.parse(input);
        if (envelope.basedOnRevision !== found.row.revision) throw new CharacterBuilderStaleError();
        return characterDraftPreviewHttpResponseSchema.parse({
          basedOnRevision: found.row.revision,
          ...previewRow(found.row, found.auth, envelope.candidates),
        });
      })();
    },
    getCharacterDraftPresets(actorPrincipalId, draftId) {
      return db.transaction(() => {
        const found = authorized(actorPrincipalId, draftId);
        const definitions = reads.catalogForPins(found.row.rules_profile_id, pinsFor(db, found.row.id));
        const abilityIds = Object.keys(
          (JSON.parse(found.row.allocation_json) as { scores: Record<string, number> }).scores,
        );
        const canonical = characterBuilderAbilityIds(found.row.rules_profile_id);
        const ordered = canonical.filter((id) => abilityIds.includes(id));
        const candidates = characterBuildPresetCandidates(definitions, ordered.length === 6 ? ordered : abilityIds);
        const presets: CharacterDraftPresetsHttpResponse["presets"] = [];
        for (let start = 0; start < candidates.length; start += MAX_CHARACTER_DRAFT_PREVIEW_CANDIDATES) {
          const chunk = candidates.slice(start, start + MAX_CHARACTER_DRAFT_PREVIEW_CANDIDATES);
          const { candidates: entries } = previewRow(
            found.row,
            found.auth,
            chunk.map((candidate, index) => ({ key: `p${start + index}`, change: candidate.change })),
          );
          entries.forEach((entry, index) => {
            const candidate = chunk[index]!;
            if (entry.valid && entry.completion.complete && entry.derived && entry.normalizedChange)
              presets.push({
                id: candidate.id,
                name: candidate.name,
                pitch: candidate.pitch,
                change: entry.normalizedChange,
                derived: entry.derived,
              });
          });
        }
        return characterDraftPresetsHttpResponseSchema.parse({
          presets: presets.slice(0, MAX_CHARACTER_DRAFT_PRESETS),
        });
      })();
    },
  };
}
