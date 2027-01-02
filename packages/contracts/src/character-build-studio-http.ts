import { z } from "zod";
import {
  characterBuilderAllocationChangeSchema,
  characterBuilderCompletionSchema,
  characterBuilderSelectionPatchSchema,
  characterDerivedStatsSchema,
} from "./character-builder.js";
import { attributeIdSchema } from "./content-catalog.js";
import { resourceIdSchema, utcIsoTimestampSchema } from "./domain-primitives.js";
import { idempotencyKeySchema, revisionSchema } from "./rpg-commands.js";

/** Tool name the build assistant forces on the model. */
export const CHARACTER_BUILD_ADVICE_TOOL = "submit_build_advice" as const;
/** Problem codes for the build assistant route. A stale revision reuses CHARACTER_DRAFT_STALE (409). */
export const CHARACTER_ASSISTANT_RATE_LIMITED = "CHARACTER_ASSISTANT_RATE_LIMITED" as const;
export const CHARACTER_ASSISTANT_RATE_LIMITED_STATUS = 429 as const;
export const CHARACTER_ASSISTANT_REPLAY_CONFLICT = "CHARACTER_ASSISTANT_REPLAY_CONFLICT" as const;
export const CHARACTER_ASSISTANT_REPLAY_CONFLICT_STATUS = 409 as const;
export const CHARACTER_DRAFT_STALE = "CHARACTER_DRAFT_STALE" as const;

export const MAX_CHARACTER_DRAFT_LIST = 20;
export const MAX_CHARACTER_DRAFT_PREVIEW_CANDIDATES = 24;
export const MAX_CHARACTER_DRAFT_PRESETS = 16;
export const MAX_CHARACTER_BUILD_PROPOSALS = 3;
export const MAX_CHARACTER_BUILD_PROPOSAL_DIFF = 24;
export const MAX_CHARACTER_BUILD_ASSISTANT_MESSAGE = 800;
export const MAX_CHARACTER_BUILD_ASSISTANT_HISTORY = 8;
export const MAX_CHARACTER_BUILD_ASSISTANT_HISTORY_TEXT = 1_200;
export const MAX_CHARACTER_BUILD_ASSISTANT_ANSWER = 1_500;

/**
 * One change a player (or a proposal) may make to a draft: selections, a new
 * allocation, or both. A server roll is not a change; use the reroll command.
 */
export const characterDraftChangeSchema = z
  .object({
    selections: characterBuilderSelectionPatchSchema.optional(),
    allocation: characterBuilderAllocationChangeSchema.optional(),
  })
  .strict()
  .refine(
    (value) => value.selections !== undefined || value.allocation !== undefined,
    "a change needs selections or an allocation",
  );

/** Resume list: active drafts only, newest first, no controller identity. */
export const characterDraftListItemSchema = z
  .object({
    id: resourceIdSchema,
    personaId: resourceIdSchema,
    status: z.literal("active"),
    revision: revisionSchema,
    updatedAt: utcIsoTimestampSchema,
    complete: z.boolean(),
    raceName: z.string().trim().min(1).max(200).nullable(),
    className: z.string().trim().min(1).max(200).nullable(),
  })
  .strict();
export const characterDraftListHttpResponseSchema = z
  .object({ drafts: z.array(characterDraftListItemSchema).max(MAX_CHARACTER_DRAFT_LIST) })
  .strict();

/** Client-chosen candidate label, unique within one preview request. */
export const characterDraftPreviewKeySchema = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[A-Za-z0-9._:-]+$/);
export const characterDraftPreviewCandidateSchema = z
  .object({ key: characterDraftPreviewKeySchema, change: characterDraftChangeSchema })
  .strict();
export const characterDraftPreviewHttpInputSchema = z
  .object({
    basedOnRevision: revisionSchema,
    candidates: z.array(characterDraftPreviewCandidateSchema).max(MAX_CHARACTER_DRAFT_PREVIEW_CANDIDATES),
  })
  .strict()
  .superRefine((value, context) => {
    const seen = new Set<string>();
    value.candidates.forEach((candidate, index) => {
      if (seen.has(candidate.key))
        context.addIssue({
          code: "custom",
          path: ["candidates", index, "key"],
          message: "candidate keys must be unique",
        });
      seen.add(candidate.key);
    });
  });

/** Why a candidate change cannot be applied to the draft as it is now. */
export const characterDraftPreviewIssueSchema = z
  .object({
    code: z.enum(["invalid-change", "option-unavailable", "allocation-invalid", "draft-locked"]),
    path: z.string().min(1).max(200),
    message: z.string().min(1).max(500),
  })
  .strict();
/** Final ability scores after ancestry bonuses, keyed by the draft's own ability ids. */
export const characterDraftFinalScoresSchema = z
  .partialRecord(attributeIdSchema, z.number().int().min(1).max(30))
  .refine((value) => Object.keys(value).length <= 6, "at most six ability scores");
export const characterDraftPreviewEntrySchema = z
  .object({
    valid: z.boolean(),
    issues: z.array(characterDraftPreviewIssueSchema).max(16),
    /** The change as it would be saved; fills preparedSpells when the class changes. */
    normalizedChange: characterDraftChangeSchema.nullable(),
    finalScores: characterDraftFinalScoresSchema.nullable(),
    /** Present once race and class are both set. */
    derived: characterDerivedStatsSchema.nullable(),
    completion: characterBuilderCompletionSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.valid !== (value.issues.length === 0))
      context.addIssue({ code: "custom", path: ["valid"], message: "valid must exactly reflect issues" });
    if (!value.valid && value.normalizedChange !== null)
      context.addIssue({ code: "custom", path: ["normalizedChange"], message: "invalid entries have no change" });
  });
export const characterDraftPreviewCandidateEntrySchema = characterDraftPreviewEntrySchema.safeExtend({
  key: characterDraftPreviewKeySchema,
});
export const characterDraftPreviewHttpResponseSchema = z
  .object({
    basedOnRevision: revisionSchema,
    /** The draft as saved; normalizedChange is null here. */
    current: characterDraftPreviewEntrySchema,
    candidates: z.array(characterDraftPreviewCandidateEntrySchema).max(MAX_CHARACTER_DRAFT_PREVIEW_CANDIDATES),
  })
  .strict();

export const characterDraftPresetSchema = z
  .object({
    id: resourceIdSchema,
    name: z.string().trim().min(1).max(60),
    pitch: z.string().trim().min(1).max(200),
    change: characterDraftChangeSchema,
    derived: characterDerivedStatsSchema,
  })
  .strict();
export const characterDraftPresetsHttpResponseSchema = z
  .object({ presets: z.array(characterDraftPresetSchema).max(MAX_CHARACTER_DRAFT_PRESETS) })
  .strict();

export const characterBuildAssistantTurnSchema = z
  .object({
    role: z.enum(["player", "guide"]),
    text: z.string().trim().min(1).max(MAX_CHARACTER_BUILD_ASSISTANT_HISTORY_TEXT),
  })
  .strict();
export const characterBuildAssistantRequestSchema = z
  .object({
    basedOnRevision: revisionSchema,
    idempotencyKey: idempotencyKeySchema,
    message: z.string().trim().min(1).max(MAX_CHARACTER_BUILD_ASSISTANT_MESSAGE),
    history: z.array(characterBuildAssistantTurnSchema).max(MAX_CHARACTER_BUILD_ASSISTANT_HISTORY),
  })
  .strict();

/** One row of a proposal's before → after table; the server writes it, never the model. */
export const characterBuildProposalDiffRowSchema = z
  .object({
    path: z.string().min(1).max(200),
    label: z.string().trim().min(1).max(120),
    before: z.string().max(200).nullable(),
    after: z.string().max(200).nullable(),
  })
  .strict();
export const characterBuildProposalSchema = z
  .object({
    /** sha256(revision + change), lowercase hex. */
    proposalId: z.string().regex(/^[0-9a-f]{64}$/),
    title: z.string().trim().min(1).max(80),
    why: z.string().trim().min(1).max(400),
    change: characterDraftChangeSchema,
    diff: z.array(characterBuildProposalDiffRowSchema).min(1).max(MAX_CHARACTER_BUILD_PROPOSAL_DIFF),
  })
  .strict();
export const characterBuildAssistantResponseSchema = z
  .object({
    basedOnRevision: revisionSchema,
    source: z.enum(["model", "guide"]),
    answer: z.string().trim().min(1).max(MAX_CHARACTER_BUILD_ASSISTANT_ANSWER),
    proposals: z.array(characterBuildProposalSchema).max(MAX_CHARACTER_BUILD_PROPOSALS),
    droppedProposals: z.number().int().min(0).max(MAX_CHARACTER_BUILD_PROPOSALS),
  })
  .strict();

export type CharacterDraftChange = z.infer<typeof characterDraftChangeSchema>;
export type CharacterDraftListItem = z.infer<typeof characterDraftListItemSchema>;
export type CharacterDraftListHttpResponse = z.infer<typeof characterDraftListHttpResponseSchema>;
export type CharacterDraftPreviewCandidate = z.infer<typeof characterDraftPreviewCandidateSchema>;
export type CharacterDraftPreviewHttpInput = z.infer<typeof characterDraftPreviewHttpInputSchema>;
export type CharacterDraftPreviewIssue = z.infer<typeof characterDraftPreviewIssueSchema>;
export type CharacterDraftFinalScores = z.infer<typeof characterDraftFinalScoresSchema>;
export type CharacterDraftPreviewEntry = z.infer<typeof characterDraftPreviewEntrySchema>;
export type CharacterDraftPreviewCandidateEntry = z.infer<typeof characterDraftPreviewCandidateEntrySchema>;
export type CharacterDraftPreviewHttpResponse = z.infer<typeof characterDraftPreviewHttpResponseSchema>;
export type CharacterDraftPreset = z.infer<typeof characterDraftPresetSchema>;
export type CharacterDraftPresetsHttpResponse = z.infer<typeof characterDraftPresetsHttpResponseSchema>;
export type CharacterBuildAssistantTurn = z.infer<typeof characterBuildAssistantTurnSchema>;
export type CharacterBuildAssistantRequest = z.infer<typeof characterBuildAssistantRequestSchema>;
export type CharacterBuildProposalDiffRow = z.infer<typeof characterBuildProposalDiffRowSchema>;
export type CharacterBuildProposal = z.infer<typeof characterBuildProposalSchema>;
export type CharacterBuildAssistantResponse = z.infer<typeof characterBuildAssistantResponseSchema>;
