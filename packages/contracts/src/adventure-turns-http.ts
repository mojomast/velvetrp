import { changeKindSchema, turnRollSchema } from "./table-view.js";
import { z } from "zod";
import { sheetReferencesSchema, sheetContextSchema } from "./sheet-references.js";
import { confirmationDecisionKindSchema, narrationStatusSchema } from "./adventure-turns.js";
import { resourceIdSchema, utcIsoTimestampSchema } from "./domain-primitives.js";
import { expectedRevisionSchema, idempotencyKeySchema, revisionSchema } from "./rpg-commands.js";
import { actorIdSchema, campaignIdSchema } from "./rpg-characters.js";
import { roleSafeConfirmationPolicySchema } from "./confirmation-policy.js";

/** Maximum number of validated events emitted by one adventure-turn stream. */
export const MAX_ADVENTURE_STREAM_SEQUENCE = 1_000_000;
/** Opaque, bounded token issued only after a durable confirmation decision. */
export const adventureTurnResumeTokenSchema = z
  .string()
  .min(16)
  .max(512)
  .regex(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

/** Exact initial declaration accepted by the adventure stream. */
export const adventureTurnInitialStreamRequestSchema = z
  .object({
    campaignId: campaignIdSchema,
    sessionId: resourceIdSchema,
    actorId: actorIdSchema,
    declaration: z.string().trim().min(1).max(8_000),
    sheetReferences: sheetReferencesSchema.optional(),
    expectedRevision: expectedRevisionSchema,
    idempotencyKey: idempotencyKeySchema,
  })
  .strict();

/** Separately issued durable continuation accepted by the same stream route. */
export const adventureTurnResumeStreamRequestSchema = z
  .object({ resumeToken: adventureTurnResumeTokenSchema })
  .strict();
/** Narration-only derivative request bound to one exact prior durable turn. */
export const adventureTurnNarrationVariantStreamRequestSchema = z
  .object({
    variant: z.enum(["narration-retry", "narration-swipe"]),
    campaignId: campaignIdSchema,
    sessionId: resourceIdSchema,
    actorId: actorIdSchema,
    priorTurnId: resourceIdSchema,
    expectedRevision: expectedRevisionSchema,
    idempotencyKey: idempotencyKeySchema,
  })
  .strict();
/** Initial declaration, narration derivative, or durable continuation; the variants cannot overlap. */
export const adventureTurnStreamRequestSchema = z.union([
  adventureTurnInitialStreamRequestSchema,
  adventureTurnNarrationVariantStreamRequestSchema,
  adventureTurnResumeStreamRequestSchema,
]);

/** Public turn metadata. Provider calls, tool arguments, and principal IDs are structurally absent. */
export const adventureTurnHttpProjectionSchema = z
  .object({
    turnId: resourceIdSchema,
    campaignId: campaignIdSchema,
    sessionId: resourceIdSchema,
    actorId: actorIdSchema,
    mode: z.enum(["original", "narration-retry", "narration-swipe"]),
    priorTurnId: resourceIdSchema.nullable(),
    declaration: z.string().trim().min(1).max(8_000),
    sheetContext: sheetContextSchema.optional(),
    state: z.enum([
      "declared",
      "proposed",
      "awaiting-confirmation",
      "confirmed",
      "mechanics-committed",
      "narrating",
      "completed",
      "cancelled",
      "failed",
    ]),
    revision: revisionSchema,
    createdAt: utcIsoTimestampSchema,
    updatedAt: utcIsoTimestampSchema,
  })
  .strict();

/** Public projection of one exact proposal-bound mechanics receipt. */
export const adventureTurnPublicReceiptSchema = z
  .object({
    commandId: resourceIdSchema,
    proposalId: resourceIdSchema.nullable(),
    linkedAt: utcIsoTimestampSchema,
  })
  .strict();

/** HTTP-safe proposal with decision identity, principal, and idempotency structurally absent. */
export const adventureTurnHttpProposalSchema = z
  .object({
    proposalId: resourceIdSchema,
    position: z.number().int().min(0).max(31),
    toolName: resourceIdSchema,
    proposedAt: utcIsoTimestampSchema,
    policy: roleSafeConfirmationPolicySchema,
    confirmation: z.discriminatedUnion("state", [
      z.object({ state: z.literal("not-required") }).strict(),
      z.object({ state: z.literal("pending"), expiresAt: utcIsoTimestampSchema }).strict(),
      z
        .object({
          state: z.literal("decided"),
          decision: confirmationDecisionKindSchema,
          decidedAt: utcIsoTimestampSchema,
        })
        .strict(),
    ]),
  })
  .strict();

/** Aggregate confirmation state without private tool arguments. */
export const adventureTurnHttpConfirmationSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("none") }).strict(),
  z
    .object({
      state: z.literal("pending"),
      proposalIds: z.array(resourceIdSchema).min(1).max(32),
      expiresAt: utcIsoTimestampSchema,
    })
    .strict(),
  z
    .object({
      state: z.literal("decided"),
      decisions: z
        .array(
          z
            .object({
              proposalId: resourceIdSchema,
              decision: confirmationDecisionKindSchema,
              decidedAt: utcIsoTimestampSchema,
            })
            .strict(),
        )
        .min(1)
        .max(32),
    })
    .strict(),
]);

/** Closed hold vocabulary reported by the orchestrator; mirrors its deliberate-hold reasons. */
export const adventureNarrationHoldReasonSchema = z.enum([
  "location-mismatch",
  "already-at-location",
  "pending-compound-step",
  "attempt-impossible",
  "attempt-clarify",
  "attempt-stakes",
  "no-advertised-match",
  "unknown-person",
  "combat-refused",
  "combat-waiting",
  "campaign-over-for-character",
]);
/** Closed narration outcome vocabulary used by playtests to separate holds from gate failures. */
export const adventureNarrationOutcomeSchema = z.enum([
  "provider-accepted",
  "repair-accepted",
  "gate-rejected",
  "repair-skipped",
  "parse-failed",
  "provider-error",
  "hold-skipped-provider",
  "budget",
  "disconnected",
]);
/** Durable narration reconciliation state, including deterministic fallback text when available. */
export const adventureTurnHttpNarrationStatusSchema = z
  .object({
    status: narrationStatusSchema,
    text: z.string().min(1).max(8_000).nullable(),
    source: z.enum(["provider-assisted", "deterministic-fallback"]).nullable(),
    holdReason: adventureNarrationHoldReasonSchema.optional(),
    gateRule: z.string().trim().min(1).max(200).optional(),
    narrationOutcome: adventureNarrationOutcomeSchema.optional(),
    repairAttempted: z.boolean().optional(),
  })
  .strict();

/** Exact role-safe reconciliation response for an adventure turn. */
export const adventureTurnGetResponseSchema = z
  .object({
    turn: adventureTurnHttpProjectionSchema,
    proposals: z.array(adventureTurnHttpProposalSchema).max(32),
    confirmation: adventureTurnHttpConfirmationSchema,
    receipts: z.array(adventureTurnPublicReceiptSchema).max(32),
    narrationStatus: adventureTurnHttpNarrationStatusSchema,
    resumeToken: adventureTurnResumeTokenSchema.optional(),
  })
  .strict();

/** Maximum completed room exchanges exposed to clients or provider prompts. */
export const MAX_ADVENTURE_TRANSCRIPT_TURNS = 32;
/** Exact room locator for a bounded, role-safe adventure transcript. */
export const adventureTurnTranscriptRequestSchema = z
  .object({
    campaignId: campaignIdSchema,
    sessionId: resourceIdSchema,
  })
  .strict();
/** One collapsed original declaration and its latest completed narration derivative. */
export const adventureTurnTranscriptEntrySchema = z
  .object({
    turnId: resourceIdSchema,
    actorId: actorIdSchema,
    declaration: z.string().trim().min(1).max(8_000),
    sheetContext: sheetContextSchema.optional(),
    narration: z.string().trim().min(1).max(8_000),
    completedAt: utcIsoTimestampSchema,
    /** What the turn changed, in words players may read. */
    changes: z.array(z.string().trim().min(1).max(600)).max(24).optional(),
    /** What each change is about, in the same order as `changes`. */
    changeKinds: z.array(changeKindSchema).max(24).optional(),
    /** The roll that decided the turn, when there was one. */
    roll: turnRollSchema.optional(),
    /** Where the hero was; absent when unknown. */
    place: z.string().optional(),
  })
  .strict();
/** Oldest-to-newest bounded room transcript with coordination internals structurally absent. */
export const adventureTurnTranscriptResponseSchema = z
  .object({
    campaignId: campaignIdSchema,
    sessionId: resourceIdSchema,
    turns: z.array(adventureTurnTranscriptEntrySchema).max(MAX_ADVENTURE_TRANSCRIPT_TURNS),
  })
  .strict();

/** Exact safe locator for read-only initial-turn idempotency reconciliation. */
export const adventureTurnInitialReconcileRequestSchema = z
  .object({
    campaignId: campaignIdSchema,
    sessionId: resourceIdSchema,
    actorId: actorIdSchema,
    idempotencyKey: idempotencyKeySchema,
  })
  .strict();

/** Authority-masked initial-turn reconciliation result. Null remains race-ambiguous. */
export const adventureTurnInitialReconcileResponseSchema = z
  .object({
    result: adventureTurnGetResponseSchema.nullable(),
  })
  .strict();

/** Exact plural confirmation command bound to one observed turn revision. */
export const adventureTurnConfirmRequestSchema = z
  .object({
    proposalIds: z
      .array(resourceIdSchema)
      .min(1)
      .max(32)
      .refine((ids) => new Set(ids).size === ids.length, "proposal IDs must be unique"),
    decision: z.enum(["approve", "reject"]),
    expectedRevision: expectedRevisionSchema,
    idempotencyKey: idempotencyKeySchema,
  })
  .strict();

/** Confirmation result; approved pending work receives a restart-safe continuation token. */
export const adventureTurnConfirmResponseSchema = z
  .object({
    turn: adventureTurnHttpProjectionSchema,
    resumeToken: adventureTurnResumeTokenSchema.optional(),
  })
  .strict();

const streamSequenceSchema = z.number().int().min(0).max(MAX_ADVENTURE_STREAM_SEQUENCE);
const streamEnvelope = <K extends string, T extends z.ZodType>(type: K, payload: T) =>
  z
    .object({
      type: z.literal(type),
      sequence: streamSequenceSchema,
      timestamp: utcIsoTimestampSchema,
      payload,
    })
    .strict();

/** A stream has durably created or recovered its turn. */
export const adventureTurnStartedEventSchema = streamEnvelope(
  "turn_started",
  z.object({ turn: adventureTurnHttpProjectionSchema }).strict(),
);
/** Reviewed, non-sensitive coordination status. */
export const adventureTurnAgentStatusEventSchema = streamEnvelope(
  "agent_status",
  z
    .object({
      status: z.enum([
        "planning",
        "awaiting-confirmation",
        "pending-mechanics",
        "narrating",
        "decision-rejected",
        "expired",
      ]),
    })
    .strict(),
);
/** Public proposal event without arguments or provider internals. */
export const adventureTurnToolProposedEventSchema = streamEnvelope(
  "tool_proposed",
  z.object({ proposal: adventureTurnHttpProposalSchema }).strict(),
);
/** Durable confirmation boundary for one or more exact proposals. */
export const adventureTurnConfirmationRequiredEventSchema = streamEnvelope(
  "confirmation_required",
  z
    .object({
      proposalIds: z.array(resourceIdSchema).min(1).max(32),
      expiresAt: utcIsoTimestampSchema,
    })
    .strict(),
);
/** Mechanics event containing only durable, proposal-linked public receipts. */
export const adventureTurnMechanicsCommittedEventSchema = streamEnvelope(
  "mechanics_committed",
  z
    .object({
      receipts: z.array(adventureTurnPublicReceiptSchema).min(1).max(32),
    })
    .strict(),
);
/** One bounded piece of persisted or safely derived narration. */
export const adventureTurnNarrationDeltaEventSchema = streamEnvelope(
  "narration_delta",
  z.object({ text: z.string().min(1).max(8_000) }).strict(),
);
/**
 * Additive, display-only preview of narration still being generated: the whole accepted text so far, which
 * replaces any earlier preview. Never persisted or replayed; `narration_delta` alone is authoritative.
 */
export const adventureTurnNarrationPreviewEventSchema = streamEnvelope(
  "narration_preview",
  z.object({ text: z.string().min(1).max(8_000) }).strict(),
);
/** Maximum advertised affordances carried by one choice event. */
export const MAX_ADVENTURE_AFFORDANCES = 12;
/** Closed family vocabulary for advertised, server-authored affordances. */
export const adventureAffordanceFamilySchema = z.enum([
  "travel",
  "quest",
  "quest-lifecycle",
  "check",
  "inventory",
  "commerce",
  "power",
  "rest",
  "combat-consumable",
  "combat-power",
  "progression",
]);
/**
 * One bounded, role-safe advertised candidate the client may offer as an explicit affordance.
 * The family labels the advertised candidate family, `label` is the server-issued human-readable
 * text, and `target` is the advertised destination/vendor/target when one exists. It carries no
 * server-internal id, no private facts, no provider arguments, and no executable instruction;
 * choosing it only declares.
 */
export const adventureAffordanceSchema = z
  .object({
    family: adventureAffordanceFamilySchema,
    label: z.string().trim().min(1).max(500),
    target: z.string().trim().min(1).max(200).nullable(),
  })
  .strict();
/**
 * One bounded, non-executable list of the advertised candidates for a turn. A turn with no
 * advertised candidates emits no choice event; a turn with any emits exactly one, before terminal.
 * The list is derived from the same advertised candidate set the orchestrator already produced.
 */
export const adventureTurnChoiceEventSchema = streamEnvelope(
  "choice",
  z
    .object({
      choices: z.array(adventureAffordanceSchema).min(1).max(MAX_ADVENTURE_AFFORDANCES),
    })
    .strict(),
);
/** The single central terminal event for every opened stream. */
export const adventureTurnTerminalEventSchema = streamEnvelope(
  "terminal",
  z
    .object({
      outcome: z.enum(["done", "aborted", "error"]),
      turn: adventureTurnHttpProjectionSchema,
      narrationStatus: adventureTurnHttpNarrationStatusSchema,
      receipts: z.array(adventureTurnPublicReceiptSchema).max(32),
    })
    .strict(),
);

/** Closed discriminated SSE vocabulary. Every envelope is parsed before framing. */
export const adventureTurnStreamEventSchema = z.discriminatedUnion("type", [
  adventureTurnStartedEventSchema,
  adventureTurnAgentStatusEventSchema,
  adventureTurnToolProposedEventSchema,
  adventureTurnConfirmationRequiredEventSchema,
  adventureTurnMechanicsCommittedEventSchema,
  adventureTurnNarrationDeltaEventSchema,
  adventureTurnNarrationPreviewEventSchema,
  adventureTurnChoiceEventSchema,
  adventureTurnTerminalEventSchema,
]);

export type AdventureTurnStreamRequest = z.infer<typeof adventureTurnStreamRequestSchema>;
export type AdventureTurnGetResponse = z.infer<typeof adventureTurnGetResponseSchema>;
export type AdventureTurnTranscriptEntry = z.infer<typeof adventureTurnTranscriptEntrySchema>;
export type AdventureTurnTranscriptResponse = z.infer<typeof adventureTurnTranscriptResponseSchema>;
/** Public HTTP proposal without private decision identity. */
export type AdventureTurnHttpProposal = z.infer<typeof adventureTurnHttpProposalSchema>;
/** Safe initial-turn idempotency reconciliation locator. */
export type AdventureTurnInitialReconcileRequest = z.infer<typeof adventureTurnInitialReconcileRequestSchema>;
export type AdventureTurnConfirmRequest = z.infer<typeof adventureTurnConfirmRequestSchema>;
/** One advertised, role-safe affordance carried by the choice stream event. */
export type AdventureAffordance = z.infer<typeof adventureAffordanceSchema>;
export type AdventureTurnStreamEvent = z.infer<typeof adventureTurnStreamEventSchema>;
