import { createHash } from "node:crypto";
import type DatabaseDriver from "better-sqlite3";
import {
  MAX_ADVENTURE_TRANSCRIPT_TURNS,
  MAX_REPLAY_TURNS,
  adventureTurnTranscriptEntrySchema,
  privateAdventureTurnSchema,
  privateGenerationDraftSchema,
  resourceIdSchema,
  roleSafeAdventureTurnSchema,
  roleSafeGenerationDraftSchema,
  sheetContextSchema,
  type AdventureTurnTranscriptEntry,
  type PrivateAdventureTurn,
  type PrivateGenerationDraft,
  type RoleSafeAdventureTurn,
  type RoleSafeGenerationDraft,
} from "@velvet/contracts";
import { AdventureTurnUnavailableError } from "./errors.js";
import { timelineLineage, visibleTurnSql } from "../campaign/timelineLineage.js";
import { boundAdventureQuestReceipts } from "../quest/adventureQuestBinding.js";

type Database = DatabaseDriver.Database;
/** Principal-sensitive adventure-turn projection. */
export type AdventureTurnProjection = PrivateAdventureTurn | RoleSafeAdventureTurn;
/** Principal-sensitive generated-draft projection. */
export type GenerationDraftProjection = PrivateGenerationDraft | RoleSafeGenerationDraft;

/** As a transcript limit: the story as far back as a replay holds it, and one turn more to tell that there was more. */
export const WHOLE_STORY = Infinity;

/** Read-only M1.10 repository surface. */
export interface AdventureTurnReadRepository {
  /** Reads one turn, structurally redacting private coordination metadata when necessary. */
  getAdventureTurn(principalId: string, turnId: string): AdventureTurnProjection | null;
  /** Finds one committed original turn by its exact safe submission locator and current action authority. */
  getAdventureTurnByInitialIdempotencyKey(
    principalId: string,
    campaignId: string,
    sessionId: string,
    actorId: string,
    idempotencyKey: string,
  ): AdventureTurnProjection | null;
  /** Reads one generation draft, exposing staged content only to current owner/GM principals. */
  getGenerationDraft(principalId: string, draftId: string): GenerationDraftProjection | null;
  /** Reads persisted fallback narration from the exact terminal coordination command. */
  getAdventureTurnNarration(principalId: string, turnId: string): string | null;
  /** Optional actor scope requires current control and is applied before the result limit. */
  getAdventureTurnTranscript(
    principalId: string,
    campaignId: string,
    sessionId: string,
    limit?: number,
    actorId?: string,
  ): AdventureTurnTranscriptEntry[];
  /** Finds an idempotent draft create without exposing cross-campaign data. */
  getGenerationDraftByIdempotencyKey(
    principalId: string,
    campaignId: string,
    idempotencyKey: string,
  ): GenerationDraftProjection | null;
}

const rootTurnId = (db: Database, campaignId: string, turnId: string): string => {
  let current = turnId;
  const visited = new Set<string>();
  while (true) {
    if (visited.has(current)) throw new Error("adventure turn ancestry contains a cycle");
    visited.add(current);
    const row = db
      .prepare("SELECT mode,prior_turn_id FROM adventure_turns WHERE campaign_id=? AND id=?")
      .get(campaignId, current) as { mode: string; prior_turn_id: string | null } | undefined;
    if (!row) throw new Error("adventure turn ancestry is incomplete");
    if (row.mode === "original") return current;
    if (!row.prior_turn_id) throw new Error("adventure turn ancestry is incomplete");
    current = row.prior_turn_id;
  }
};
const receipts = (db: Database, campaignId: string, turnId: string) => {
  const root = rootTurnId(db, campaignId, turnId);
  const linked = (
    db
      .prepare(
        `SELECT link_id,command_id,proposal_id,source_turn_id,linked_at FROM turn_mechanics_links_v36
    WHERE campaign_id=? AND root_turn_id=? ORDER BY linked_at,link_id`,
      )
      .all(campaignId, root) as any[]
  ).map((row) => ({
    linkId: row.link_id,
    campaignId,
    commandId: row.command_id,
    proposalId: row.proposal_id,
    sourceTurnId: row.source_turn_id,
    linkedAt: row.linked_at,
  }));
  const generalized = (
    db
      .prepare(
        `SELECT link_id,proposal_id,command_id,linked_at FROM agent_generalized_receipts_v39
    WHERE campaign_id=? AND turn_id=? ORDER BY linked_at,link_id`,
      )
      .all(campaignId, root) as any[]
  ).map((row) => ({
    linkId: row.link_id,
    campaignId,
    commandId: row.command_id,
    proposalId: row.proposal_id,
    sourceTurnId: root,
    linkedAt: row.linked_at,
  }));
  const exactTravel = (
    db
      .prepare(
        `SELECT binding_id link_id,world_command_id command_id,linked_at FROM exact_candidate_provider_bindings_v48
    WHERE campaign_id=? AND turn_id=? ORDER BY linked_at,binding_id`,
      )
      .all(campaignId, root) as any[]
  ).map((row) => ({
    linkId: row.link_id,
    campaignId,
    commandId: row.command_id,
    proposalId: null,
    sourceTurnId: root,
    linkedAt: row.linked_at,
  }));
  const questProgress = boundAdventureQuestReceipts(db, campaignId, root).map((row) => ({
    linkId: `quest-${createHash("sha256").update(`${campaignId}\0${root}\0${row.commandId}`).digest("hex").slice(0, 40)}`,
    campaignId,
    commandId: row.commandId,
    proposalId: null,
    sourceTurnId: root,
    linkedAt: row.linkedAt,
  }));
  const checks = (
    db
      .prepare(
        `SELECT command_id,occurred_at FROM adventure_check_executions_v54 WHERE campaign_id=? AND turn_id=?
    ORDER BY occurred_at,command_id`,
      )
      .all(campaignId, root) as Array<{ command_id: string; occurred_at: string }>
  ).map((row) => ({
    linkId: `check-${createHash("sha256").update(`${campaignId}\0${root}\0${row.command_id}`).digest("hex").slice(0, 40)}`,
    campaignId,
    commandId: row.command_id,
    proposalId: null,
    sourceTurnId: root,
    linkedAt: row.occurred_at,
  }));
  const inventory = (
    db
      .prepare(
        `SELECT execution.inventory_command_id command_id,execution.proposal_id,execution.occurred_at
    FROM adventure_inventory_executions_v55 execution WHERE execution.campaign_id=? AND execution.turn_id=? ORDER BY execution.occurred_at,execution.execution_id`,
      )
      .all(campaignId, root) as any[]
  ).map((row) => ({
    linkId: `inventory-${createHash("sha256").update(`${campaignId}\0${root}\0${row.command_id}`).digest("hex").slice(0, 40)}`,
    campaignId,
    commandId: row.command_id,
    proposalId: row.proposal_id,
    sourceTurnId: root,
    linkedAt: row.occurred_at,
  }));
  const exactActions = (
    db
      .prepare(
        `SELECT command_id,proposal_id,occurred_at FROM adventure_exact_action_executions_v56 WHERE campaign_id=? AND turn_id=? ORDER BY occurred_at,execution_id`,
      )
      .all(campaignId, root) as any[]
  ).map((row) => ({
    linkId: `action-${createHash("sha256").update(`${campaignId}\0${root}\0${row.command_id}`).digest("hex").slice(0, 40)}`,
    campaignId,
    commandId: row.command_id,
    proposalId: row.proposal_id,
    sourceTurnId: root,
    linkedAt: row.occurred_at,
  }));
  const commerce = (
    db
      .prepare(
        "SELECT command_id,proposal_id,occurred_at FROM adventure_commerce_executions_v57 WHERE campaign_id=? AND turn_id=? ORDER BY occurred_at,execution_id",
      )
      .all(campaignId, root) as any[]
  ).map((row) => ({
    linkId: `commerce-${createHash("sha256").update(`${campaignId}\0${root}\0${row.command_id}`).digest("hex").slice(0, 40)}`,
    campaignId,
    commandId: row.command_id,
    proposalId: row.proposal_id,
    sourceTurnId: root,
    linkedAt: row.occurred_at,
  }));
  const journeys = (
    db
      .prepare(
        "SELECT command_id,occurred_at FROM world_actor_journey_executions_v1 WHERE campaign_id=? AND turn_id=? ORDER BY occurred_at,command_id",
      )
      .all(campaignId, root) as Array<{ command_id: string; occurred_at: string }>
  ).map((row) => ({
    linkId: `journey-${row.command_id}`,
    campaignId,
    commandId: row.command_id,
    proposalId: null,
    sourceTurnId: root,
    linkedAt: row.occurred_at,
  }));
  const attempts = (
    db
      .prepare(
        "SELECT command_id,committed_at occurred_at FROM turn_attempt_executions WHERE campaign_id=? AND turn_id=? AND state='committed'",
      )
      .all(campaignId, root) as Array<{ command_id: string; occurred_at: string }>
  ).map((row) => ({
    linkId: `attempt-${row.command_id}`,
    campaignId,
    commandId: row.command_id,
    proposalId: null,
    sourceTurnId: root,
    linkedAt: row.occurred_at,
  }));
  const rootRow = db
    .prepare("SELECT timeline_id,actor_id FROM adventure_turns WHERE campaign_id=? AND id=?")
    .get(campaignId, root) as { timeline_id: string; actor_id: string } | undefined;
  if (!rootRow) throw new Error("adventure turn receipt root is unavailable");
  const proposals = db
    .prepare(
      `SELECT proposal.proposal_id,proposal.position,binding.execution_idempotency_key FROM tool_proposals proposal
    JOIN tool_proposal_execution_bindings_v37 binding ON binding.campaign_id=proposal.campaign_id AND binding.turn_id=proposal.turn_id
      AND binding.proposal_id=proposal.proposal_id
    LEFT JOIN confirmation_decisions decision ON decision.campaign_id=proposal.campaign_id AND decision.turn_id=proposal.turn_id
      AND decision.proposal_id=proposal.proposal_id WHERE proposal.campaign_id=? AND proposal.turn_id=?
      AND (proposal.requires_confirmation=0 OR decision.decision='approved') ORDER BY proposal.position`,
    )
    .all(campaignId, root) as Array<{ proposal_id: string; position: number; execution_idempotency_key: string }>;
  const unbound = proposals.filter((proposal) => !linked.some((link) => link.proposalId === proposal.proposal_id));
  const invalidCommand = db
    .prepare(
      `SELECT command.command_id FROM campaign_commands command LEFT JOIN tool_proposal_execution_bindings_v37 binding
      ON binding.campaign_id=command.campaign_id AND binding.execution_idempotency_key=command.idempotency_key
      AND binding.source_turn_id=command.source_turn_id AND binding.timeline_id=command.timeline_id
      AND binding.actor_id=command.actor_id AND binding.command_type=command.type
    WHERE command.campaign_id=? AND command.timeline_id=? AND command.actor_id=? AND command.source_turn_id=? AND binding.proposal_id IS NULL LIMIT 1`,
    )
    .get(campaignId, rootRow.timeline_id, rootRow.actor_id, root) as { command_id: string } | undefined;
  if (invalidCommand) throw new Error("source-turn command receipt has no exact proposal execution binding");
  const commands = db
    .prepare(
      `SELECT command.command_id,event.occurred_at,binding.proposal_id FROM campaign_commands command
    JOIN command_receipts receipt ON receipt.campaign_id=command.campaign_id AND receipt.command_id=command.command_id
    JOIN campaign_events event ON event.campaign_id=receipt.campaign_id AND event.event_id=receipt.event_id
      AND event.command_id=receipt.command_id
    JOIN tool_proposal_execution_bindings_v37 binding ON binding.campaign_id=command.campaign_id
        AND binding.execution_idempotency_key=command.idempotency_key AND binding.source_turn_id=command.source_turn_id
        AND binding.timeline_id=command.timeline_id AND binding.actor_id=command.actor_id AND binding.command_type=command.type
      WHERE command.campaign_id=? AND command.timeline_id=? AND command.actor_id=?
      AND command.source_turn_id=? AND event.timeline_id=? AND event.actor_id=? AND event.source_turn_id=?
      AND NOT EXISTS(SELECT 1 FROM turn_mechanics_links_v36 link WHERE link.campaign_id=command.campaign_id AND link.command_id=command.command_id)
    ORDER BY receipt.revision_after,command.command_id`,
    )
    .all(
      campaignId,
      rootRow.timeline_id,
      rootRow.actor_id,
      root,
      rootRow.timeline_id,
      rootRow.actor_id,
      root,
    ) as Array<{ command_id: string; proposal_id: string; occurred_at: string }>;
  if (commands.length > unbound.length) throw new Error("source-turn command receipts exceed approved proposals");
  const recoverable = commands.map((entry) => {
    const proposal = unbound.find((candidate) => candidate.proposal_id === entry.proposal_id);
    if (!proposal) throw new Error("source-turn command receipt proposal execution binding is invalid");
    unbound.splice(unbound.indexOf(proposal), 1);
    return {
      linkId: `recoverable-${createHash("sha256").update(`${campaignId}\0${root}\0${proposal.proposal_id}\0${entry.command_id}`).digest("hex").slice(0, 40)}`,
      campaignId,
      commandId: entry.command_id,
      proposalId: proposal.proposal_id,
      sourceTurnId: root,
      linkedAt: entry.occurred_at,
    };
  });
  return {
    links: [
      ...linked,
      ...recoverable,
      ...generalized,
      ...exactTravel,
      ...questProgress,
      ...checks,
      ...inventory,
      ...exactActions,
      ...commerce,
      ...journeys,
      ...attempts,
    ].sort((left, right) => left.linkedAt.localeCompare(right.linkedAt) || left.linkId.localeCompare(right.linkId)),
    recoverableCount: recoverable.length,
    approvedCount: proposals.length,
    generalizedCount:
      generalized.length +
      exactTravel.length +
      questProgress.length +
      checks.length +
      inventory.length +
      exactActions.length +
      commerce.length +
      journeys.length +
      attempts.length,
  };
};

/** Creates principal-sensitive, non-mutating turn and draft projections. */
export function createAdventureTurnReadRepository(db: Database): AdventureTurnReadRepository {
  // Existing immutable creation events hold the server-resolved reference snapshot.
  // Older turns have no context. No schema migration or mutable sidecar is needed.
  const sheetContext = (campaignId: string, turnId: string) => {
    const row = db
      .prepare(
        `SELECT json_extract(event_json,'$.sheetContext') context FROM adventure_coordination_events_v36
      WHERE aggregate_kind='turn' AND campaign_id=? AND aggregate_id=? AND resulting_revision=0`,
      )
      .get(campaignId, turnId) as { context: string | null } | undefined;
    return row?.context ? { sheetContext: sheetContextSchema.parse(JSON.parse(row.context)) } : {};
  };
  const membership = (principalId: string, campaignId: string) =>
    db
      .prepare("SELECT role FROM campaign_memberships WHERE campaign_id=? AND principal_id=?")
      .get(campaignId, principalId) as { role: string } | undefined;
  const canSeePrivateTurn = (principalId: string, row: any, role: string) =>
    role === "owner" ||
    role === "gm" ||
    row.principal_id === principalId ||
    Boolean(
      db
        .prepare(
          "SELECT 1 FROM campaign_actor_private_state WHERE campaign_id=? AND actor_id=? AND controller_principal_id=?",
        )
        .get(row.campaign_id, row.actor_id, principalId),
    );
  const proposalRows = (turnId: string) =>
    db
      .prepare(
        `SELECT proposal.*,COALESCE(binding.execution_idempotency_key,combat.execution_idempotency_key,inventory.execution_idempotency_key,commerce.execution_idempotency_key,action.execution_idempotency_key) execution_idempotency_key,
    CASE WHEN binding.command_type IS NOT NULL THEN binding.command_type WHEN combat.proposal_id IS NOT NULL THEN 'combat_action' WHEN inventory.proposal_id IS NOT NULL THEN 'inventory_action' WHEN commerce.proposal_id IS NOT NULL THEN 'commerce_action' WHEN action.action_kind='power' THEN 'power_action' WHEN action.action_kind='combat-consumable' THEN 'combat_consumable_action' WHEN action.action_kind='combat-power' THEN 'combat_power_action' WHEN action.action_kind LIKE 'quest-%' THEN 'quest_lifecycle_action' WHEN action.action_kind='progression' THEN 'progression_action' ELSE 'rest_action' END command_type,
    COALESCE(binding.source_turn_id,proposal.turn_id) binding_source_turn_id,COALESCE(binding.timeline_id,turn.timeline_id) binding_timeline_id,
    COALESCE(binding.actor_id,turn.actor_id) binding_actor_id,combat.encounter_id,combat.legal_action_id,combat.legal_action_digest,combat.expected_combat_revision,
     combat.command_legal_action_id,policy.policy_version,policy.category policy_category,policy.requires_confirmation policy_requires_confirmation,
    COALESCE(inventory.candidate_id,commerce.candidate_id,action.candidate_id) inventory_candidate_id,COALESCE(inventory.candidate_digest,commerce.candidate_digest,action.candidate_digest) inventory_candidate_digest,
    policy.required_authorizer,policy.safe_summary_json,policy.proposed_command_digest,policy.observed_domain_revisions_json,policy.attested_at,
    decision.decision_id,decision.principal_id decision_principal_id,replan.reason replan_reason,
    decision.decision,decision.expected_turn_revision,decision.idempotency_key decision_key,decision.expires_at,decision.decided_at
    FROM tool_proposals proposal JOIN adventure_turns turn ON turn.id=proposal.turn_id LEFT JOIN tool_proposal_execution_bindings_v37 binding ON binding.campaign_id=proposal.campaign_id
      AND binding.turn_id=proposal.turn_id AND binding.proposal_id=proposal.proposal_id
      LEFT JOIN agent_combat_proposal_bindings_v39 combat ON combat.campaign_id=proposal.campaign_id AND combat.turn_id=proposal.turn_id AND combat.proposal_id=proposal.proposal_id
      LEFT JOIN adventure_inventory_proposal_bindings_v55 inventory ON inventory.campaign_id=proposal.campaign_id AND inventory.turn_id=proposal.turn_id AND inventory.proposal_id=proposal.proposal_id
      LEFT JOIN adventure_commerce_bindings_v57 commerce ON commerce.campaign_id=proposal.campaign_id AND commerce.turn_id=proposal.turn_id AND commerce.proposal_id=proposal.proposal_id
      LEFT JOIN adventure_exact_action_proposal_bindings_v56 action ON action.campaign_id=proposal.campaign_id AND action.turn_id=proposal.turn_id AND action.proposal_id=proposal.proposal_id
      JOIN confirmation_policy_attestations_v40 policy ON policy.campaign_id=proposal.campaign_id AND policy.turn_id=proposal.turn_id AND policy.proposal_id=proposal.proposal_id
      LEFT JOIN confirmation_decisions decision ON decision.campaign_id=proposal.campaign_id
      AND decision.turn_id=proposal.turn_id AND decision.proposal_id=proposal.proposal_id
      LEFT JOIN agent_replan_requirements_v40 replan ON replan.campaign_id=proposal.campaign_id AND replan.turn_id=proposal.turn_id
        AND replan.proposal_id=proposal.proposal_id WHERE proposal.turn_id=?
      AND (binding.proposal_id IS NOT NULL OR combat.proposal_id IS NOT NULL OR inventory.proposal_id IS NOT NULL OR commerce.proposal_id IS NOT NULL OR action.proposal_id IS NOT NULL) ORDER BY proposal.position`,
      )
      .all(turnId) as any[];
  const confirmation = (row: any) =>
    row.decision_id
      ? {
          state: "decided" as const,
          decision: {
            decisionId: row.decision_id,
            proposalId: row.proposal_id,
            principalId: row.decision_principal_id,
            decision: row.decision,
            expectedTurnRevision: row.expected_turn_revision,
            idempotencyKey: row.decision_key,
            expiresAt: row.expires_at,
            decidedAt: row.decided_at,
          },
        }
      : row.requires_confirmation
        ? { state: "pending" as const, expiresAt: row.confirmation_expires_at ?? "9999-12-31T23:59:59.999Z" }
        : { state: "not-required" as const };
  const policy = (row: any) => ({
    version: row.policy_version,
    category: row.policy_category,
    requiresConfirmation: Boolean(row.policy_requires_confirmation),
    requiredAuthorizer: row.required_authorizer,
    review: JSON.parse(row.safe_summary_json),
    proposedCommandDigest: row.proposed_command_digest,
    observedDomains: JSON.parse(row.observed_domain_revisions_json),
    attestedAt: row.attested_at,
  });
  const safePolicy = (row: any) => {
    const value = policy(row);
    return {
      version: value.version,
      category: value.category,
      requiresConfirmation: value.requiresConfirmation,
      requiredAuthorizer: value.requiredAuthorizer,
      review: value.review,
    };
  };
  const common = (row: any, effective?: { state: string; narrationStatus: string }) => ({
    turnId: row.id,
    campaignId: row.campaign_id,
    timelineId: row.timeline_id,
    sessionId: row.session_id,
    actorId: row.actor_id,
    mode: row.v36_mode,
    priorTurnId: row.prior_turn_id,
    state: effective?.state ?? row.v36_state,
    narrationStatus: effective?.narrationStatus ?? row.v36_narration_status,
    revision: row.v36_revision,
    campaignRevision: row.campaign_revision,
    createdAt: row.created_at,
    updatedAt: row.v36_updated_at,
  });

  return {
    getAdventureTurn(principalId, turnId) {
      const row = db
        .prepare(
          `SELECT turn.*,COALESCE(json_extract(created.request_json,'$.mode'),turn.mode) v36_mode,
        event.resulting_state v36_state,event.narration_status v36_narration_status,
        event.resulting_revision v36_revision,event.occurred_at v36_updated_at FROM adventure_turns turn JOIN adventure_coordination_events_v36 event
        ON event.aggregate_kind='turn' AND event.campaign_id=turn.campaign_id AND event.aggregate_id=turn.id
        AND event.resulting_revision=(SELECT max(latest.resulting_revision) FROM adventure_coordination_events_v36 latest
          WHERE latest.aggregate_kind='turn' AND latest.campaign_id=turn.campaign_id AND latest.aggregate_id=turn.id)
        LEFT JOIN adventure_coordination_commands_v36 created ON created.aggregate_kind='turn' AND created.campaign_id=turn.campaign_id
          AND created.aggregate_id=turn.id AND created.mutation_type='turn-create'
        WHERE turn.id=?`,
        )
        .get(turnId) as any;
      if (!row) return null;
      const member = membership(principalId, row.campaign_id);
      if (!member) throw new AdventureTurnUnavailableError("turn is unavailable");
      const receiptProjection = receipts(db, row.campaign_id, row.id);
      const links = receiptProjection.links;
      const proposals = proposalRows(turnId);
      const pending = proposals.some((proposal) => proposal.requires_confirmation && !proposal.decision_id);
      if (receiptProjection.recoverableCount > 0 && pending)
        throw new Error("recoverable mechanics coexist with pending confirmation");
      const effective =
        receiptProjection.generalizedCount > 0 && ["declared", "proposed", "confirmed"].includes(row.v36_state)
          ? { state: "mechanics-committed", narrationStatus: "pending" }
          : receiptProjection.recoverableCount > 0 &&
              ["proposed", "confirmed", "mechanics-committed"].includes(row.v36_state)
            ? {
                state: links.length === receiptProjection.approvedCount ? "mechanics-committed" : "confirmed",
                narrationStatus: links.length === receiptProjection.approvedCount ? "pending" : "none",
              }
            : undefined;
      if (!canSeePrivateTurn(principalId, row, member.role))
        return roleSafeAdventureTurnSchema.parse({
          ...common(row, effective),
          proposals: proposals.map((proposal) => ({
            proposalId: proposal.proposal_id,
            position: proposal.position,
            toolName: proposal.tool_name,
            proposedAt: proposal.proposed_at,
            policy: safePolicy(proposal),
            confirmation: confirmation(proposal),
          })),
          receiptLinks: links,
        });
      const providerCalls = (
        db
          .prepare(
            "SELECT * FROM provider_call_metadata WHERE campaign_id=? AND turn_id=? ORDER BY recorded_at,record_id",
          )
          .all(row.campaign_id, turnId) as any[]
      ).map((call) => ({
        recordId: call.record_id,
        callId: call.call_id,
        phase: call.phase,
        provider: call.provider,
        model: call.model,
        attempt: call.attempt,
        promptTokens: call.prompt_tokens,
        completionTokens: call.completion_tokens,
        outcomeCode: call.outcome_code,
        recordedAt: call.recorded_at,
      }));
      return privateAdventureTurnSchema.parse({
        ...common(row, effective),
        principalId: row.principal_id,
        declaration: row.declaration,
        ...sheetContext(row.campaign_id, row.id),
        toolCalls: proposals.map((proposal) => {
          const proposalLinks = links.filter((link) => link.proposalId === proposal.proposal_id);
          return {
            proposal: {
              proposalId: proposal.proposal_id,
              position: proposal.position,
              toolName: proposal.tool_name,
              argumentsJson: proposal.arguments_json,
              proposedAt: proposal.proposed_at,
              policy: policy(proposal),
              executionBinding: {
                idempotencyKey: proposal.execution_idempotency_key,
                commandType: proposal.command_type,
                campaignId: proposal.campaign_id,
                timelineId: proposal.binding_timeline_id,
                actorId: proposal.binding_actor_id,
                sourceTurnId: proposal.binding_source_turn_id,
                ...(proposal.command_type === "combat_action"
                  ? {
                      encounterId: proposal.encounter_id,
                      legalActionId: proposal.command_legal_action_id,
                      legalActionDigest: proposal.legal_action_digest,
                      expectedCombatRevision: proposal.expected_combat_revision,
                    }
                  : [
                        "inventory_action",
                        "commerce_action",
                        "power_action",
                        "rest_action",
                        "combat_consumable_action",
                        "combat_power_action",
                        "quest_lifecycle_action",
                        "progression_action",
                      ].includes(proposal.command_type)
                    ? {
                        candidateId: proposal.inventory_candidate_id,
                        candidateDigest: proposal.inventory_candidate_digest,
                      }
                    : {}),
              },
              confirmation: confirmation(proposal),
            },
            status:
              proposalLinks.length > 0
                ? "committed"
                : proposal.replan_reason
                  ? "cancelled"
                  : (proposal.decision ??
                    (row.v36_state === "cancelled"
                      ? "cancelled"
                      : proposal.requires_confirmation
                        ? "waiting-confirmation"
                        : "approved")),
            receiptLinks: proposalLinks,
          };
        }),
        providerCalls,
        receiptLinks: links,
      });
    },
    getAdventureTurnByInitialIdempotencyKey(principalId, campaignId, sessionId, actorId, idempotencyKey) {
      const row = db
        .prepare(
          `SELECT turn.id FROM adventure_turns turn JOIN campaigns campaign ON campaign.id=turn.campaign_id
        JOIN campaign_memberships membership ON membership.campaign_id=turn.campaign_id AND membership.principal_id=?
        JOIN campaign_sessions attached ON attached.campaign_id=turn.campaign_id AND attached.session_id=turn.session_id
        JOIN sessions session ON session.id=attached.session_id JOIN campaign_characters cc ON cc.campaign_id=turn.campaign_id
        JOIN campaign_actors actor ON actor.campaign_id=cc.campaign_id AND actor.campaign_character_id=cc.id AND actor.id=turn.actor_id
        JOIN session_characters participant ON participant.session_id=turn.session_id AND participant.character_id=cc.character_id
        LEFT JOIN campaign_actor_private_state control ON control.campaign_id=turn.campaign_id AND control.actor_id=turn.actor_id
        WHERE turn.principal_id=? AND turn.campaign_id=? AND turn.session_id=? AND turn.actor_id=? AND turn.idempotency_key=?
          AND turn.mode='original' AND campaign.active_timeline_id=turn.timeline_id
          AND campaign.lifecycle_status IN ('draft','published') AND session.state='active' AND session.stopped_at IS NULL
          AND membership.role<>'observer' AND (membership.role IN ('owner','gm') OR control.controller_principal_id=?)`,
        )
        .get(principalId, principalId, campaignId, sessionId, actorId, idempotencyKey, principalId) as
        { id: string } | undefined;
      return row ? this.getAdventureTurn(principalId, row.id) : null;
    },
    getGenerationDraft(principalId, draftId) {
      const row = db
        .prepare(
          `SELECT draft.*,event.resulting_state v36_state,event.resulting_revision v36_revision
        ,event.occurred_at v36_updated_at FROM generation_drafts draft JOIN adventure_coordination_events_v36 event ON event.aggregate_kind='draft'
          AND event.campaign_id=draft.campaign_id AND event.aggregate_id=draft.id AND event.resulting_revision=(SELECT max(latest.resulting_revision)
            FROM adventure_coordination_events_v36 latest WHERE latest.aggregate_kind='draft' AND latest.campaign_id=draft.campaign_id AND latest.aggregate_id=draft.id)
        WHERE draft.id=?`,
        )
        .get(draftId) as any;
      if (!row) return null;
      const member = membership(principalId, row.campaign_id);
      if (!member) throw new AdventureTurnUnavailableError("draft is unavailable");
      const decision = db
        .prepare("SELECT * FROM review_decisions WHERE campaign_id=? AND draft_id=?")
        .get(row.campaign_id, draftId) as any;
      const links = (
        db
          .prepare("SELECT * FROM final_receipt_links WHERE campaign_id=? AND draft_id=? ORDER BY linked_at,link_id")
          .all(row.campaign_id, draftId) as any[]
      ).map((link) => ({
        linkId: link.link_id,
        campaignId: row.campaign_id,
        commandId: link.command_id,
        proposalId: null,
        sourceTurnId: null,
        linkedAt: link.linked_at,
      }));
      const applyReceipt = db
        .prepare("SELECT * FROM generation_draft_apply_receipts_v36 WHERE campaign_id=? AND draft_id=?")
        .get(row.campaign_id, draftId) as any;
      const reviewState = decision?.decision ?? "pending";
      const applyState = row.v36_state === "applied" ? "applied" : row.v36_state === "approved" ? "ready" : "not-ready";
      const base = {
        draftId: row.id,
        campaignId: row.campaign_id,
        timelineId: row.timeline_id,
        sessionId: row.session_id,
        kind: row.kind,
        state: row.v36_state,
        reviewState,
        applyState,
        revision: row.v36_revision,
        campaignRevision: row.campaign_revision,
        createdAt: row.created_at,
        updatedAt: row.v36_updated_at,
      };
      const validation = JSON.parse(row.validation_json) as {
        valid?: boolean;
        issues?: Array<{ severity?: string }>;
        validatedAt?: string | null;
      };
      if (member.role !== "owner" && member.role !== "gm")
        return roleSafeGenerationDraftSchema.parse({
          ...base,
          validationSummary: {
            valid: validation.valid === true,
            errorCount: validation.issues?.filter((issue) => issue.severity === "error").length ?? 0,
            warningCount: validation.issues?.filter((issue) => issue.severity === "warning").length ?? 0,
          },
          receiptLinks: links,
          applyReceiptId: applyReceipt?.receipt_id ?? null,
        });
      return privateGenerationDraftSchema.parse({
        ...base,
        principalId: row.principal_id,
        stagedContent: JSON.parse(row.staged_content_json),
        validation,
        reviewDecision: decision
          ? {
              decisionId: decision.decision_id,
              principalId: decision.principal_id,
              decision: decision.decision,
              notes: decision.notes,
              expectedDraftRevision: decision.expected_draft_revision,
              idempotencyKey: decision.idempotency_key,
              decidedAt: decision.decided_at,
            }
          : null,
        receiptLinks: links,
        applyReceipt: applyReceipt
          ? {
              receiptId: applyReceipt.receipt_id,
              draftId,
              reviewDecisionId: applyReceipt.review_decision_id,
              principalId: applyReceipt.principal_id,
              result: JSON.parse(applyReceipt.result_json),
              appliedAt: applyReceipt.applied_at,
            }
          : null,
      });
    },
    getAdventureTurnNarration(principalId, turnId) {
      const projection = this.getAdventureTurn(principalId, turnId);
      if (!projection) return null;
      const row = db
        .prepare(
          `SELECT command.request_json FROM adventure_coordination_commands_v36 command
        WHERE command.aggregate_kind='turn' AND command.aggregate_id=? AND command.mutation_type='narration-update'
          AND json_type(command.request_json,'$.fallbackNarration')='text'
        ORDER BY command.resulting_revision DESC LIMIT 1`,
        )
        .get(turnId) as { request_json: string } | undefined;
      if (!row) return null;
      const text = (JSON.parse(row.request_json) as { fallbackNarration?: unknown }).fallbackNarration;
      return typeof text === "string" ? text : null;
    },
    getAdventureTurnTranscript(principalId, campaignId, sessionId, limit = MAX_ADVENTURE_TRANSCRIPT_TURNS, actorId) {
      const member = membership(principalId, campaignId);
      if (!member) throw new AdventureTurnUnavailableError("adventure transcript is unavailable");
      if (
        !db.prepare("SELECT 1 FROM campaign_sessions WHERE campaign_id=? AND session_id=?").get(campaignId, sessionId)
      ) {
        throw new AdventureTurnUnavailableError("adventure transcript is unavailable");
      }
      if (
        actorId !== undefined &&
        (!resourceIdSchema.safeParse(actorId).success ||
          !db
            .prepare(
              `SELECT 1 FROM campaign_actors actor
        LEFT JOIN campaign_actor_private_state control ON control.campaign_id=actor.campaign_id AND control.actor_id=actor.id
        WHERE actor.campaign_id=? AND actor.id=? AND (? IN ('owner','gm') OR (?='player' AND control.controller_principal_id=?))`,
            )
            .get(campaignId, actorId, member.role, member.role, principalId))
      ) {
        throw new AdventureTurnUnavailableError("adventure transcript actor is unavailable");
      }
      const lineage = timelineLineage(db, campaignId);
      const boundedLimit =
        limit === WHOLE_STORY
          ? MAX_REPLAY_TURNS + 1
          : Math.max(1, Math.min(MAX_ADVENTURE_TRANSCRIPT_TURNS, Math.trunc(limit)));
      const rows = db
        .prepare(
          `WITH RECURSIVE
        roots AS (
          SELECT turn.id,turn.campaign_id,turn.actor_id,turn.principal_id,turn.declaration,turn.created_at,turn.rowid root_order
          FROM adventure_turns turn
           WHERE turn.campaign_id=? AND turn.session_id=? AND turn.mode='original'
             AND (? IS NULL OR turn.actor_id=?)
             AND ${visibleTurnSql("turn", "?")}
             AND (? IN ('owner','gm') OR turn.principal_id=? OR EXISTS(SELECT 1 FROM campaign_actor_private_state control
               WHERE control.campaign_id=turn.campaign_id AND control.actor_id=turn.actor_id AND control.controller_principal_id=?))
        ), ancestry(root_id,id,depth) AS (
          SELECT id,id,0 FROM roots
          UNION ALL
          SELECT ancestry.root_id,child.id,ancestry.depth+1 FROM ancestry JOIN adventure_turns child ON child.prior_turn_id=ancestry.id
             AND child.campaign_id=? AND child.session_id=? AND child.mode<>'original'
             AND ${visibleTurnSql("child", "?")} AND ancestry.depth<32
        ), completed AS (
          SELECT ancestry.root_id,turn.id,turn.updated_at,
            json_extract(command.request_json,'$.fallbackNarration') narration,
            row_number() OVER (PARTITION BY ancestry.root_id ORDER BY ancestry.depth DESC,turn.updated_at DESC,turn.rowid DESC) rank
          FROM ancestry JOIN adventure_turns turn ON turn.id=ancestry.id
          JOIN adventure_coordination_events_v36 event ON event.aggregate_kind='turn' AND event.campaign_id=turn.campaign_id
            AND event.aggregate_id=turn.id AND event.resulting_revision=(SELECT max(latest.resulting_revision)
              FROM adventure_coordination_events_v36 latest WHERE latest.aggregate_kind='turn'
                AND latest.campaign_id=turn.campaign_id AND latest.aggregate_id=turn.id)
          JOIN adventure_coordination_commands_v36 command ON command.aggregate_kind='turn' AND command.campaign_id=turn.campaign_id
            AND command.aggregate_id=turn.id AND command.mutation_type='narration-update'
            AND command.resulting_revision=(SELECT max(narrated.resulting_revision) FROM adventure_coordination_commands_v36 narrated
              WHERE narrated.aggregate_kind='turn' AND narrated.campaign_id=turn.campaign_id
                AND narrated.aggregate_id=turn.id AND narrated.mutation_type='narration-update'
                AND json_type(narrated.request_json,'$.fallbackNarration')='text')
          WHERE event.resulting_state='completed' AND json_type(command.request_json,'$.fallbackNarration')='text'
        )
        SELECT roots.id turn_id,roots.campaign_id,roots.actor_id,roots.principal_id,roots.declaration,
          completed.narration,completed.updated_at completed_at
        FROM roots JOIN completed ON completed.root_id=roots.id AND completed.rank=1
         ORDER BY roots.created_at DESC,roots.root_order DESC LIMIT ?`,
        )
        .all(
          campaignId,
          sessionId,
          actorId ?? null,
          actorId ?? null,
          lineage,
          member.role,
          principalId,
          principalId,
          campaignId,
          sessionId,
          lineage,
          boundedLimit,
        ) as Array<{
        turn_id: string;
        campaign_id: string;
        actor_id: string;
        principal_id: string;
        declaration: string;
        narration: string;
        completed_at: string;
      }>;
      return rows.reverse().map((row) =>
        adventureTurnTranscriptEntrySchema.parse({
          turnId: row.turn_id,
          actorId: row.actor_id,
          declaration: row.declaration,
          narration: row.narration,
          completedAt: row.completed_at,
          ...sheetContext(row.campaign_id, row.turn_id),
        }),
      );
    },
    getGenerationDraftByIdempotencyKey(principalId, campaignId, idempotencyKey) {
      const row = db
        .prepare("SELECT id FROM generation_drafts WHERE campaign_id=? AND idempotency_key=?")
        .get(campaignId, idempotencyKey) as { id: string } | undefined;
      return row ? this.getGenerationDraft(principalId, row.id) : null;
    },
  };
}
