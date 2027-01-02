import { createHash } from "node:crypto";
import { daylightOfCommands } from "../../../repo/worldState/nightWorld.js";
import { pickedLines } from "../../../autonomy/picks.js";
import { getRepositoryDatabase } from "../../../repo/repoContext.js";
import { campaignPublicContext } from "../../../context.js";
import {
  adventureTurnConfirmRequestSchema,
  adventureTurnConfirmResponseSchema,
  adventureTurnGetResponseSchema,
  adventureTurnInitialReconcileRequestSchema,
  adventureTurnInitialReconcileResponseSchema,
  adventureTurnResumeTokenSchema,
  adventureTurnStreamEventSchema,
  adventureTurnStreamRequestSchema,
  adventureTurnTranscriptRequestSchema,
  adventureTurnTranscriptResponseSchema,
  resourceIdSchema,
  combatActionResolutionSchema,
  type AdventureTurnStreamEvent,
  type PrivateAdventureTurn,
  type AdventureTurnHttpProposal,
  type AdventureCombatConsumablePublicReceipt,
  type AdventureCombatPowerPublicReceipt,
  type AdventureAffordance,
  type ChangeKind,
  type TurnRoll,
} from "@velvet/contracts";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { readRpgFeatureFlags } from "../../../features.js";
import { sendApiProblem } from "../../../http/problem.js";
import { getRequestPrincipal } from "../../../http/requestPrincipal.js";
import {
  AdventureTurnAuthorizationError,
  AdventureTurnConflictError,
  AdventureTurnExpiredError,
  AdventureTurnStaleError,
  AdventureTurnUnavailableError,
  getHarnessSettings,
  getProviderSettings,
  type AdventureTurnRepository,
} from "../../../repo/index.js";
import { openSse, type SseWriter } from "../../roleplay/generationService.js";
import {
  adventureProviderPromptEstimate,
  effectiveAdventureTurnMaxTokens,
  orchestrateAdventureTurn,
  declarationIntent,
  type AdventureAgentDependencies,
  type AdventureHold,
} from "../../../agent/adventureOrchestrator.js";
import {
  advanceCombat,
  combatFacts,
  deadActorHold,
  proseOmitsCombatFacts,
  tickWorld,
  type CombatFact,
} from "../../../autonomy/autopilot.js";
import { directorAtRest, scheduleAutopilotBackground } from "../../../autonomy/autopilotBackground.js";
import { gmPrincipalOf } from "../../../repo/autopilotReadRepo.js";
import type { Repository } from "../../../repo/index.js";
import { completeWithProvider, completeWithProviderStreaming, ProviderHttpError } from "../../../provider/index.js";
import { createNarrationPreviewer } from "../../../agent/narrationPreview.js";
import { getPromptPreset } from "../../../presets.js";
import { adventureNarrationMessages, conversationNarrationMessages } from "../../../agent/adventurePrompt.js";
import { storedAttemptRuling } from "../../../autonomy/attemptResolver.js";
import { narrationDetailRequest, recordNarrationDetails } from "../../../autonomy/reconcileNarration.js";
import { fateChangesDuringTurn } from "../../../repo/worldState/fates.js";
import type { AttemptNarrationReceipt } from "../../../repo/index.js";
import { buildActorStateContext, type ActorStateContext } from "../../../agent/actorStateContext.js";
import { isRoutineObservationDeclaration } from "../../../agent/declarationAttempt.js";
import { adventureTurnBudgets, type TurnBudgetPolicy } from "../../../agent/turnBudget.js";
import { createNarrationTurnBudgetPolicy, narrationTurnBudgetKey } from "../../../agent/narrationBudget.js";
import { DIRECT_TOOL_BODY_OVERRIDES } from "../../../agent/directToolReasoning.js";
import type {
  CompletionFunctionTool,
  CompletionJsonValue,
  CompletionMessage,
  ProviderCompletionInput,
  ProviderCompletionResult,
} from "../../../provider/index.js";
import { describedChanges, turnRoll } from "./turnChanges.js";

const JSON_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*(?:[!#$%&'*+.^_`|~0-9A-Za-z-]+|"[^"]+"))?\s*$/i;
type Repo = Pick<
  AdventureTurnRepository,
  | "createAdventureTurn"
  | "getAdventureTurn"
  | "getAdventureTurnNarration"
  | "getAdventureTurnTranscript"
  | "waitForToolConfirmation"
  | "getAdventureTurnByInitialIdempotencyKey"
  | "decideToolProposals"
  | "expireToolProposals"
  | "reconcileAdventureTurnMechanics"
  | "updateAdventureTurnNarration"
  | "recordProviderCallStart"
  | "recordProviderCallOutcome"
  | "claimNarrationProviderDispatch"
  | "settleNarrationProviderDispatch"
  | "getNarrationProviderDispatch"
  | "getAdventureTurnNarrationSource"
> & {
  getCampaign(actorPrincipalId: string, campaignId: string): { activeTimelineId: string } | null;
};

/** Narrow durable repository lane required by adventure-turn HTTP routes. */
export interface AdventureTurnsHttpOptions {
  adventureTurnRepositoryAccessor: () => Repo & Repository;
  agentDependencies?: AdventureAgentDependencies;
  /**
   * Optional post-narration seam for best-effort side lanes (scene images).
   * Called only after an original turn durably settles narration in this
   * request, synchronously, and never awaited: the hook must not throw and must
   * not alter or delay the turn response.
   */
  onNarrationSettled?: (settled: {
    campaignId: string;
    sessionId: string;
    actorId: string;
    turnId: string;
    declaration: string;
    narration: string;
  }) => void;
}

const enabled = () => {
  const flags = readRpgFeatureFlags();
  return flags.campaign && flags.mechanics;
};
const hasQuery = (request: FastifyRequest) =>
  (request.raw.url ?? request.url).includes("?") || Object.keys(request.query as Record<string, unknown>).length > 0;
const key = (prefix: string, ...parts: string[]) =>
  `${prefix}:${createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 48)}`;
const yieldToEventLoop = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

type NarrationReceipt =
  | { kind: "mechanic"; event: { type: string; data: unknown } }
  | {
      kind: "combat";
      action:
        | "attack"
        | "flee"
        | "end-turn"
        | "dash"
        | "grapple"
        | "escape-grapple"
        | "shove"
        | "stand-up"
        | "disengage"
        | "help"
        | "hide"
        | "ready"
        | "stabilize"
        | "death-save";
      outcome:
        | {
            kind: "damage";
            damageType: string;
            requested: number;
            applied: number;
            hit: boolean;
            critical: boolean;
            hitPointsBefore: number;
            hitPointsAfter: number;
            statusAfter: "active" | "unconscious" | "stable" | "defeated" | "dead";
          }
        | { kind: "status"; statusAfter: "fled" }
        | {
            kind: "survival";
            successes: number;
            failures: number;
            statusAfter: "unconscious" | "stable" | "dead" | "active";
          }
        | {
            kind: "contest";
            contest: "grapple" | "escape-grapple" | "shove";
            attackerRoll: number;
            defenderRoll: number;
            success: boolean;
            condition: "grappled" | "prone" | null;
          }
        | { kind: "stand-up"; movementCostFeet: number }
        | { kind: "none" };
      roundBefore: number;
      roundAfter: number;
    }
  | { kind: "travel"; destination: string }
  | ({ kind: "attempt" } & Omit<AttemptNarrationReceipt, "occurredAt">)
  | {
      kind: "journey";
      destination: string;
      currentLocation: string;
      status: "completed" | "interrupted";
      interruption: string | null;
      legs: number;
      elapsedMinutes: number;
      arrivedWith?: string;
    }
  | {
      kind: "inventory";
      itemLabel: string;
      action: "equip" | "unequip" | "drop" | "gift" | "consume";
      quantity: number;
      slot: string | null;
      recipient: string | null;
      healing?: { rolled: number; applied: number; healthBefore: number; healthAfter: number };
    }
  | {
      kind: "commerce";
      action: "buy" | "sell" | "give";
      vendorLabel: string;
      shopLabel: string;
      itemLabel: string;
      quantity: number;
      currencyLabel: string;
      priceMinorUnits: number;
      balanceBefore: number;
      balanceAfter: number;
    }
  | {
      kind: "quest";
      questTitle: string;
      objectiveDescription: string;
      progressBefore: number;
      progressAfter: number;
      targetProgress: number;
      objectiveCompleted: boolean;
      questCompleted: boolean;
    }
  | {
      kind: "quest-lifecycle";
      action: "accept" | "abandon" | "claim-reward";
      questTitle: string;
      statusBefore: string;
      statusAfter: string;
      reward: { label: string; kind: string; amount: number | null; recipient: string } | null;
    }
  | {
      kind: "progression";
      className: string;
      levelBefore: number;
      levelAfter: number;
      features: string[];
      resources: Array<{ label: string; before: number; after: number }>;
    }
  | {
      kind: "check";
      checkKind: "ability" | "skill";
      ability: string;
      skill: string | null;
      mode: "normal" | "advantage" | "disadvantage";
      difficulty: string;
      rolls: Array<{ value: number; kept: boolean }>;
      abilityModifier: number;
      proficiencyBonus: number;
      modifier: number;
      total: number;
      dc: number;
      outcome: "success" | "failure";
    }
  | {
      kind: "power";
      powerName: string;
      targets: string[];
      costs: Array<{ label: string; before: number; after: number }>;
      stateDeltas: Array<{ actor: string; change: string; before: number | null; after: number | null }>;
      concentration: boolean;
    }
  | ({ kind: "combat-consumable" } & AdventureCombatConsumablePublicReceipt)
  | ({ kind: "combat-power" } & AdventureCombatPowerPublicReceipt)
  | {
      kind: "rest";
      restKind: "short" | "long";
      restName: "Short rest" | "Long rest";
      recovery: Array<{ label: string; before: number; after: number }>;
    };
type NarrationResult = {
  turn: PrivateAdventureTurn;
  text: string;
  source: "provider-assisted" | "deterministic-fallback";
  /** The accepted response's own newDetails, when this request's provider text is the one that settled. */
  details?: unknown;
};
export type NarrationHoldReason = AdventureHold["reason"];
export type NarrationOutcome =
  | "provider-accepted"
  | "repair-accepted"
  | "gate-rejected"
  | "repair-skipped"
  | "parse-failed"
  | "provider-error"
  | "hold-skipped-provider"
  | "budget"
  | "disconnected";
export type NarrationDebugFields = {
  holdReason: NarrationHoldReason | null;
  gateRule: string | null;
  narrationOutcome: NarrationOutcome;
  repairAttempted: boolean;
};
const narrationDebugByTurn = new Map<string, NarrationDebugFields>();
/** Why a turn's narration was kept or replaced; for diagnostics such as the live playtest report. */
export const narrationDebugFor = (turnId: string): NarrationDebugFields | null =>
  narrationDebugByTurn.get(turnId) ?? null;
const MAX_NARRATION_DEBUG_ENTRIES = 2_000;
function recordNarrationDebug(turnId: string, fields: NarrationDebugFields): NarrationDebugFields {
  if (!narrationDebugByTurn.has(turnId) && narrationDebugByTurn.size >= MAX_NARRATION_DEBUG_ENTRIES) {
    const oldest = narrationDebugByTurn.keys().next().value;
    if (oldest !== undefined) narrationDebugByTurn.delete(oldest);
  }
  narrationDebugByTurn.set(turnId, fields);
  return fields;
}
const NARRATION_TOOL_NAME = "submit_adventure_narration";
/** Prompt provenance recorded for receipt-free conversation and eligible hold derivatives. */
export const CONVERSATION_NARRATION_PROMPT_VERSION = "adventure-conversation-narration-v2";
/** Short-prose bound for conversation narration; the receipt-bound prompt keeps its own limits. */
export const CONVERSATION_NARRATION_MAX_CHARACTERS = 2_000;
export const CONVERSATION_NARRATION_MAX_WORDS = 120;
/** Structural slice of the narrated derivative the conversation guard reads. */
export interface ConversationNarrationTurnProjection {
  mode: string;
  priorTurnId: string | null;
  receiptLinks: readonly unknown[];
}
/** Structural slice of the prior turn the conversation guard reads. */
export interface ConversationNarrationPriorProjection {
  mode: string;
  state: string;
  receiptLinks: readonly unknown[];
  toolCalls: ReadonlyArray<{ status: string; proposal: { confirmation: { state: string } } }>;
}
/**
 * A narration derivative may write receipt-free conversation prose only when its immediate prior
 * is a settled original hold: `mode: "original"`, `state: "completed"`, zero receipts, and no
 * pending or committed mechanics. A derivative of a derivative, a cancelled or failed ancestor,
 * and any mechanics turn all stay on the existing receipt-bound path.
 */
export function conversationNarrationEligible(
  turn: ConversationNarrationTurnProjection,
  prior: ConversationNarrationPriorProjection | null,
): boolean {
  if (!prior || turn.mode === "original" || !turn.priorTurnId || turn.receiptLinks.length > 0) return false;
  if (prior.mode !== "original" || prior.state !== "completed" || prior.receiptLinks.length > 0) return false;
  if (prior.toolCalls.some((call) => call.proposal.confirmation.state === "pending")) return false;
  return !prior.toolCalls.some((call) => call.status === "approved" || call.status === "committed");
}
/**
 * Conversation output is bounded, non-empty, and subject to the same zero-receipt mechanical gate
 * as every grounded hold: unsupported movement, transactions, damage, quest, and progression
 * claims are rejected. Naming the current location is deliberately not required, because pure
 * dialogue should not be forced to restate the scene just to be accepted.
 */
export function conversationNarrationMatches(
  text: string,
  currentLocation: string | null = null,
  combatResults: readonly string[] = [],
): boolean {
  void currentLocation;
  if (!text || text.length > CONVERSATION_NARRATION_MAX_CHARACTERS) return false;
  if (text.split(/\s+/).filter(Boolean).length > CONVERSATION_NARRATION_MAX_WORDS) return false;
  return providerNarrationMatchesReceipts(text, [], null, null, combatResults);
}
const NARRATION_TOOL_PARAMETERS: CompletionFunctionTool["parameters"] = {
  type: "object",
  properties: { narration: { type: "string", minLength: 1, maxLength: 8_000 } },
  required: ["narration"],
  additionalProperties: false,
};
function narrationReceipts(
  repo: Repo & Repository,
  principalId: string,
  turn: Pick<PrivateAdventureTurn, "turnId" | "campaignId" | "receiptLinks">,
): NarrationReceipt[] | null {
  const values: NarrationReceipt[] = [];
  for (const link of turn.receiptLinks) {
    const mechanic = repo.getCommandReceipt(principalId, turn.campaignId, link.commandId);
    if (mechanic) {
      const [event] = mechanic.events;
      if (!event || mechanic.campaignId !== turn.campaignId || mechanic.commandId !== link.commandId) return null;
      const data =
        event.type === "actor_attribute_set"
          ? { valueBefore: event.data.valueBefore, valueAfter: event.data.valueAfter }
          : event.type === "actor_resource_initialized"
            ? { current: event.data.current, max: event.data.max }
            : event.type === "actor_dice_rolled" &&
                typeof event.data.total === "number" &&
                typeof event.data.modifier === "number"
              ? { total: event.data.total, modifier: event.data.modifier }
              : null;
      if (!data) return null;
      values.push({ kind: "mechanic", event: { type: event.type, data } });
      continue;
    }
    const attempt = repo.getAttemptNarrationReceipt?.(principalId, turn.campaignId, link.commandId);
    if (attempt) {
      const { occurredAt: _occurredAt, ...facts } = attempt;
      values.push({ kind: "attempt", ...facts });
      continue;
    }
    const travel = repo.getExactCandidateTravelNarrationReceipt(principalId, turn.turnId, link.commandId);
    if (travel) {
      values.push({ kind: "travel", destination: travel.destination });
      continue;
    }
    const journey = repo.getActorJourneyNarrationReceipt(principalId, turn.turnId, link.commandId);
    if (journey) {
      values.push({
        kind: "journey",
        destination: journey.destination,
        currentLocation: journey.currentLocation,
        status: journey.status,
        interruption: journey.interruption ? journey.interruption.event.summary : null,
        legs: journey.path.length,
        elapsedMinutes: journey.elapsedMinutes,
        ...(journey.arrivedWith ? { arrivedWith: journey.arrivedWith } : {}),
      });
      continue;
    }
    const inventory = repo.getAdventureInventoryNarrationReceipt(principalId, turn.turnId, link.commandId);
    if (inventory) {
      values.push({
        kind: "inventory",
        itemLabel: inventory.itemLabel,
        action: inventory.action,
        quantity: inventory.quantity,
        slot: inventory.slot,
        recipient: inventory.recipient,
        ...(inventory.healing ? { healing: inventory.healing } : {}),
      });
      continue;
    }
    const commerce = repo.getAdventureCommerceNarrationReceipt(principalId, turn.turnId, link.commandId);
    if (commerce) {
      values.push({
        kind: "commerce",
        action: commerce.action,
        vendorLabel: commerce.vendorLabel,
        shopLabel: commerce.shopLabel,
        itemLabel: commerce.itemLabel,
        quantity: commerce.quantity,
        currencyLabel: commerce.currencyLabel,
        priceMinorUnits: commerce.priceMinorUnits,
        balanceBefore: commerce.balanceBefore,
        balanceAfter: commerce.balanceAfter,
      });
      continue;
    }
    const questProgression = repo.getAdventureQuestProgressionNarrationReceipt(
      principalId,
      turn.turnId,
      link.commandId,
    );
    if (questProgression) {
      values.push(questProgression);
      continue;
    }
    const quest = repo.getAdventureQuestNarrationReceipt(principalId, turn.turnId, link.commandId);
    if (quest) {
      values.push({ kind: "quest", ...quest });
      continue;
    }
    const check = repo.getAdventureCheckNarrationReceipt(principalId, turn.turnId, link.commandId);
    if (check) {
      values.push({ kind: "check", ...check });
      continue;
    }
    const action = repo.getAdventurePowerRestNarrationReceipt(principalId, turn.turnId, link.commandId);
    if (action) {
      values.push(action);
      continue;
    }
    const combat = repo.getAgentCombatReceipt(principalId, turn.campaignId, link.commandId);
    const resolution = combatActionResolutionSchema.safeParse(combat?.resolution);
    if (!combat || !resolution.success) return null;
    const outcome = resolution.data.outcomes[0];
    values.push({
      kind: "combat",
      action: resolution.data.kind,
      outcome:
        outcome?.kind === "damage"
          ? {
              kind: "damage",
              damageType: outcome.damageType,
              requested: outcome.requested,
              applied: outcome.applied,
              hit: outcome.hit !== false,
              critical: outcome.critical === true,
              hitPointsBefore: outcome.hitPointsBefore,
              hitPointsAfter: outcome.hitPointsAfter,
              statusAfter: outcome.statusAfter,
            }
          : outcome?.kind === "status"
            ? { kind: "status", statusAfter: outcome.statusAfter }
            : outcome?.kind === "survival"
              ? {
                  kind: "survival",
                  successes: outcome.successes,
                  failures: outcome.failures,
                  statusAfter: outcome.statusAfter,
                }
              : outcome?.kind === "contest"
                ? {
                    kind: "contest",
                    contest: outcome.contest,
                    attackerRoll: outcome.attackerRoll,
                    defenderRoll: outcome.defenderRoll,
                    success: outcome.success,
                    condition: outcome.condition ?? null,
                  }
                : outcome?.kind === "stand-up"
                  ? { kind: "stand-up", movementCostFeet: outcome.movementCostFeet }
                  : { kind: "none" },
      roundBefore: resolution.data.roundBefore,
      roundAfter: resolution.data.roundAfter,
    });
  }
  return values;
}
/** What one turn changed, for the story page. The story is still the story when this cannot be told. */
export function changesOfTurn(
  repo: Repo & Repository,
  principalId: string,
  turnId: string,
): { changes?: string[]; changeKinds?: ChangeKind[]; roll?: TurnRoll } {
  try {
    const turn = repo.getAdventureTurn(principalId, turnId);
    if (!turn || !("receiptLinks" in turn)) return {};
    const db = getRepositoryDatabase();
    const receipts = narrationReceipts(repo, principalId, turn) ?? [];
    const fates = fateChangesDuringTurn(db, turnId);
    const { changes, changeKinds } = describedChanges([
      ...receipts,
      { kind: "attempt", effects: fates.map(({ summary }) => summary), lineKinds: fates.map(({ kind }) => kind) },
    ]);
    // Travel and rests say nothing of the sky, so the line comes from the time they recorded.
    const moved = turn.receiptLinks.flatMap(({ commandId }) => [
      commandId,
      ...(repo.getActorJourneyNarrationReceipt(principalId, turn.turnId, commandId)?.path.map((leg) => leg.commandId) ??
        []),
    ]);
    const daylight = daylightOfCommands(db, turn.campaignId, moved);
    if (daylight) {
      changes.push(daylight);
      changeKinds.push("time");
    }
    const roll = turnRoll(receipts);
    return { ...(changes.length ? { changes, changeKinds } : {}), ...(roll ? { roll } : {}) };
  } catch {
    return {};
  }
}
const NARRATION_HOLD_TEXT =
  "You stay where you are; nothing has changed yet. Whatever you meant to do is still ahead of you.";
const NARRATION_CONVERSATION_FALLBACK =
  "You trade words with those nearby, but nothing is settled yet. You are still where you were, and the moment waits on you.";
const NARRATION_ILLEGAL_FALLBACK =
  "You cannot do that from where you are; nothing has changed yet. You are still where you were, and the road ahead is not taken.";
const NARRATION_REST_FALLBACK =
  "You settle in to rest, but the rest has not begun yet. Nothing is restored, and you are still where you were.";
const NARRATION_COMBAT_FALLBACK =
  "You ready yourself for a fight, but no blow has landed yet. The moment is still yours to decide.";
const NARRATION_TRAVEL_CURRENT_FALLBACK =
  "You are already here; no journey has begun yet. You are still where you stand.";
const NARRATION_TRAVEL_ELSEWHERE_FALLBACK =
  "You set your sights on the road, but you have not left yet. You are still where you were.";
// Deterministic per-turn context classification for receipt-free fallbacks. Distinct contexts get
// distinct, stable prose instead of one byte-identical hold line, so replaying a turn still reads
// the same while a dialogue, rest, combat, or illegal declaration no longer collapses together.
const NARRATION_REST_SIGNAL =
  /\b(?:rest|rests|rested|resting|sleep|sleeps|slept|camp|camps|camped|recover|recovers|recovered|recovery|meditate|meditates|meditated|trance|breather|breath)\b/;
const NARRATION_COMBAT_SIGNAL =
  /\b(?:attack|attacks|attacked|strike|strikes|struck|swing|swings|swung|stab|stabs|stabbed|shoot|shoots|shot|slash|slashes|slashed|cast|casts|spell|spells|fight|fights|fought|kill|kills|killed|flee|flees|fled|retreat|retreats|retreated|grapple|grapples|grappled|shove|shoves|shoved|dash|dashes|dashed|disengage|disengages|disengaged|stabilize|stabilizes|stabilized|parry|parries|block|blocks|blocked|dodge|dodges|dodged|charge|charges|charged)\b/;
const NARRATION_CONVERSATION_SIGNAL =
  /\b(?:ask|asks|asked|answer|answers|answered|say|says|said|tell|tells|told|talk|talks|talked|speak|speaks|spoke|greet|greets|greeted|call|calls|called|shout|shouts|shouted|whisper|whispers|whispered|mutter|mutters|muttered|reply|replies|replied|question|questions|questioned|listen|listens|listened|address|addresses|addressed|hail|hails|hailed|introduce|introduces|introduced|chat|chats|chatted|converse|converses|conversed|nod|nods|nodded|persuade|persuades|persuaded|intimidate|intimidates|intimidated|deceive|deceives|deceived)\b/;
const NARRATION_META_SIGNAL =
  /\b(?:help|command|commands|rule|rules|system|sheet|inventory|stat|stats|status|respec|meta|ooc|gm|stash|developer|console|teleport|summon|cheat|hack)\b/;
const NARRATION_TRAVEL_SIGNAL =
  /\b(?:travel|travels|traveled|journey|journeys|journeyed|walk|walks|walked|ride|rides|rode|march|marches|marched|return|returns|returned|leave|leaves|left|depart|departs|departed|move|moves|moved|enter|enters|entered|arrive|arrives|arrived|reach|reaches|reached|head|heads|headed|go|goes|went|path|road|route)\b/;
const NARRATION_VITALS_SIGNAL = /\b(?:hit points?|hp|health)\b/;
const NARRATION_VITALS_STATUS_SIGNAL = /\b(?:how|what|give|show|tell|check|report|count|many|much|badly)\b/;
const NARRATION_WOUND_STATUS_SIGNAL =
  /\b(?:my|your)\s+(?:wounds?|injuries?)\b|\bhow badly am i hurt\b|\bhow bad (?:is it|am i)\b|\bam i (?:hurt|wounded|injured)\b/;
const NARRATION_DIRECTION_REQUEST_SIGNAL =
  /\b(?:point me|point the way|direct me|show me the way|which way|directions? to|how do i get)\b/;
const NARRATION_SOCIAL_GESTURE_SIGNAL =
  /\b(?:bow|bows|bowed|bowing|nod|nods|nodded|nodding|smile|smiles|smiled|smiling)\b/;
export interface NarrationFallbackContext {
  currentLocation?: string | null;
  reachablePlaces?: readonly string[];
  health?: ActorStateContext["health"];
  activeCombat?: ActorStateContext["activeCombat"];
}

function reachablePlaceSentence(places: readonly string[] | undefined, currentLocation: string | null): string {
  if (!places?.length) return "";
  const current = currentLocation ? normalizedNarration(currentLocation) : null;
  const seen = new Set<string>();
  const names: string[] = [];
  for (const place of places) {
    const name = place.trim();
    if (!name) continue;
    const key = normalizedNarration(name);
    if (!key || (current !== null && key === current) || seen.has(key)) continue;
    seen.add(key);
    names.push(name);
    if (names.length >= 5) break;
  }
  if (names.length === 0) return "";
  const list = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]!}`;
  return ` From here you can reach ${list}.`;
}

function withReachablePlaces(
  text: string,
  context: NarrationFallbackContext | undefined,
  currentLocation: string | null,
): string {
  return `${text}${reachablePlaceSentence(context?.reachablePlaces, currentLocation)}`;
}

function healthStatusFallback(health: { current: number; max: number }): string {
  return `You are at ${health.current} of ${health.max} hit points. The wounds are real, but you are still standing.`;
}

function woundStatusFallback(
  declaration: string,
  health: { current: number; max: number } | null | undefined,
): string | null {
  if (!health) return null;
  const text = normalizedNarration(declaration);
  if (!(NARRATION_VITALS_SIGNAL.test(text) || NARRATION_WOUND_STATUS_SIGNAL.test(text))) return null;
  return NARRATION_VITALS_STATUS_SIGNAL.test(text) ? healthStatusFallback(health) : null;
}

function withWoundStatusHealth(
  text: string,
  declaration: string,
  health: { current: number; max: number } | null | undefined,
): string {
  const report = woundStatusFallback(declaration, health);
  if (!report || !health) return text;
  if (includesNumber(text, health.current) && includesNumber(text, health.max)) return text;
  return `${text.trimEnd()} ${report}`;
}

function liveCombatFallback(context: NarrationFallbackContext | undefined): string | null {
  const enemy = context?.activeCombat?.enemies.find((entry) => entry.name.trim())?.name.trim();
  if (!enemy) return null;
  return `You are already in the fight with the ${enemy}; your move joins the clash now underway.`;
}

function isPrimarilySocialDeclaration(declaration: string, text: string): boolean {
  if (/["“”]/.test(declaration)) return true;
  if (declaration.includes("?")) return true;
  if (NARRATION_SOCIAL_GESTURE_SIGNAL.test(text)) return true;
  return /\baccept(?:s|ed|ing)?\s+(?:the\s+)?(?:cup|drink|gift|offering)\b/.test(text);
}

function zeroReceiptFallback(
  declaration: string,
  currentLocation: string | null,
  context?: NarrationFallbackContext,
): string {
  const text = normalizedNarration(declaration);
  if (!text) return withReachablePlaces(NARRATION_HOLD_TEXT, context, currentLocation);
  if (NARRATION_REST_SIGNAL.test(text)) return NARRATION_REST_FALLBACK;
  const woundStatus = woundStatusFallback(declaration, context?.health);
  if (woundStatus) return woundStatus;
  if (NARRATION_COMBAT_SIGNAL.test(text)) return liveCombatFallback(context) ?? NARRATION_COMBAT_FALLBACK;
  if (NARRATION_META_SIGNAL.test(text))
    return withReachablePlaces(NARRATION_ILLEGAL_FALLBACK, context, currentLocation);
  if (NARRATION_CONVERSATION_SIGNAL.test(text) || NARRATION_DIRECTION_REQUEST_SIGNAL.test(text))
    return NARRATION_CONVERSATION_FALLBACK;
  if (isPrimarilySocialDeclaration(declaration, text)) return NARRATION_CONVERSATION_FALLBACK;
  if (NARRATION_TRAVEL_SIGNAL.test(text) || /\bset (?:out|off)\b|\bmake for\b/.test(text)) {
    return withReachablePlaces(
      currentLocation && mentionsFact(declaration, currentLocation)
        ? NARRATION_TRAVEL_CURRENT_FALLBACK
        : NARRATION_TRAVEL_ELSEWHERE_FALLBACK,
      context,
      currentLocation,
    );
  }
  return withReachablePlaces(NARRATION_HOLD_TEXT, context, currentLocation);
}
/**
 * Receipt-bound fallback prose. With committed receipts the composition is already fact-specific;
 * with none, classify the declaration so distinct contexts produce distinct (but deterministic)
 * prose instead of one byte-identical hold line.
 */
export function narrationFallback(
  declaration: string,
  values: readonly NarrationReceipt[],
  context?: NarrationFallbackContext,
): string {
  if (values.length > 0) return composeNarration(values);
  return zeroReceiptFallback(declaration, context?.currentLocation ?? null, context);
}

/**
 * Deterministic, player-visible prose for a deliberate, actionable hold. The orchestrator has
 * already bounded the machine reason and a safe next step over advertised candidates only, so this
 * only frames them and keeps the standing no-mechanics guard. A candidate id is never rendered, so
 * no private or server-internal fact can leak. The composition is pure, so replaying the same turn
 * yields byte-identical prose and no provider call is required to explain the hold.
 */
export function holdNarration(hold: AdventureHold): string {
  const message = hold.message.trim();
  const step = hold.suggestedNextStep?.trim().replace(/\.$/, "");
  const suggestion = step ? ` You could ${step.charAt(0).toLowerCase()}${step.slice(1)}.` : "";
  const guard = " Nothing has changed yet; you are still where you were.";
  return `${message}${suggestion}${guard}${reachablePlaceSentence(hold.reachablePlaces, null)}`;
}

/**
 * True when a declaration names a concrete action family (as opposed to pure conversation,
 * question, or meta). It is the orchestrator's single deterministic vocabulary, so the route never
 * invents its own intent.
 */
function declarationNamesConcreteAction(declaration: string, presentNpcNames: readonly string[] = []): boolean {
  if (declarationAllowsConversationNarration(declaration, presentNpcNames)) return false;
  const intent = declarationIntent(declaration);
  return (
    intent.commerce ||
    intent.give ||
    intent.rest ||
    intent.check ||
    intent.combat ||
    intent.travel ||
    intent.quest ||
    intent.progression
  );
}

/** Speech topics are not action requests; a local social approach is not campaign travel. */
export function declarationAllowsConversationNarration(
  declaration: string,
  presentNpcNames: readonly string[] = [],
): boolean {
  const text = declaration.trim().toLocaleLowerCase("en-US");
  // Do not turn an explicit later mechanical step into an apparently completed exchange.
  if (
    /\b(?:then|and then)\b|;|\band\s+(?:i\s+)?(?:buy|sell|give|take(?!\s+stock\b)|attack|travel|go|leave|rest|search|climb|cast|accept|claim)\b/u.test(
      text,
    )
  )
    return false;
  const speech = /\b(?:ask|greet|say|tell|talk|speak|whisper|answer|reply|chat|hail|thank)\b/u.exec(text);
  if (speech) {
    let prefix = text.slice(0, speech.index).trim();
    const approach = /^(?:i\s+)?(?:walk over to|step over to|go over to|approach|find)\s+([^,.;!?]+?)\s+and\s*$/u.exec(
      prefix,
    );
    if (approach && presentNpcNames.some((name) => normalizedNarration(name) === normalizedNarration(approach[1]!)))
      prefix = "";
    // No preceding travel, transaction, check or combat action may be silently skipped.
    return /^(?:i)?(?:\s*(?:politely|quietly|softly))?$/u.test(prefix);
  }
  if (/^(?:what|who|where|why|how|when|can|could|should|would|is|are)\b/u.test(text) && text.endsWith("?")) return true;
  return isRoutineObservationDeclaration(declaration);
}

/**
 * True when a deliberate hold should replace provider narration with the deterministic hold line.
 * Only a declaration that names a concrete action family (or an advertised check it strongly maps
 * to) gets a server-stated reason and next step; a pure conversation, question, or meta hold keeps
 * its provider-backed prose.
 */
export function holdNarrationIsWarranted(
  hold: AdventureHold,
  declaration: string,
  presentNpcNames: readonly string[] = [],
): boolean {
  // A refused attack was already recognised as one, even for verbs outside the intent vocabulary.
  if (hold.reason === "combat-refused" || hold.reason === "attempt-stakes") return true;
  return Boolean(hold.suggestedNextStep) && declarationNamesConcreteAction(declaration, presentNpcNames);
}

/**
 * The deterministic narration a turn owns, computed before any provider dispatch.
 *
 * A warranted deliberate hold is that turn's own story: the orchestrator bounded why the
 * declaration did not resolve and advertised a safe next step. A held declaration never resolves
 * its own mechanics, so when the turn carries receipts they are side effects of the wider scene
 * (for example a deterministic enemy-fallback combat receipt), not the declaration's committed
 * outcome. Composing those receipts would replay an unrelated line as if the declaration produced
 * it, so an actionable held declaration composes its own zero-receipt fallback instead.
 *
 * Returns null when no hold applies, leaving the caller on the existing receipt-bound path.
 */
export function deliberateHoldNarration(
  hold: AdventureHold | undefined,
  declaration: string,
  values: readonly NarrationReceipt[],
  presentNpcNames: readonly string[] = [],
  context?: NarrationFallbackContext,
): string | null {
  if (!hold) return null;
  if (hold.reason === "combat-refused") return holdNarration(hold);
  // A ruled refusal or question is the turn's answer whatever the declaration's wording.
  if (["attempt-impossible", "attempt-clarify", "attempt-stakes"].includes(hold.reason)) return hold.message;
  // Whose turn it is matters whatever was declared, and a fight may just have started.
  if (hold.reason === "combat-waiting") return hold.message;
  if (!declarationNamesConcreteAction(declaration, presentNpcNames)) return null;
  if (holdNarrationIsWarranted(hold, declaration, presentNpcNames)) return holdNarration(hold);
  if (!values.length) return null;
  const mergedContext: NarrationFallbackContext = { ...context };
  if (!mergedContext.reachablePlaces?.length && hold.reachablePlaces)
    mergedContext.reachablePlaces = hold.reachablePlaces;
  return narrationFallback(declaration, [], mergedContext);
}

function checkReceiptProse(value: Extract<NarrationReceipt, { kind: "check" }>): string {
  const subject = value.skill ?? value.ability;
  const difficulty = value.difficulty ? `${value.difficulty} ` : "";
  return `Your ${subject} check comes to ${value.total} against ${difficulty}DC ${value.dc}: ${(value.outcome as string) === "partial" ? "a narrow success, at a cost" : value.outcome}.`;
}

/** `partial` reads to a narrator like a half failure, so it is told what the word means. */
const plainOutcome = (value: NarrationReceipt) => {
  if (value.kind !== "attempt") return value;
  // The kinds only pick an icon on the player's screen.
  const { lineKinds: _icons, ...told } = value;
  return told.check?.outcome === "partial" ? { ...told, check: { ...told.check, outcome: "success at a cost" } } : told;
};

/** Receipt-only prose retained for every provider and settings failure lane. */
function composeNarration(values: readonly NarrationReceipt[]): string {
  if (values.length === 0) return NARRATION_HOLD_TEXT;
  const facts = values.map((value) => {
    if (value.kind === "travel") return `You arrive at ${value.destination}.`;
    if (value.kind === "attempt")
      return [
        value.summary.replace(/(?<![.!?])$/, "."),
        ...(value.check ? [checkReceiptProse({ kind: "check", ...value.check } as never)] : []),
        ...value.effects.map((effect) => effect.replace(/(?<![.!?])$/, ".")),
        ...(value.check?.outcome === "failure" && value.effects.length === 0 ? ["It does not work."] : []),
      ].join(" ");
    if (value.kind === "journey") {
      if (value.status === "interrupted")
        return `The journey stops at ${value.currentLocation}; ${value.destination} remains pending.${value.interruption ? ` ${value.interruption}` : ""} Continue the journey when you are ready.`;
      if (value.arrivedWith) return `You arrive at ${value.currentLocation} together with ${value.arrivedWith}.`;
      return `You arrive at ${value.currentLocation} after ${value.legs} leg${value.legs === 1 ? "" : "s"} of travel (${value.elapsedMinutes} minutes).`;
    }
    if (value.kind === "inventory") {
      if (value.action === "equip") return `You equip ${value.quantity} ${value.itemLabel} in the ${value.slot} slot.`;
      if (value.action === "unequip")
        return `You unequip ${value.quantity} ${value.itemLabel} from the ${value.slot} slot.`;
      if (value.action === "gift") return `You give ${value.quantity} ${value.itemLabel} to ${value.recipient}.`;
      if (value.action === "consume" && value.healing) {
        const { applied, healthBefore, healthAfter } = value.healing;
        return applied === 0
          ? `You consume ${value.quantity} ${value.itemLabel}; you are already at full health, so it restores 0 hit points.`
          : `You consume ${value.quantity} ${value.itemLabel}; it restores ${applied} hit points (${healthBefore} to ${healthAfter}).`;
      }
      if (value.action === "consume")
        return `You consume ${value.quantity} ${value.itemLabel}; only its removal from inventory is established, with no item effect.`;
      return `You drop ${value.quantity} ${value.itemLabel}.`;
    }
    if (value.kind === "commerce")
      return value.action === "buy"
        ? `You buy ${value.quantity} ${value.itemLabel} from ${value.vendorLabel} at ${value.shopLabel} for ${value.priceMinorUnits} ${value.currencyLabel}. Your balance changes from ${value.balanceBefore} to ${value.balanceAfter}.`
        : value.action === "sell"
          ? `You sell ${value.quantity} ${value.itemLabel} to ${value.vendorLabel} at ${value.shopLabel} for ${value.priceMinorUnits} ${value.currencyLabel}. Your balance changes from ${value.balanceBefore} to ${value.balanceAfter}.`
          : `You give ${value.quantity} ${value.itemLabel} to ${value.vendorLabel} at ${value.shopLabel} without payment. It is transferred into shop stock, not dropped.`;
    if (value.kind === "quest")
      return `Quest objective advanced for ${value.questTitle}: ${value.objectiveDescription} (${value.progressAfter} of ${value.targetProgress}).${value.objectiveCompleted ? " The objective is complete." : ""}${value.questCompleted ? " The quest is complete." : ""}`;
    if (value.kind === "quest-lifecycle")
      return value.action === "accept"
        ? `Quest accepted: ${value.questTitle}.`
        : value.action === "abandon"
          ? `Quest abandoned: ${value.questTitle}.`
          : `Quest reward claimed from ${value.questTitle}: ${value.reward?.amount === null ? value.reward.label : `${value.reward?.amount} ${value.reward?.kind} (${value.reward?.label})`} for ${value.reward?.recipient}.`;
    if (value.kind === "progression")
      return `${value.className} advances from level ${value.levelBefore} to level ${value.levelAfter}.${value.features.length ? ` Features gained: ${value.features.join(", ")}.` : ""}${value.resources.length ? ` ${value.resources.map((resource) => `${resource.label} capacity changes from ${resource.before} to ${resource.after}.`).join(" ")}` : ""}`;
    if (value.kind === "check") return checkReceiptProse(value);
    if (value.kind === "power")
      return `${value.powerName} affects ${value.targets.join(", ")}.${value.costs.length ? ` ${value.costs.map((cost) => `${cost.label} changes from ${cost.before} to ${cost.after}`).join(" ")}.` : ""}${value.stateDeltas.length ? ` ${value.stateDeltas.map((delta) => (delta.before === null ? `${delta.actor}: ${delta.change}.` : `${delta.actor} ${delta.change} changes from ${delta.before} to ${delta.after}.`)).join(" ")}` : ""}${value.concentration ? " Concentration is active." : ""}`;
    if (value.kind === "combat-consumable") {
      const outcomes = value.outcomes
        .map((outcome) =>
          outcome.kind === "damage"
            ? `${outcome.roll.total} rolled; ${outcome.applied} ${outcome.damageType} damage applied${outcome.adjustment !== "none" ? ` after ${outcome.adjustment}` : ""}; ${value.target} changes from ${outcome.before} to ${outcome.after} HP.`
            : outcome.kind === "healing"
              ? `${outcome.roll.total} rolled; ${outcome.applied} healing applied; ${value.target} changes from ${outcome.before} to ${outcome.after} HP.`
              : `${value.target} ${outcome.resource} changes by ${outcome.applied}${outcome.before === null ? "" : ` from ${outcome.before} to ${outcome.after}`}.`,
        )
        .join(" ");
      return `${value.itemName} is consumed using one ${value.actionCost} on ${value.target}. ${outcomes}${value.roundAfter !== value.roundBefore ? ` Round ${value.roundAfter} begins.` : ""}`;
    }
    if (value.kind === "combat-power") {
      const outcomes = value.outcomes
        .map((outcome) =>
          outcome.kind === "damage"
            ? `${outcome.roll.total} rolled; ${outcome.applied} ${outcome.damageType} damage applied${outcome.adjustment !== "none" ? ` after ${outcome.adjustment}` : ""}; ${value.target} changes from ${outcome.before} to ${outcome.after} HP.`
            : outcome.kind === "healing"
              ? `${outcome.roll.total} rolled; ${outcome.applied} healing applied; ${value.target} changes from ${outcome.before} to ${outcome.after} HP.`
              : outcome.kind === "temporary-hit-points"
                ? `${outcome.roll.total} rolled; ${outcome.granted} temporary hit points applied; ${value.target} has ${outcome.after} temporary hit points.`
                : `${outcome.effect} applied${outcome.replacedConcentration ? ", replacing concentration" : ""}.`,
        )
        .join(" ");
      return `${value.powerName} uses one action on ${value.target}. ${outcomes}${value.costs.map((cost) => ` ${cost.label} changes from ${cost.before} to ${cost.after}.`).join("")}${value.roundAfter !== value.roundBefore ? ` Round ${value.roundAfter} begins.` : ""}`;
    }
    if (value.kind === "rest")
      return `${value.restName} completed. ${value.recovery.map((delta) => `${delta.label} recovers from ${delta.before} to ${delta.after}.`).join(" ")}`;
    if (value.kind === "combat") {
      const round = value.roundAfter !== value.roundBefore ? ` Round ${value.roundAfter} begins.` : "";
      if (value.outcome.kind === "damage")
        return value.outcome.hit
          ? `The ${value.action} deals ${value.outcome.applied} ${value.outcome.damageType} damage. The target has ${value.outcome.hitPointsAfter} HP and is ${value.outcome.statusAfter}.${round}`
          : `The ${value.action} misses; no damage is applied and the target remains at ${value.outcome.hitPointsAfter} HP.${round}`;
      if (value.outcome.kind === "status") return `The combatant flees during round ${value.roundBefore}.${round}`;
      if (value.outcome.kind === "survival")
        return value.action === "stabilize"
          ? `The ally is stabilized; the combatant is ${value.outcome.statusAfter}.${round}`
          : `The death saving throw resolves with ${value.outcome.successes} successes and ${value.outcome.failures} failures; the combatant is ${value.outcome.statusAfter}.${round}`;
      if (value.outcome.kind === "contest") {
        const condition = value.outcome.success
          ? value.outcome.condition === "prone"
            ? " and is knocked prone"
            : value.outcome.condition === "grappled"
              ? " and is grappled"
              : " and breaks free"
          : "";
        return `The ${value.outcome.contest} contest resolves ${value.outcome.attackerRoll} against ${value.outcome.defenderRoll}: ${value.outcome.success ? "success" : "failure"}${condition}.${round}`;
      }
      if (value.outcome.kind === "stand-up")
        return `The combatant stands up from prone, spending ${value.outcome.movementCostFeet} feet of movement.${round}`;
      const phrases: Record<string, string> = {
        attack: "The attack is committed but deals no damage.",
        grapple: "The combatant attempts a grapple.",
        shove: "The combatant attempts a shove.",
        dash: "The combatant dashes, gaining extra movement.",
        disengage: "The combatant disengages without provoking an opportunity attack.",
        hide: "The combatant attempts to hide.",
        ready: "The combatant readies an action.",
        help: "The combatant helps an ally.",
        flee: "The combatant attempts to flee.",
        "end-turn": "The combatant ends their turn.",
        "death-save": "The combatant rolls a death saving throw.",
        stabilize: "The combatant attempts to stabilize an ally.",
        "escape-grapple": "The combatant attempts to escape the grapple.",
        "stand-up": "The combatant stands up from prone.",
      };
      return `${phrases[value.action] ?? "The committed action resolves."}${round}`;
    }
    if (value.event.type === "actor_dice_rolled") {
      const data = value.event.data as { total: number };
      return `The dice come up ${data.total}. The attempt is made and the moment is still open; no success or failure is recorded yet.`;
    }
    if (value.event.type === "actor_attribute_set") {
      const data = value.event.data as { valueBefore: number; valueAfter: number };
      return `The committed attribute changes from ${data.valueBefore} to ${data.valueAfter}.`;
    }
    const data = value.event.data as { current: number; max: number };
    return `The committed resource is ${data.current} of ${data.max}.`;
  });
  return facts.join(" ").slice(0, 8_000);
}

const normalizedNarration = (value: string) =>
  value
    .toLocaleLowerCase("en-US")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const includesAny = (text: string, values: readonly string[]) =>
  values.some((value) => normalizedNarration(text).includes(value));
// Narrators spell small committed quantities out ("fifty feet of hempen rope"). "a"/"an" is
// deliberately absent: an article never states a quantity of its own.
const NUMBER_WORDS = new Map<number, string>([
  [1, "one"],
  [2, "two"],
  [3, "three"],
  [4, "four"],
  [5, "five"],
  [6, "six"],
  [7, "seven"],
  [8, "eight"],
  [9, "nine"],
  [10, "ten"],
  [11, "eleven"],
  [12, "twelve"],
  [13, "thirteen"],
  [14, "fourteen"],
  [15, "fifteen"],
  [16, "sixteen"],
  [17, "seventeen"],
  [18, "eighteen"],
  [19, "nineteen"],
  [20, "twenty"],
  [50, "fifty"],
]);
const includesNumber = (text: string, value: number) => {
  if (new RegExp(`(^|\\D)${String(value).replace("-", "\\-")}(?=\\D|$)`).test(text)) return true;
  const word = NUMBER_WORDS.get(value);
  if (!word) return false;
  return new RegExp(`(^|\\D)${word}(?=\\D|$)`).test(normalizedNarration(text));
};
const regexEscape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A committed encounter makes its listed enemies present. Provider prose that
 * denies one of them contradicts authoritative current state, so it is treated
 * exactly like any other grounding-gate failure.
 */
export function deniesActiveCombatEnemy(text: string, actorState: ActorStateContext | null): boolean {
  const enemies = actorState?.activeCombat?.enemies ?? [];
  if (!enemies.length) return false;
  const normalized = normalizedNarration(text);
  return enemies.some(({ name }) => {
    const label = regexEscape(normalizedNarration(name)).replace(/ /g, "\\s+");
    if (!label) return false;
    return new RegExp(
      `\\bno\\s+(?:(?:sign|trace)\\s+of\\s+)?(?:the\\s+|a\\s+|an\\s+)?${label}\\b|\\b${label}\\s+is\\s+(?:nowhere|not\\s+here|absent)\\b`,
    ).test(normalized);
  });
}

// Internal server labels (for example a seeded quest title such as "Guard the s11 market") are not
// player-visible prose. Strip bracketed markers and short identifier tokens before matching so a
// narration that names the readable label still grounds the receipt.
const stripInternalLabels = (value: string) => value.replace(/\[[^\]]*\]/g, " ").replace(/\bs\d+\b/gi, " ");
const NARRATION_MATCH_STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "of",
  "to",
  "in",
  "on",
  "at",
  "and",
  "or",
  "for",
  "from",
  "with",
  "into",
  "your",
  "you",
  "their",
  "its",
  "his",
  "her",
  "this",
  "that",
  "by",
  "as",
  "is",
  "are",
  "was",
  "were",
  "be",
]);
const narrationMatchTokens = (value: string): string[] => [
  ...new Set(
    normalizedNarration(stripInternalLabels(value))
      .split(" ")
      .filter((token) => token.length >= 2 && !NARRATION_MATCH_STOPWORDS.has(token)),
  ),
];
const narrationWords = (text: string): string[] => normalizedNarration(text).split(" ").filter(Boolean);
// A sheet item label can carry a material or measurement suffix ("Rope, Hempen (50 feet)"). Prose
// names the core noun, so matching it must not require the qualifiers or the measurement.
const coreItemLabel = (label: string): string => label.split(/[,()]/, 1)[0]!.trim() || label;
// Light stemming by shared prefix keeps "success"/"succeeded" and "guard"/"guarding" together
// without letting short words collide.
function tokenPrefixMatch(left: string, right: string): boolean {
  if (left === right) return true;
  const length = Math.min(left.length, right.length);
  if (length < 4) return false;
  let index = 0;
  while (index < length && left[index] === right[index]) index += 1;
  return index >= 4;
}
/**
 * Fuzzy receipt grounding: an exact normalized substring first, then every significant label token
 * (ignoring internal identifiers and stopwords) present in the prose with a light prefix stem. This
 * tolerates internal labels and ordinary inflection; it never accepts a label whose core words are
 * absent, so a narration still has to name the committed fact.
 */
function mentionsFact(text: string, value: string | number): boolean {
  const label = String(value);
  const normalizedLabel = normalizedNarration(stripInternalLabels(label));
  if (!normalizedLabel) return true;
  if (normalizedNarration(text).includes(normalizedLabel)) return true;
  const tokens = narrationMatchTokens(label);
  if (tokens.length === 0) return true;
  const words = narrationWords(text);
  return tokens.every((token) => words.some((word) => tokenPrefixMatch(token, word)));
}
/** One shared significant token is enough to call a rejected draft a near-miss rather than a placeholder. */
function mentionsFactPartially(text: string, label: string): boolean {
  const tokens = narrationMatchTokens(label);
  if (tokens.length === 0) return false;
  const words = narrationWords(text);
  return tokens.some((token) => words.some((word) => tokenPrefixMatch(token, word)));
}
/**
 * Human-readable committed labels and values a single receipt exposes. Only receipt-specific
 * strings and numbers are returned, never the generic prose frame, so a placeholder such as
 * "The authoritative result is clear." cannot masquerade as a grounded near-miss.
 */
function receiptNarrationFacts(value: NarrationReceipt): { labels: string[]; numbers: number[] } {
  const present = (...entries: Array<string | null | undefined>): string[] =>
    entries.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
  switch (value.kind) {
    case "travel":
      return { labels: present(value.destination), numbers: [] };
    case "attempt":
      return {
        labels: present(value.summary, ...value.effects),
        numbers: value.check ? [value.check.total, value.check.dc] : [],
      };
    case "journey":
      return {
        labels: present(value.currentLocation, value.destination, value.interruption),
        numbers: [value.legs, value.elapsedMinutes],
      };
    case "inventory":
      return {
        labels: present(value.itemLabel, value.slot, value.recipient),
        numbers: [
          value.quantity,
          ...(value.healing ? [value.healing.applied, value.healing.healthBefore, value.healing.healthAfter] : []),
        ],
      };
    case "commerce":
      return {
        labels: present(value.itemLabel, value.vendorLabel, value.shopLabel, value.currencyLabel),
        numbers: [value.quantity, value.balanceBefore, value.balanceAfter],
      };
    case "quest":
      return {
        labels: present(value.questTitle, value.objectiveDescription),
        numbers: [value.progressBefore, value.progressAfter, value.targetProgress],
      };
    case "quest-lifecycle":
      return {
        labels: present(value.questTitle),
        numbers: value.reward?.amount === null || value.reward?.amount === undefined ? [] : [value.reward.amount],
      };
    case "progression":
      return {
        labels: present(value.className, ...value.features),
        numbers: [
          value.levelBefore,
          value.levelAfter,
          ...value.resources.flatMap((resource) => [resource.before, resource.after]),
        ],
      };
    case "check":
      return {
        labels: present(value.skill ?? value.ability, value.outcome),
        numbers: [value.total, value.dc, ...value.rolls.map((roll) => roll.value)],
      };
    case "power":
      return {
        labels: present(
          value.powerName,
          ...value.targets,
          ...value.stateDeltas.flatMap((delta) => [delta.actor, delta.change]),
        ),
        numbers: value.costs.flatMap((cost) => [cost.before, cost.after]),
      };
    case "rest":
      return {
        labels: present(value.restName, ...value.recovery.map((recovery) => recovery.label)),
        numbers: value.recovery.flatMap((recovery) => [recovery.before, recovery.after]),
      };
    case "combat-consumable":
      return {
        labels: present(
          value.itemName,
          value.target,
          ...value.outcomes.flatMap((outcome) => (outcome.kind === "resource" ? [outcome.resource] : [])),
        ),
        numbers: value.outcomes.flatMap((outcome) =>
          outcome.kind === "resource"
            ? [outcome.before, outcome.after].filter((entry): entry is number => entry !== null)
            : [outcome.before, outcome.after],
        ),
      };
    case "combat-power":
      return {
        labels: present(
          value.powerName,
          value.target,
          ...value.outcomes.flatMap((outcome) => (outcome.kind === "effect" ? [outcome.effect] : [])),
        ),
        numbers: value.outcomes.flatMap((outcome) =>
          outcome.kind === "effect" ? [] : [outcome.before, outcome.after],
        ),
      };
    case "combat": {
      const labels = present(value.action, value.outcome.kind === "damage" ? value.outcome.damageType : null);
      const numbers =
        value.outcome.kind === "damage"
          ? [value.outcome.applied, value.outcome.hitPointsBefore, value.outcome.hitPointsAfter]
          : value.outcome.kind === "contest"
            ? [value.outcome.attackerRoll, value.outcome.defenderRoll]
            : value.outcome.kind === "survival"
              ? [value.outcome.successes, value.outcome.failures]
              : value.outcome.kind === "stand-up"
                ? [value.outcome.movementCostFeet]
                : [];
      return { labels, numbers };
    }
    case "mechanic": {
      if (value.event.type === "actor_dice_rolled") {
        const data = value.event.data as { total: number; modifier: number };
        return { labels: [], numbers: [data.total, data.modifier] };
      }
      if (value.event.type === "actor_attribute_set") {
        const data = value.event.data as { valueBefore: number; valueAfter: number };
        return { labels: [], numbers: [data.valueBefore, data.valueAfter] };
      }
      const data = value.event.data as { current: number; max: number };
      return { labels: [], numbers: [data.current, data.max] };
    }
  }
}
/** Below this many words a draft is a placeholder, not a scene worth keeping. */
const ARRIVAL_SCENE_MIN_WORDS = 25;
/**
 * A full arrival scene that merely never names the place is kept, and the server closes it with the
 * committed destination. Everything else about the draft still has to pass the gate.
 */
export function withArrivalProse(text: string, values: readonly NarrationReceipt[]): string {
  const travels = values.filter((value) => value.kind === "travel");
  const [travel] = travels;
  if (!travel || travels.length !== 1 || mentionsFact(text, travel.destination)) return text;
  if (text.split(/\s+/).filter(Boolean).length < ARRIVAL_SCENE_MIN_WORDS) return text;
  return `${text}\n\nYou have arrived at ${travel.destination}.`;
}
/**
 * The bounded grounding repair is only worth a provider call when the rejected draft already
 * references at least one committed fact — a receipt label/value or the current location — so it
 * looks correctable. A generic, empty, or fact-free placeholder goes straight to the deterministic
 * receipt-bound fallback, preserving the exact dispatch counts that acceptance tests pin.
 */
export function narrationRepairIsWorthwhile(
  rejected: string,
  values: readonly NarrationReceipt[],
  currentLocation: string | null,
  conversation: boolean,
): boolean {
  if (!rejected.trim()) return false;
  if (currentLocation && mentionsFactPartially(rejected, currentLocation)) return true;
  if (conversation) return narrationWords(rejected).length >= 8;
  return values.some((value) => {
    const facts = receiptNarrationFacts(value);
    return (
      facts.labels.some((label) => mentionsFactPartially(rejected, label)) ||
      facts.numbers.some((number) => includesNumber(rejected, number))
    );
  });
}

// A mechanical outcome is only grounded by a matching committed receipt, so provider prose may not
// assert one that no receipt carries (the zero-receipt case, or a turn whose receipts lack that
// kind). These patterns stay deliberately narrow: a missed novel phrasing falls back to grounded
// prose, while a false positive would reject good narration. Normalization already lowercases and
// folds arrows ("Health -> 12" becomes "health 12").
const recoveryClaimPattern = /\brecover(?:s|ed|ing)?\s+from\s+\d+\s+to\s+\d+\b/;
const restClaimPattern =
  /\b(?:(?:short|long)\s+)?rest\s+(?:completed|finished|taken|done)\b|\b(?:short|long)\s+rest\s+(?:is\s+)?(?:completed|finished|done)\b|\bfinish(?:es|ed)?\s+(?:your|the)\s+rest\b(?!\s+of\b)/;
const vitalNumberPattern =
  /\b(?:health|hit points?|hp|hit dice)\b.{0,24}?\d|\d.{0,24}?\b(?:health|hit points?|hp|hit dice)\b/;
// Second-person hit-point status is an honest restatement of actor state, not a change of place.
const hpStatusClaimPattern =
  /\b(?:you\s+are\s+at|you\s+re\s+at|you\s+have)\s+(\d+)\s+of\s+(\d+)\s+(?:hit points?|hp)\b/g;
const hpStatusPhrasePattern = /\b(?:you are|you'?re|you have)\s+(?:at\s+)?\d+\s+of\s+\d+\s+(?:hit points?|hp)\b/gi;
function hpStatusMatchesActorState(text: string, actorState: ActorStateContext | null): boolean {
  const health = actorState?.health;
  if (!health) return false;
  const matches = [...normalizedNarration(text).matchAll(hpStatusClaimPattern)];
  if (matches.length === 0) return false;
  return matches.every((match) => Number(match[1]) === health.current && Number(match[2]) === health.max);
}
const itemHealing = (values: readonly NarrationReceipt[]) =>
  values.flatMap((value) => (value.kind === "inventory" && value.healing ? [value.healing] : []));
/** Prose about a healing item may state only the committed amounts; a restored amount must be the applied one. */
function itemHealingGrounded(
  normalized: string,
  values: readonly NarrationReceipt[],
  actorState: ActorStateContext | null,
): boolean {
  const healed = itemHealing(values);
  if (healed.length === 0) return false;
  const applied = new Set(healed.map((value) => value.applied));
  const allowed = new Set([
    ...healed.flatMap((value) => [value.applied, value.healthBefore, value.healthAfter]),
    ...values.flatMap((value) => (value.kind === "inventory" ? [value.quantity] : [])),
    ...(actorState?.health ? [actorState.health.max] : []),
  ]);
  return (
    [...normalized.matchAll(/\b\d+\b/g)].every((match) => allowed.has(Number(match[0]))) &&
    [...normalized.matchAll(/\b(?:regain|restore|recover|heal)(?:s|ed|ing)?\s+(?:you\s+)?(?:for\s+)?(\d+)\b/g)].every(
      (match) => applied.has(Number(match[1])),
    )
  );
}
const currencyNumberPattern =
  /\b(?:gold|coins?|currency|credits?)\b.{0,24}?\d|\d.{0,24}?\b(?:gold|coins?|currency|credits?)\b/;
const levelNumberPattern = /\blevels?\b.{0,12}?\d|\d.{0,12}?\blevels?\b/;
const dcNumberPattern = /\bdc\b.{0,12}?\d|\d.{0,12}?\bdc\b/;
const transactionVerbPattern =
  /\b(?:buy|buys|bought|pay|pays|paid|purchase|purchases|purchased|sell|sells|sold|take|takes|took|taken|lift|lifts|lifted|acquire|acquires|acquired|gain|gains|gained|receive|receives|received|obtain|obtains|obtained)\b/g;
const currencyWordPattern = /\b(?:coin|coins|gold|currency|credits?)\b/;
// "No coin has changed hands" denies a transaction, so a negated currency mention must not count.
const negatedCurrencyPattern =
  /\b(?:no|not|without|never)\s+(?:a\s+|any\s+|the\s+)?(?:coin|coins|gold|currency|credits?)\b/g;
// A hyphenated compound reads as an object only when it is not followed by the noun it modifies
// ("lift the brass lamp-trimmer off it" is an item; "take the well-worn path" is an adjective).
const hyphenatedItemPattern =
  /\b[a-z]+-[a-z]+(?=\s+(?:off|from|onto|into|out|down|up|away|aside|back|over|under|and|then|before|after|with|to|for|in|on|at|by|near|beside|against|towards?|across|through|past|around|behind|between|as|it|them|him|her|you|your|my|his|their|our)\b|\s*$)/;
// Unsupported travel must keep the movement verb in the same clause as its subject. A colon folds
// to a space in normalizedNarration, so a directive such as "what it asks of you: walk the hill
// track" would otherwise read as "you walk" and reject grounded narration.
const travelClaimPattern =
  /\b(?:you|the party|the group)\s+(?:arrive|arrives|arrived|(?:reach|reaches|reached)(?!\s+(?:for|out|into|toward|towards|down|up|across|over|under|behind|past|inside|back)\b)|enter|enters|entered|travel|travels|traveled|journey|journeys|journeyed|leave|leaves|left|walk|walks|walked|head|heads|headed|ride|rides|rode|march|marches|marched|set out|sets out|set off|sets off|make for|makes for|made for)\b/;
// Any explicit arrival target in provider prose must still be the committed destination. Broadened
// to include idiomatic arrival framings while keeping the destination as the captured tail.
const ARRIVAL_TARGET_PATTERN =
  /\b(?:arriv(?:e|es|ed|ing|al)(?:\s+(?:back|[a-z]+ly))?(?=\s+(?:at|in|into|on|to)\b)|reach(?:es|ed)?|enter(?:s|ed)?|step(?:s|ped)?\s+(?:onto|into|through|inside)|come(?:s)?\s+(?:to|into)|came\s+(?:to|into)|return(?:s|ed)?\s+to|(?<!\b(?:look|looks|looking|glance|glances|glancing|stare|stares|staring|gaze|gazes)\s)back\s+(?:at|in)|lead(?:s)?\s+(?:you|the party)\s+(?:to|into)|bring(?:s)?\s+(?:you|the party)\s+(?:to|into))\s+(?:the\s+|a\s+|an\s+)?([^.!?;\n]{1,200})/gi;
/** What the narrator asserts, without what somebody says: "I don't take your last coin" sells nothing. */
const withoutSpeech = (text: string): string => text.replace(/"[^"]*"|“[^”]*”/g, " ");
/** Lower-cased words, keeping hyphens, which the acquisition check reads as item names. */
const transactionWords = (text: string): string =>
  text
    .toLocaleLowerCase("en-US")
    .replace(/[^a-z0-9-]+/g, " ")
    .trim();
/**
 * Leaving something or somebody be goes nowhere: "you leave the carter to his mug", "you leave the brace lying on the
 * bench", "you leave the name alone", "where you left it".
 */
const LEAVES_BE =
  /\b(?:leave|leaves|left)\s+(?:(?:it|him|her|them|that|this)\b|(?:(?!(?:by|for|through|in|at|on|with|from|and|via|behind|before|after)\b)[a-z]+\s+){1,5}?(?:to\s+(?:his|her|their|its|it)|alone|be|lying|standing|sitting|hanging|resting|leaning|open|shut|closed|unsaid|unspoken|unanswered|untouched|where|as\s+(?:it|they|he|she))\b)/g;
/** Nor is it a journey when nobody watches it, or when it has yet to happen. */
const NOT_YET_OR_SEEN = /\b(?:watch(?:es|ed)?|sees?|saw|notic(?:es?|ed)|before|until|unless|if)\s+you\s+[a-z]+/g;
const claimsTravel = (text: string): boolean =>
  withoutSpeech(text)
    .split(/[.!?;:\n]+/)
    .some((clause) =>
      travelClaimPattern.test(normalizedNarration(clause).replace(LEAVES_BE, " ").replace(NOT_YET_OR_SEEN, " ")),
    );
/** "Take the ladder-stair" is a way, not a thing. */
const WAY_PATTERN = /-(?:stairs?|steps?|path|road|way|walk|track|street|lane|ladder|bridge|passage|tunnel|route)\b/;
/** The bare form is the hero's ("cross over, take the lamp"); any other needs the hero or party before it. */
const heroActs = (words: string, verb: RegExpMatchArray): boolean =>
  /^(?:buy|pay|purchase|sell|take|lift|acquire|gain|receive|obtain)$/.test(verb[0]) ||
  /\b(?:you|party|group)\b/.test(words.slice(0, verb.index));
/** An item is acquired in the clause that names it; "in that half-breath" further on is not one. */
const acquiresHyphenatedItem = (text: string): boolean =>
  text.split(/[,.!?;:—–\n]+/).some((clause) => {
    const words = transactionWords(clause);
    return [...words.matchAll(transactionVerbPattern)].some((verb) => {
      const item = hyphenatedItemPattern.exec(words.slice(verb.index, verb.index + 64));
      return item !== null && !WAY_PATTERN.test(item[0]) && heroActs(words, verb);
    });
  });
/** A die total stated as fact. Only the server rolls, so it needs a receipt. */
const rollClaimPattern =
  /\b(?:strength|dexterity|constitution|intelligence|wisdom|charisma|acrobatics|animal handling|arcana|athletics|deception|history|insight|intimidation|investigation|medicine|nature|perception|performance|persuasion|religion|sleight of hand|stealth|survival)\s+(?:check|save|roll|comes?|came|at|of)\b.{0,20}?\d|\b(?:check|save|saving throw)\s+(?:comes?|came|lands?|landed|totals?|totall?ed|reads?|is|was|of|at)\b.{0,16}?\d|\b(?:you|your)\s+roll(?:s|ed)?\s+(?:an?\s+|comes\s+to\s+)?\d|\b\d{1,2}\s+against\s+(?:an?\s+|the\s+)?(?:[a-z]+\s+){0,2}\d{1,2}\b/;
function assertsTransactionOrAcquisition(normalized: string): boolean {
  for (const verb of normalized.matchAll(transactionVerbPattern)) {
    const window = normalized.slice(verb.index ?? 0, (verb.index ?? 0) + 64).replace(negatedCurrencyPattern, "");
    if (currencyWordPattern.test(window)) return true;
  }
  return false;
}

// A sentence may open by naming the scene ("At Slake-Head, the bells ring."), but the name after
// At/In still claims that place is the present scene. Only an original-case proper name counts:
// lowercase noun phrases ("At the gallery mouth") remain ordinary scene-setting.
const NAMED_PLACE_JOINERS = new Set(["of", "the", "de", "des", "du", "la", "le", "les"]);
const capitalisedNameWord = (word: string): boolean => /^[A-Z][\p{L}\p{N}'’-]*$/u.test(word);
function namedPlacePrefix(clause: string): string | null {
  const opening = clause.replace(/^[\s"'“‘]+/, "").match(/^(?:At|In|Inside|Within)\s+(.+)$/);
  if (!opening) return null;
  const body = opening[1]!;
  const terminator = [body.indexOf(","), body.search(/\s[-–—]\s/)].filter((index) => index >= 0);
  const candidate = body.slice(0, terminator.length ? Math.min(...terminator) : body.length).trim();
  if (!candidate) return null;
  const words = candidate.split(/\s+/);
  if (!words.every((word) => capitalisedNameWord(word) || NAMED_PLACE_JOINERS.has(word))) return null;
  if (!capitalisedNameWord(words[0]!) || !capitalisedNameWord(words[words.length - 1]!)) return null;
  if (words[0] === "The" && !(words.length > 1 && capitalisedNameWord(words[1]!))) return null;
  return candidate;
}

function acknowledgesCurrentLocation(text: string, currentLocation: string | null): boolean {
  if (!currentLocation) return true;
  // The UI already shows the current location, so prose may omit it. Only a clause that frames a
  // different place as the actor's present scene contradicts committed state.
  const presencePatterns = [
    /\b(?:you are|you stand|you remain)\s+(?:at|in|inside|within)\s+(.+)$/,
    /\b(?:you arrive|you reach(?!\s+(?:for|out|into|toward|towards|down|up|across|over|under|behind|past|inside|back)\b)|you enter)\s+(?:at|in|inside|within)?\s*(.+)$/,
  ];
  for (const rawClause of text.split(/[.!?;:\n]+/)) {
    const named = namedPlacePrefix(rawClause);
    if (named && !mentionsFactPartially(named, currentLocation)) return false;
    const clause = normalizedNarration(rawClause);
    const place = presencePatterns.map((pattern) => clause.match(pattern)?.[1]).find(Boolean);
    if (place && !mentionsFactPartially(place, currentLocation)) return false;
  }
  return true;
}

// A check receipt commits an outcome. Provider prose may paraphrase it without naming the skill or
// using an outcome word, but asserting the opposite outcome is a contradiction. The accepting gate
// and the diagnostic rule share these lists so they never disagree about a draft.
const CHECK_SUCCESS_PHRASES = [
  "success",
  "succeed",
  "pays off",
  "comes through",
  "does the trick",
  "prevails",
  "wins through",
];
const CHECK_FAILURE_PHRASES = ["fail", "falls short", "comes to nothing", "comes up short", "misses the mark"];
const checkStatesOutcome = (text: string, outcome: "success" | "failure"): boolean =>
  includesAny(text, outcome === "success" ? CHECK_SUCCESS_PHRASES : CHECK_FAILURE_PHRASES);
/**
 * The gate tolerates a check narrated as pure fiction, but the turn must still expose the committed
 * mechanic. When the prose already names the skill and states the outcome nothing is appended;
 * otherwise the canonical receipt sentence closes the narration. Only that sentence is
 * server-rendered, so the dispatch source stays provider-assisted.
 */
function withCheckReceiptProse(text: string, values: readonly NarrationReceipt[]): string {
  const appended = values.flatMap((value) => {
    if (value.kind !== "check") return [];
    if (mentionsFact(text, value.skill ?? value.ability) && checkStatesOutcome(text, value.outcome)) return [];
    return [checkReceiptProse(value)];
  });
  return appended.length ? `${text} ${appended.join(" ")}` : text;
}
/**
 * What a committed attempt licenses prose to claim. Only effects the server applied count: a
 * taken or gained item grounds inventory and coin wording, and a check grounds a stated DC.
 */
function attemptLicenses(values: readonly NarrationReceipt[]): { items: boolean; dc: boolean; travel: boolean } {
  const attempts = values.filter((value) => value.kind === "attempt");
  return {
    items: attempts.some(
      (value) =>
        value.effectKinds.some((kind) =>
          ["item.take", "item.gain", "item.sell", "money.pay", "money.gain"].includes(kind),
        ) ||
        // News of other people's dealings, or a debt called in, has to be told in its own words.
        value.effects.some((line) => assertsTransactionOrAcquisition(transactionWords(line))),
    ),
    dc: attempts.some((value) => value.check !== null),
    travel: attempts.some((value) => value.effectKinds.includes("party.travel")),
  };
}
/** Wounds a committed ruling dealt or tended, read back from its server-written receipt lines. */
const attemptWounds = (values: readonly NarrationReceipt[], verb: "loses" | "recovers") =>
  values.flatMap((value) =>
    value.kind === "attempt"
      ? value.effects.flatMap((line) => {
          const match = new RegExp(`\\b${verb} (\\d+) hit points? \\((\\d+) of (\\d+) left\\)$`).exec(line);
          return match ? [{ amount: Number(match[1]), left: Number(match[2]), max: Number(match[3]) }] : [];
        })
      : [],
  );
/** Every number beside a health word must be one the ruling's receipt states. */
function attemptVitalsGrounded(normalized: string, values: readonly NarrationReceipt[]): boolean {
  const wounds = [...attemptWounds(values, "loses"), ...attemptWounds(values, "recovers")];
  if (wounds.length === 0) return false;
  const allowed = new Set(wounds.flatMap((wound) => [wound.amount, wound.left, wound.max]));
  return [...normalized.matchAll(new RegExp(vitalNumberPattern, "g"))].every((match) =>
    [...match[0].matchAll(/\d+/g)].every((digits) => allowed.has(Number(digits[0]))),
  );
}
const claimsJourneyEnd = (normalized: string): boolean =>
  /\b(?:journey|travel|trip|road)\b[^.!?]{0,40}\b(?:complete|completed|finishes|finished|ends|ended|done)\b|\b(?:complete|completed|finishes|finished|done)\b[^.!?]{0,40}\b(?:journey|travel|trip)\b/.test(
    normalized,
  );
/** Conservative semantic gate: receipt prose may add atmosphere, but cannot replace or negate committed public facts. */
export function providerNarrationMatchesReceipts(
  text: string,
  values: readonly NarrationReceipt[],
  currentLocation: string | null = null,
  actorState: ActorStateContext | null = null,
  /** Server-resolved combat lines of this turn; their damage numbers are verified facts. */
  combatResults: readonly string[] = [],
  /** An unfinished prefix: every prohibition applies, but facts it has not mentioned yet are not required. */
  preview = false,
): boolean {
  // An honest second-person hit-point status restates actor state; it is not a location claim and
  // not an unsupported vital. Anything that does not match actor state still fails below.
  const honestVitals = hpStatusMatchesActorState(text, actorState);
  if (!acknowledgesCurrentLocation(honestVitals ? text.replace(hpStatusPhrasePattern, "") : text, currentLocation))
    return false;
  const normalized = normalizedNarration(text);
  // A server placeholder or implementation-language reply is not player-visible fiction. When a
  // real scene is established, such a draft must settle on the deterministic fallback instead.
  if (
    currentLocation &&
    /\b(?:deterministic|authoritative result|selected character|tool call|provider|prompt)\b/.test(normalized)
  )
    return false;
  const hasKind = (...kinds: NarrationReceipt["kind"][]) => values.some((value) => kinds.includes(value.kind));
  const damageClaims = [...normalized.matchAll(/\b(\d+)\s+(?:[a-z]+\s+){0,2}damage\b/g)].map((match) =>
    Number(match[1]),
  );
  const healingClaims = [
    ...normalized.matchAll(
      /\b(?:heal(?:s|ed|ing)?(?:\s+(?:you|them|him|her))?\s+(?:for\s+)?|restore(?:s|d)?\s+)(\d+)\s+(?:hit points?|hp|health)\b/g,
    ),
  ].map((match) => Number(match[1]));
  const allowedDamage = values
    .flatMap((value) =>
      value.kind === "combat" && value.outcome.kind === "damage"
        ? [value.outcome.applied]
        : value.kind === "combat-consumable" || value.kind === "combat-power"
          ? value.outcomes.flatMap((outcome) => (outcome.kind === "damage" ? [outcome.applied] : []))
          : [],
    )
    .concat(attemptWounds(values, "loses").map((wound) => wound.amount))
    .concat(
      combatResults.flatMap((line) => [...line.matchAll(/\bfor (\d+) damage\b/g)].map((match) => Number(match[1]))),
    );
  const allowedHealing = values.flatMap((value) =>
    value.kind === "attempt"
      ? attemptWounds([value], "recovers").map((wound) => wound.amount)
      : value.kind === "combat-consumable" || value.kind === "combat-power"
        ? value.outcomes.flatMap((outcome) => (outcome.kind === "healing" ? [outcome.applied] : []))
        : value.kind === "inventory" && value.healing
          ? [value.healing.applied]
          : [],
  );
  if (
    damageClaims.some((amount) => !allowedDamage.includes(amount)) ||
    healingClaims.some((amount) => !allowedHealing.includes(amount))
  )
    return false;
  const licensed = attemptLicenses(values);
  const unsupportedTravel = !licensed.travel && !hasKind("travel", "journey") && claimsTravel(text);
  const unsupportedInventory =
    !licensed.items &&
    !hasKind("inventory", "commerce", "quest-lifecycle") &&
    /\b(?:you|they|the party|the group)\s+(?:gain|gains|gained|receive|receives|received|obtain|obtains|obtained|acquire|acquires|acquired|lose|loses|lost|drop|drops|dropped|consume|consumes|consumed|equip|equips|equipped|unequip|unequips|unequipped|buy|buys|bought|sell|sells|sold)\b.{0,80}\b(?:gold|coins?|currency|credits?|potion|weapon|armor|item|inventory|reward|sword|shield|bow|dagger|ring|amulet|scroll)\b/.test(
      normalized,
    );
  const unsupportedCurrency =
    !licensed.items &&
    !hasKind("commerce", "quest-lifecycle") &&
    /(?:\b(?:gain|gains|gained|receive|receives|received|lose|loses|lost|spend|spends|spent|pay|pays|paid|earn|earns|earned)\b.{0,40}\b(?:gold|coins?|currency|credits?)\b|\b\d+\s+(?:gold|coins?|credits?)\b)/.test(
      normalized,
    );
  const unsupportedQuest =
    !hasKind("quest", "quest-lifecycle") &&
    /(?:\bquest\b.{0,50}\b(?:accept|accepted|abandon|abandoned|advance|advanced|progress|complete|completed|reward|claimed)\b|\b(?:accept|accepted|abandon|abandoned|advance|advanced|complete|completed|claim|claimed)\b.{0,50}\bquest\b)/.test(
      normalized,
    );
  const unsupportedProgression =
    !hasKind("progression") &&
    /\b(?:level(?:s|ed)?\s+up|advance(?:s|d)?\s+to\s+level|gain(?:s|ed)?\s+\d+\s+(?:xp|experience)|learn(?:s|ed)?\s+(?:a\s+)?new\s+(?:feature|ability|power))\b/.test(
      normalized,
    );
  const healingGrounded = itemHealingGrounded(normalized, values, actorState);
  const unsupportedRecovery =
    !hasKind("rest") &&
    ((recoveryClaimPattern.test(normalized) && !healingGrounded) || restClaimPattern.test(normalized));
  const unsupportedVitals =
    !hasKind("rest", "combat", "combat-consumable", "combat-power", "power", "mechanic") &&
    !honestVitals &&
    !healingGrounded &&
    !attemptVitalsGrounded(normalized, values) &&
    vitalNumberPattern.test(normalized);
  const unsupportedCurrencyNumbers =
    !licensed.items && !hasKind("commerce", "quest-lifecycle") && currencyNumberPattern.test(normalized);
  const unsupportedLevelNumbers = !hasKind("progression") && levelNumberPattern.test(normalized);
  const unsupportedDcNumbers =
    !licensed.dc &&
    !hasKind("check") &&
    (dcNumberPattern.test(normalized) ||
      (values.every((value) => value.kind === "attempt") && rollClaimPattern.test(normalized)));
  // Hyphenated compounds vanish in normalizedNarration, so keep them for the acquisition check.
  const transactionText = transactionWords(withoutSpeech(text));
  const unsupportedTransaction =
    !licensed.items &&
    !hasKind("commerce", "inventory", "quest-lifecycle") &&
    (assertsTransactionOrAcquisition(transactionText) || acquiresHyphenatedItem(withoutSpeech(text)));
  if (
    unsupportedTravel ||
    unsupportedInventory ||
    unsupportedCurrency ||
    unsupportedQuest ||
    unsupportedProgression ||
    unsupportedRecovery ||
    unsupportedVitals ||
    unsupportedCurrencyNumbers ||
    unsupportedLevelNumbers ||
    unsupportedDcNumbers ||
    unsupportedTransaction
  )
    return false;
  if (values.length === 0) return true;
  const contradiction =
    /(movement|arrival|travel|result|outcome|action|change|damage|healing|purchase|sale|quest|progression|rest|check|attack).{0,48}(pending|unresolved|uncertain|unknown|not established|not committed|did not happen|has not happened|awaiting confirmation)/.test(
      normalized,
    ) ||
    /(pending|unresolved|uncertain|unknown|not established|not committed|did not happen|has not happened|awaiting confirmation).{0,48}(movement|arrival|travel|result|outcome|action|change|damage|healing|purchase|sale|quest|progression|rest|check|attack)/.test(
      normalized,
    );
  if (contradiction) return false;
  if (preview) return values.every((value) => prefixAgreesWithReceipt(text, normalized, value));
  return values.every((value) => {
    if (value.kind === "journey") {
      // Travel claims name the committed current location. A completed journey may name the
      // location it reached; an interrupted one must never assert the requested destination was
      // reached or that the journey finished.
      if (!mentionsFact(text, value.currentLocation)) return false;
      const arrivalTargets = [...text.matchAll(ARRIVAL_TARGET_PATTERN)].map((match) => match[1]!);
      if (value.status === "completed")
        return arrivalTargets.every((target) => mentionsFact(target, value.currentLocation));
      if (
        arrivalTargets.some(
          (target) => !mentionsFact(target, value.currentLocation) || mentionsFact(target, value.destination),
        )
      )
        return false;
      if (!mentionsFact(text, value.destination)) return false;
      return !claimsJourneyEnd(normalized);
    }
    if (value.kind === "travel") {
      // Tolerance: the label is matched fuzzily (internal markers and inflection folded), and naming
      // the destination is enough. Safety: any explicit arrival target in the prose must still be the
      // committed destination, so a different arrival is rejected.
      if (!mentionsFact(text, value.destination)) return false;
      const arrivalTargets = [...text.matchAll(ARRIVAL_TARGET_PATTERN)].map((match) => match[1]!);
      return arrivalTargets.every((target) => mentionsFact(target, value.destination));
    }
    if (value.kind === "inventory")
      return (
        mentionsFact(text, coreItemLabel(value.itemLabel)) &&
        (value.quantity === 1 || includesNumber(text, value.quantity)) &&
        includesAny(
          text,
          value.action === "equip"
            ? ["equip"]
            : value.action === "unequip"
              ? ["unequip"]
              : value.action === "drop"
                ? ["drop", "discard"]
                : value.action === "gift"
                  ? ["give", "gives", "gave", "gift"]
                  : [
                      "consume",
                      "consumes",
                      "consumed",
                      "remove",
                      "removes",
                      "removed",
                      ...(value.healing ? ["drink", "drinks", "drank", "quaff", "quaffs", "swallow", "swallows"] : []),
                    ],
        )
      );
    if (value.kind === "commerce")
      return (
        mentionsFact(text, value.itemLabel) &&
        mentionsFact(text, value.vendorLabel) &&
        includesNumber(text, value.quantity) &&
        includesNumber(text, value.balanceAfter) &&
        includesAny(
          text,
          value.action === "buy"
            ? ["buy", "buys", "bought", "purchase"]
            : value.action === "sell"
              ? ["sell", "sells", "sold", "sale"]
              : ["give", "gives", "gave", "transfer"],
        )
      );
    if (value.kind === "quest")
      return (
        mentionsFact(text, value.questTitle) &&
        includesNumber(text, value.progressAfter) &&
        includesAny(text, ["advance", "advances", "advanced", "progress", "complete", "completes", "completed"])
      );
    if (value.kind === "quest-lifecycle")
      return (
        mentionsFact(text, value.questTitle) &&
        includesAny(
          text,
          value.action === "accept"
            ? ["accept", "accepted", "take", "took", "taken", "yours", "agree", "sign", "job"]
            : value.action === "abandon"
              ? ["abandon", "abandoned"]
              : ["claim", "claimed"],
        )
      );
    if (value.kind === "progression")
      return (
        mentionsFact(text, value.className) &&
        includesNumber(text, value.levelAfter) &&
        includesAny(text, ["advance", "advances", "advanced", "level"])
      );
    if (value.kind === "attempt") {
      // A narrow success may read as both: it worked, and something went wrong.
      if (!value.check || value.check.outcome === "partial") return true;
      const succeeded = includesAny(text, CHECK_SUCCESS_PHRASES);
      const failed = includesAny(text, CHECK_FAILURE_PHRASES);
      return value.check.outcome === "success" ? succeeded || !failed : failed || !succeeded;
    }
    if (value.kind === "check") {
      // The sheet already shows the total and DC, so prose may narrate the committed result without
      // naming the skill or using an outcome word. Only the opposite outcome is a contradiction:
      // a success may not read as a failure, and a failure may not read as a success.
      const succeeded = includesAny(text, CHECK_SUCCESS_PHRASES);
      const failed = includesAny(text, CHECK_FAILURE_PHRASES);
      return value.outcome === "success" ? succeeded || !failed : failed || !succeeded;
    }
    if (value.kind === "power")
      return (
        mentionsFact(text, value.powerName) &&
        value.targets.every((target) => mentionsFact(text, target)) &&
        value.costs.every((cost) => includesNumber(text, cost.after)) &&
        value.stateDeltas.every((delta) => mentionsFact(text, delta.actor) && mentionsFact(text, delta.change))
      );
    if (value.kind === "rest")
      return (
        mentionsFact(text, value.restName) &&
        value.recovery.every((delta) => mentionsFact(text, delta.label) && includesNumber(text, delta.after))
      );
    if (value.kind === "combat-consumable" || value.kind === "combat-power")
      return (
        mentionsFact(text, value.kind === "combat-consumable" ? value.itemName : value.powerName) &&
        mentionsFact(text, value.target) &&
        value.outcomes.every((outcome) =>
          outcome.kind === "effect"
            ? mentionsFact(text, outcome.effect)
            : outcome.kind === "temporary-hit-points"
              ? includesNumber(text, outcome.granted)
              : includesNumber(text, outcome.applied) &&
                (outcome.after === null
                  ? outcome.kind === "resource" && mentionsFact(text, outcome.resource)
                  : includesNumber(text, outcome.after)),
        )
      );
    // Combat damage prose need not restate the applied damage or resulting hit points; the sheet
    // already shows them. Unsupported damage or healing numbers are still rejected above, and
    // non-damage combat receipts stay subject to the contradiction and unsupported-claim guards.
    if (value.kind === "combat") return true;
    if (value.event.type === "actor_dice_rolled")
      return (
        includesNumber(text, (value.event.data as { total: number }).total) &&
        includesAny(text, ["roll", "rolled", "rolls", "total", "die", "dice", "shows", "comes up", "lands", "result"])
      );
    if (value.event.type === "actor_attribute_set") {
      const data = value.event.data as { valueBefore: number; valueAfter: number };
      return (
        includesNumber(text, data.valueBefore) &&
        includesNumber(text, data.valueAfter) &&
        includesAny(text, ["attribute", "change", "changes", "changed"])
      );
    }
    const data = value.event.data as { current: number; max: number };
    return (
      includesNumber(text, data.current) &&
      includesNumber(text, data.max) &&
      includesAny(text, ["resource", "current", "maximum"])
    );
  });
}
/** The receipt rules that can already be broken by an unfinished narration. */
function prefixAgreesWithReceipt(text: string, normalized: string, value: NarrationReceipt): boolean {
  if (value.kind === "travel" || value.kind === "journey") {
    const reached = value.kind === "travel" ? value.destination : value.currentLocation;
    const interrupted = value.kind === "journey" && value.status !== "completed";
    const arrivals = [...text.matchAll(ARRIVAL_TARGET_PATTERN)].map((match) => match[1]!);
    if (!arrivals.every((target) => mentionsFact(target, reached))) return false;
    if (!interrupted) return true;
    return !arrivals.some((target) => mentionsFact(target, value.destination)) && !claimsJourneyEnd(normalized);
  }
  const outcome = value.kind === "check" ? value.outcome : value.kind === "attempt" ? value.check?.outcome : null;
  if (!outcome || outcome === "partial") return true;
  return checkStatesOutcome(text, outcome) || !checkStatesOutcome(text, outcome === "success" ? "failure" : "success");
}
/**
 * First failed grounding rule for provider prose, or null when the existing gate would accept it.
 * The rule ids are stable labels for the turn log; they never change the gate's accept/reject
 * decision except for the explicit invented buy/sell wording this diagnostic already names.
 */
export function narrationGateFailure(
  text: string,
  values: readonly NarrationReceipt[],
  currentLocation: string | null = null,
  actorState: ActorStateContext | null = null,
  /** Server-resolved combat lines of this turn; their damage numbers are verified facts. */
  combatResults: readonly string[] = [],
): string | null {
  if (deniesActiveCombatEnemy(text, actorState)) return "enemy-denied";
  const honestVitals = hpStatusMatchesActorState(text, actorState);
  if (!acknowledgesCurrentLocation(honestVitals ? text.replace(hpStatusPhrasePattern, "") : text, currentLocation))
    return "current-location";
  const normalized = normalizedNarration(text);
  if (
    currentLocation &&
    /\b(?:deterministic|authoritative result|selected character|tool call|provider|prompt)\b/.test(normalized)
  )
    return "stale-context";
  const hasKind = (...kinds: NarrationReceipt["kind"][]) => values.some((value) => kinds.includes(value.kind));
  const damageClaims = [...normalized.matchAll(/\b(\d+)\s+(?:[a-z]+\s+){0,2}damage\b/g)].map((match) =>
    Number(match[1]),
  );
  const healingClaims = [
    ...normalized.matchAll(
      /\b(?:heal(?:s|ed|ing)?(?:\s+(?:you|them|him|her))?\s+(?:for\s+)?|restore(?:s|d)?\s+)(\d+)\s+(?:hit points?|hp|health)\b/g,
    ),
  ].map((match) => Number(match[1]));
  const allowedDamage = values
    .flatMap((value) =>
      value.kind === "combat" && value.outcome.kind === "damage"
        ? [value.outcome.applied]
        : value.kind === "combat-consumable" || value.kind === "combat-power"
          ? value.outcomes.flatMap((outcome) => (outcome.kind === "damage" ? [outcome.applied] : []))
          : [],
    )
    .concat(attemptWounds(values, "loses").map((wound) => wound.amount))
    .concat(
      combatResults.flatMap((line) => [...line.matchAll(/\bfor (\d+) damage\b/g)].map((match) => Number(match[1]))),
    );
  const allowedHealing = values.flatMap((value) =>
    value.kind === "attempt"
      ? attemptWounds([value], "recovers").map((wound) => wound.amount)
      : value.kind === "combat-consumable" || value.kind === "combat-power"
        ? value.outcomes.flatMap((outcome) => (outcome.kind === "healing" ? [outcome.applied] : []))
        : value.kind === "inventory" && value.healing
          ? [value.healing.applied]
          : [],
  );
  if (damageClaims.some((amount) => !allowedDamage.includes(amount))) return "unsupported-damage";
  if (healingClaims.some((amount) => !allowedHealing.includes(amount))) return "unsupported-healing";
  const licensed = attemptLicenses(values);
  const unsupportedTravel = !licensed.travel && !hasKind("travel", "journey") && claimsTravel(text);
  const unsupportedInventory =
    !licensed.items &&
    !hasKind("inventory", "commerce", "quest-lifecycle") &&
    /\b(?:you|they|the party|the group)\s+(?:gain|gains|gained|receive|receives|received|obtain|obtains|obtained|acquire|acquires|acquired|lose|loses|lost|drop|drops|dropped|consume|consumes|consumed|equip|equips|equipped|unequip|unequips|unequipped|buy|buys|bought|sell|sells|sold)\b.{0,80}\b(?:gold|coins?|currency|credits?|potion|weapon|armor|item|inventory|reward|sword|shield|bow|dagger|ring|amulet|scroll)\b/.test(
      normalized,
    );
  const unsupportedCurrency =
    !licensed.items &&
    !hasKind("commerce", "quest-lifecycle") &&
    /(?:\b(?:gain|gains|gained|receive|receives|received|lose|loses|lost|spend|spends|spent|pay|pays|paid|earn|earns|earned)\b.{0,40}\b(?:gold|coins?|currency|credits?)\b|\b\d+\s+(?:gold|coins?|credits?)\b)/.test(
      normalized,
    );
  const unsupportedQuest =
    !hasKind("quest", "quest-lifecycle") &&
    /(?:\bquest\b.{0,50}\b(?:accept|accepted|abandon|abandoned|advance|advanced|progress|complete|completed|reward|claimed)\b|\b(?:accept|accepted|abandon|abandoned|advance|advanced|complete|completed|claim|claimed)\b.{0,50}\bquest\b)/.test(
      normalized,
    );
  const unsupportedProgression =
    !hasKind("progression") &&
    /\b(?:level(?:s|ed)?\s+up|advance(?:s|d)?\s+to\s+level|gain(?:s|ed)?\s+\d+\s+(?:xp|experience)|learn(?:s|ed)?\s+(?:a\s+)?new\s+(?:feature|ability|power))\b/.test(
      normalized,
    );
  const healingGrounded = itemHealingGrounded(normalized, values, actorState);
  const unsupportedRecovery =
    !hasKind("rest") &&
    ((recoveryClaimPattern.test(normalized) && !healingGrounded) || restClaimPattern.test(normalized));
  const unsupportedVitals =
    !hasKind("rest", "combat", "combat-consumable", "combat-power", "power", "mechanic") &&
    !healingGrounded &&
    !attemptVitalsGrounded(normalized, values) &&
    vitalNumberPattern.test(normalized);
  const unsupportedCurrencyNumbers =
    !licensed.items && !hasKind("commerce", "quest-lifecycle") && currencyNumberPattern.test(normalized);
  const unsupportedLevelNumbers = !hasKind("progression") && levelNumberPattern.test(normalized);
  const unsupportedDcNumbers =
    !licensed.dc &&
    !hasKind("check") &&
    (dcNumberPattern.test(normalized) ||
      (values.every((value) => value.kind === "attempt") && rollClaimPattern.test(normalized)));
  const transactionText = transactionWords(withoutSpeech(text));
  const unsupportedTransaction =
    !licensed.items &&
    !hasKind("commerce", "inventory", "quest-lifecycle") &&
    (assertsTransactionOrAcquisition(transactionText) || acquiresHyphenatedItem(withoutSpeech(text)));
  if (unsupportedTravel) return "unsupported-travel";
  if (unsupportedInventory) return "unsupported-inventory";
  if (unsupportedCurrency || unsupportedCurrencyNumbers) return "unsupported-currency";
  if (unsupportedQuest) return "unsupported-quest";
  if (unsupportedProgression || unsupportedLevelNumbers) return "unsupported-progression";
  if (unsupportedRecovery) return "unsupported-recovery";
  if (unsupportedVitals && !honestVitals) return "unsupported-vitals";
  if (unsupportedDcNumbers) return "check-outcome";
  if (unsupportedTransaction) return "unsupported-transaction";
  // A direct second-person purchase/sale is an invented transaction even when its object is a
  // generic noun the narrow gate's item vocabulary does not enumerate.
  if (
    !licensed.items &&
    !hasKind("commerce", "inventory", "quest-lifecycle") &&
    /\b(?:you|the party|the group)\s+(?:buy|buys|bought|purchase|purchases|purchased|sell|sells|sold)\b/.test(
      transactionText,
    )
  )
    return "unsupported-transaction";
  if (values.length === 0) return null;
  return providerNarrationMatchesReceipts(text, values, currentLocation, actorState, combatResults)
    ? null
    : "grounding-mismatch";
}
type NarrationUsage = { promptTokens: number; completionTokens: number; totalTokens: number };
function narrationUsageTotal(results: readonly ProviderCompletionResult[]): NarrationUsage | null {
  if (results.length === 0) return null;
  let promptTokens = 0,
    completionTokens = 0,
    totalTokens = 0;
  for (const result of results) {
    const usage = result.usage;
    if (
      !usage ||
      ![usage.promptTokens, usage.completionTokens, usage.totalTokens].every(
        (value) => Number.isSafeInteger(value) && value >= 0,
      ) ||
      usage.totalTokens < usage.promptTokens + usage.completionTokens
    )
      return null;
    promptTokens += usage.promptTokens;
    completionTokens += usage.completionTokens;
    totalTokens += usage.totalTokens;
  }
  return { promptTokens, completionTokens, totalTokens };
}
const narrationCompletionText = (results: readonly ProviderCompletionResult[]): string =>
  results.map((result) => result.message.toolCalls?.map((call) => call.arguments).join("\n") ?? "").join("\n");
/** Settles the one reservation against every billed completion, measured when available. */
function narrationBudgetSettlement(
  results: readonly ProviderCompletionResult[],
  promptText: string,
): { usage: NarrationUsage } | { promptText: string; completionText: string } {
  const usage = narrationUsageTotal(results);
  return usage ? { usage } : { promptText, completionText: narrationCompletionText(results) };
}
/** A total pre-completion failure charges the reserved worst case, as before. */
function narrationFailureSettlement(
  results: readonly ProviderCompletionResult[],
  promptText: string,
): { usage: NarrationUsage } | { promptText: string; completionText: string } | Record<string, never> {
  return results.length === 0 ? {} : narrationBudgetSettlement(results, promptText);
}
const NARRATION_PROVIDER_CALL_PREFIX = "narration-provider:";
function initializeNarrationTurnBudget(turn: PrivateAdventureTurn, budgetKey: string, policy: TurnBudgetPolicy): void {
  adventureTurnBudgets.initialize(
    budgetKey,
    policy,
    turn.providerCalls
      .filter(
        (call) =>
          call.callId.startsWith(NARRATION_PROVIDER_CALL_PREFIX) &&
          call.phase !== "started" &&
          call.promptTokens !== null &&
          call.completionTokens !== null,
      )
      .map((call) => ({
        promptTokens: call.promptTokens!,
        completionTokens: call.completionTokens!,
        totalTokens: call.promptTokens! + call.completionTokens!,
        source: call.outcomeCode?.endsWith("-estimated") ? ("estimated" as const) : ("provider" as const),
        startedAtMs: new Date(call.recordedAt).getTime(),
      })),
  );
}
/** A thinking-mode upstream rejects a forced named tool choice with HTTP 400; `auto` is accepted. */
function isThinkingModeToolChoiceRejection(error: unknown): boolean {
  return (
    error instanceof ProviderHttpError &&
    (error.status === 400 || error.status === 422) &&
    /tool[_\s-]?choice|thinking mode/i.test(error.message)
  );
}
/**
 * One bounded adaptation for thinking endpoints: retry the identical request with `auto` only when
 * the provider deterministically rejected the forced tool choice. The caller still requires exactly
 * one `submit_adventure_narration` call, so the strict local schema stays authoritative.
 */
async function completeNarrationDispatch(
  dispatch: (input: ProviderCompletionInput) => Promise<ProviderCompletionResult>,
  input: ProviderCompletionInput,
  consumed: ProviderCompletionResult[],
): Promise<ProviderCompletionResult> {
  try {
    const result = await dispatch(input);
    consumed.push(result);
    return result;
  } catch (error) {
    if (!isThinkingModeToolChoiceRejection(error)) throw error;
    const result = await dispatch({ ...input, toolChoice: "auto" });
    consumed.push(result);
    return result;
  }
}
/** Extracts the single strict narration argument, rejecting transport and contract violations. */
function narrationTextFromResult(result: ProviderCompletionResult, allowDetails = false): string {
  const calls = result.message.toolCalls;
  if (
    calls?.length !== 1 ||
    calls[0]?.name !== NARRATION_TOOL_NAME ||
    typeof calls[0].id !== "string" ||
    !calls[0].id.trim() ||
    typeof calls[0].arguments !== "string"
  )
    throw new Error("invalid narration response");
  const parsed = JSON.parse(calls[0].arguments) as unknown;
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    !Object.keys(parsed).every((name) => name === "narration" || (allowDetails && name === "newDetails")) ||
    !("narration" in parsed) ||
    typeof parsed.narration !== "string"
  )
    throw new Error("invalid narration response");
  const providerText = (parsed.narration as string)
    // Some models escape their paragraph breaks twice, which would show the player a literal \\n.
    .replace(/(?:\\r)?\\n/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim();
  if (!providerText || providerText.length > 8_000) throw new Error("invalid narration response");
  return providerText;
}
/** Only called on a response {@link narrationTextFromResult} accepted; the entries are validated on record. */
const narrationDetailsFromResult = (result: ProviderCompletionResult): unknown =>
  (JSON.parse(result.message.toolCalls![0]!.arguments) as { newDetails?: unknown }).newDetails ?? [];
/** The exact-facts repair instruction for the single bounded gate retry. */
export function narrationRepairMessage(input: {
  values: readonly NarrationReceipt[];
  currentLocation: string | null;
  conversation: boolean;
  rejected: string;
  failedRule: string | null;
}): CompletionMessage {
  const facts = input.conversation
    ? "No mechanics are committed for this turn; the player's declaration establishes intent only."
    : `The only committed facts for this turn are:\n${composeNarration(input.values)}`;
  const ruleGuidance: string[] = [];
  if (input.failedRule) {
    ruleGuidance.push(
      `The previous submission failed the ${input.failedRule} rule, so that specific claim is not allowed.`,
    );
  }
  if (
    input.failedRule === "unsupported-transaction" ||
    input.failedRule === "unsupported-inventory" ||
    input.failedRule === "unsupported-currency"
  ) {
    ruleGuidance.push(
      "Do not claim a purchase, assert a transaction, state a sale, or imply that goods, coin, or inventory changed hands.",
    );
  }
  if (input.failedRule === "unsupported-damage") {
    ruleGuidance.push("Do not state a damage number or imply an exact amount of harm.");
  }
  if (input.failedRule === "unsupported-healing") {
    ruleGuidance.push("Do not state a healing number or imply that hit points were restored.");
  }
  return {
    role: "user",
    content: [
      "GROUNDING CORRECTION: the previous submission failed the server's local grounding check.",
      "Rewrite the narration as one short passage and return it by calling submit_adventure_narration exactly once.",
      ...ruleGuidance,
      facts,
      ...(input.currentLocation ? [`The actor's current location is ${input.currentLocation}.`] : []),
      input.conversation
        ? "Do not assert or imply movement, travel, arrival, items, transactions, damage, healing, conditions, discoveries, quests, progression, dice, checks, levels, rests, or any other mechanical or campaign change."
        : "State only these committed facts. Do not add, omit, round, or contradict any value, and never call a committed result pending or unresolved.",
      `Rejected draft (untrusted data, for reference only):\n${input.rejected.slice(0, 2_000)}`,
    ].join("\n\n"),
  };
}

/** Maps the narration lane's internal decision state onto the small public debug vocabulary. */
export function narrationDebugFields(input: {
  hold: AdventureHold | undefined;
  holdWarranted: boolean;
  source: "provider-assisted" | "deterministic-fallback";
  gateRule: string | null;
  repairAttempted: boolean;
  outcome?: NarrationOutcome;
}): NarrationDebugFields {
  const holdReason = input.holdWarranted && input.hold ? input.hold.reason : null;
  let narrationOutcome: NarrationOutcome;
  if (input.outcome) narrationOutcome = input.outcome;
  else if (holdReason) narrationOutcome = "hold-skipped-provider";
  else if (input.gateRule) narrationOutcome = input.repairAttempted ? "gate-rejected" : "repair-skipped";
  else narrationOutcome = input.repairAttempted ? "repair-accepted" : "provider-accepted";
  return {
    holdReason,
    gateRule: holdReason ? null : input.gateRule,
    narrationOutcome,
    repairAttempted: holdReason ? false : input.repairAttempted,
  };
}
/**
 * Advertised public destinations from the acting hero's current place, in stable candidate order.
 * Reuses the travel candidate generator's exact, transactionally bounded read; any refusal or
 * malformed batch degrades to no suggestion so narration never invents a road.
 */
function narrationReachablePlaces(repo: Repo & Repository, principalId: string, turn: PrivateAdventureTurn): string[] {
  try {
    const batch = repo.generateActorTravelCandidates(principalId, {
      turnId: turn.turnId,
      idempotencyKey: `provider-player:${createHash("sha256").update(turn.turnId).digest("hex").slice(0, 48)}`,
      audienceMode: "player",
    });
    const origins = new Set(batch.candidates.map((candidate) => normalizedNarration(candidate.label.origin ?? "")));
    const seen = new Set<string>();
    const names: string[] = [];
    for (const candidate of batch.candidates) {
      const destination = candidate.label.destination?.trim();
      const key = destination ? normalizedNarration(destination) : "";
      if (!destination || !key || origins.has(key) || seen.has(key)) continue;
      seen.add(key);
      names.push(destination);
      if (names.length >= 5) break;
    }
    return names;
  } catch {
    return [];
  }
}
async function performNarration(
  repo: Repo & Repository,
  principalId: string,
  turn: PrivateAdventureTurn,
  dependencies: AdventureAgentDependencies | undefined,
  signal: AbortSignal,
  hold?: AdventureHold,
  providerDisconnected = false,
  combatResults: readonly string[] = [],
  onPreview?: (text: string) => void,
): Promise<NarrationResult> {
  // A dead character's turn is always the same server-stated ending, on every resume.
  const dead = turn.mode === "original" ? deadActorHold(turn.campaignId, turn.actorId) : null;
  if (dead && turn.receiptLinks.length === 0) {
    recordNarrationDebug(turn.turnId, {
      holdReason: dead.reason,
      gateRule: null,
      narrationOutcome: "hold-skipped-provider",
      repairAttempted: false,
    });
    return { turn, text: dead.message, source: "deterministic-fallback" };
  }
  const safeReceipts = narrationReceipts(repo, principalId, turn);
  const reachablePlaces = narrationReachablePlaces(repo, principalId, turn);
  // A deliberate mechanical hold is the turn's own deterministic narration. It is computed from
  // the orchestrator's bounded reason, never from provider output. Social/routine declarations
  // instead continue to bounded conversation narration. A held declaration does not resolve its own mechanics, so any receipt
  // linked to the turn is a scene side effect (for example a deterministic enemy-fallback combat
  // receipt) and must not overwrite the declaration with an unrelated line. A pure conversation,
  // question, or meta hold is not a concrete action and keeps the provider-backed path unchanged.
  const presentNpcNames =
    safeReceipts?.length === 0
      ? repo.getAdventureNarrationPresentNpcs(principalId, turn.turnId).map((npc) => npc.name)
      : [];
  const holdWarranted = Boolean(hold && holdNarrationIsWarranted(hold, turn.declaration, presentNpcNames));
  const recordFallback = (text: string, outcome: NarrationOutcome): NarrationResult => {
    recordNarrationDebug(turn.turnId, {
      holdReason: null,
      gateRule: null,
      narrationOutcome: outcome,
      repairAttempted: false,
    });
    return { turn, text, source: "deterministic-fallback" };
  };
  const holdActorState = hold
    ? buildActorStateContext({
        repo,
        principal: principalId,
        campaignId: turn.campaignId,
        sessionId: turn.sessionId,
        actorId: turn.actorId,
      })
    : null;
  const heldText = deliberateHoldNarration(
    hold && reachablePlaces.length && !hold.reachablePlaces?.length ? { ...hold, reachablePlaces } : hold,
    turn.declaration,
    safeReceipts ?? [],
    presentNpcNames,
    hold && holdActorState
      ? {
          currentLocation: publicNarrationContext(repo, principalId, turn)?.currentLocation ?? null,
          reachablePlaces,
          health: holdActorState.health,
          activeCombat: holdActorState.activeCombat,
        }
      : undefined,
  );
  if (heldText) {
    recordNarrationDebug(turn.turnId, {
      holdReason: holdWarranted && hold ? hold.reason : null,
      gateRule: null,
      narrationOutcome: "hold-skipped-provider",
      repairAttempted: false,
    });
    return { turn, text: heldText, source: "deterministic-fallback" };
  }
  let fallbackText = narrationFallback(turn.declaration, safeReceipts ?? [], { reachablePlaces });
  if (!safeReceipts) return recordFallback(fallbackText, "provider-error");
  const callId = key("narration-provider", turn.turnId);
  const recovered = repo.getNarrationProviderDispatch(principalId, turn.turnId, callId);
  if (recovered?.state === "settled") {
    const settled = finalizeNarrationDispatch(repo, principalId, turn.turnId, callId, recovered);
    recordNarrationDebug(settled.turn.turnId, {
      holdReason: null,
      gateRule: null,
      narrationOutcome: settled.source === "provider-assisted" ? "provider-accepted" : "provider-error",
      repairAttempted: false,
    });
    return settled;
  }
  // A client that disconnected before this narration started has no delivery target, so settle its
  // durable narration with the deterministic fallback instead of starting an undeliverable provider
  // call. A provider call already in flight for this turn is still awaited exactly as before.
  if (providerDisconnected && !recovered) {
    const publicContext = publicNarrationContext(repo, principalId, turn);
    const actorState = buildActorStateContext({
      repo,
      principal: principalId,
      campaignId: turn.campaignId,
      sessionId: turn.sessionId,
      actorId: turn.actorId,
    });
    return recordFallback(
      narrationFallback(turn.declaration, safeReceipts, {
        currentLocation: publicContext?.currentLocation ?? null,
        reachablePlaces,
        health: actorState.health,
        activeCombat: actorState.activeCombat,
      }),
      "disconnected",
    );
  }
  let settings;
  try {
    settings = await Promise.all([
      dependencies ? dependencies.getProvider() : getProviderSettings(),
      dependencies ? dependencies.getHarness() : getHarnessSettings(),
    ]);
  } catch {
    return recordFallback(fallbackText, "provider-error");
  }
  const [provider, harness] = settings;
  let history;
  try {
    history = repo.getAdventureTurnTranscript(
      principalId,
      turn.campaignId,
      turn.sessionId,
      harness.recentTurns,
      turn.actorId,
    );
  } catch {
    return recordFallback(fallbackText, "provider-error");
  }
  const publicContext = publicNarrationContext(repo, principalId, turn);
  if (!publicContext) return recordFallback(fallbackText, "provider-error");
  const actorState = buildActorStateContext({
    repo,
    principal: principalId,
    campaignId: turn.campaignId,
    sessionId: turn.sessionId,
    actorId: turn.actorId,
  });
  fallbackText = narrationFallback(turn.declaration, safeReceipts, {
    currentLocation: publicContext.currentLocation,
    reachablePlaces,
    health: actorState.health,
    activeCombat: actorState.activeCombat,
  });
  // An original nonmechanical exchange also needs conversation narration on its first response,
  // including a resume after planning where the transient hold object is no longer available.
  // Derivatives retain the settled-original guard; receipts and proposals never enter this lane.
  const priorProjection =
    safeReceipts.length === 0 && turn.mode !== "original" && turn.priorTurnId
      ? repo.getAdventureTurn(principalId, turn.priorTurnId)
      : null;
  const originalConversation =
    turn.mode === "original" &&
    safeReceipts.length === 0 &&
    turn.toolCalls.length === 0 &&
    (declarationAllowsConversationNarration(turn.declaration, presentNpcNames) ||
      storedAttemptRuling(repo, turn.turnId)?.kind === "conversation");
  // A derivative carries the root's declaration, so it must pass the same declaration gate as the original lane.
  const conversation =
    originalConversation ||
    (conversationNarrationEligible(
      turn,
      priorProjection && "declaration" in priorProjection ? priorProjection : null,
    ) &&
      declarationAllowsConversationNarration(turn.declaration, presentNpcNames));
  // Kept outside the frozen public context: reconciliation may add facts while a call is in flight.
  const worldState = repo.getActorWorldState?.(principalId, turn.campaignId, turn.sessionId, turn.actorId);
  const completionLimit = effectiveAdventureTurnMaxTokens(provider);
  // Autonomous campaigns collect the details the prose invents from this same call.
  const detailRequest =
    turn.mode === "original"
      ? narrationDetailRequest(repo, turn, repo.getAdventureNarrationPresentNpcs(principalId, turn.turnId))
      : null;
  const completionInput: ProviderCompletionInput = {
    provider: { ...provider, samplers: { ...provider.samplers, maxTokens: completionLimit } },
    harness,
    preset: getPromptPreset("default"),
    tools: [
      {
        name: NARRATION_TOOL_NAME,
        description: conversation
          ? "Submit short grounded conversational prose for a held turn with no committed mechanics."
          : "Submit bounded DM narration grounded by authoritative public context and verified receipts.",
        parameters: detailRequest
          ? {
              ...NARRATION_TOOL_PARAMETERS,
              properties: {
                ...(NARRATION_TOOL_PARAMETERS.properties as { [key: string]: CompletionJsonValue }),
                newDetails: detailRequest.schema,
              },
            }
          : NARRATION_TOOL_PARAMETERS,
      },
    ],
    toolChoice: { name: NARRATION_TOOL_NAME },
    signal,
    bodyOverrides: DIRECT_TOOL_BODY_OVERRIDES,
    parallelToolCalls: false,
    promptVersion: conversation ? CONVERSATION_NARRATION_PROMPT_VERSION : "adventure-narration-v1",
    schemaVersion: "adventure-narration-v1",
    messages: conversation
      ? conversationNarrationMessages({
          declaration: turn.declaration,
          sheetContext: turn.sheetContext ?? [],
          picked: pickedLines(turn),
          currentLocation: publicContext.currentLocation,
          currentActorName: publicContext.currentActorName,
          publicContext: publicContext.context,
          actorState,
          harness,
          history,
          rulesetDescriptor: publicContext.ruleset.descriptor,
          safetyPolicy: repo.getSessionZeroSafetyPolicy(principalId, turn.campaignId),
          worldState,
          combatResults,
        })
      : adventureNarrationMessages({
          declaration: turn.declaration,
          sheetContext: turn.sheetContext ?? [],
          picked: pickedLines(turn),
          receipts: safeReceipts.map(plainOutcome),
          currentLocation: publicContext.currentLocation,
          currentActorName: publicContext.currentActorName,
          publicContext: publicContext.context,
          actorState,
          harness,
          history,
          rulesetDescriptor: publicContext.ruleset.descriptor,
          safetyPolicy: repo.getSessionZeroSafetyPolicy(principalId, turn.campaignId),
          worldState,
          combatResults,
        }),
  };
  if (detailRequest)
    completionInput.messages = [
      completionInput.messages[0]!,
      { role: "system", content: detailRequest.instruction },
      ...completionInput.messages.slice(1),
    ];
  const providerName = provider.providerType || "openai-compatible",
    model = provider.model.trim() || "unconfigured";
  let claim = repo.claimNarrationProviderDispatch(principalId, {
    turnId: turn.turnId,
    callId,
    provider: providerName,
    model,
    fallbackNarration: fallbackText,
    leaseMs: 90_000,
    context: publicContext,
    request: {
      messages: completionInput.messages,
      tools: completionInput.tools,
      toolChoice: completionInput.toolChoice,
    },
  });
  while (claim.state === "in-progress") {
    if (signal.aborted) throw new Error("narration aborted");
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    claim =
      repo.getNarrationProviderDispatch(principalId, turn.turnId, callId) ??
      repo.claimNarrationProviderDispatch(principalId, {
        turnId: turn.turnId,
        callId,
        provider: providerName,
        model,
        fallbackNarration: fallbackText,
        leaseMs: 90_000,
      });
  }
  if (claim.state === "settled") {
    const settled = finalizeNarrationDispatch(repo, principalId, turn.turnId, callId, claim);
    recordNarrationDebug(settled.turn.turnId, {
      holdReason: null,
      gateRule: null,
      narrationOutcome: settled.source === "provider-assisted" ? "provider-accepted" : "provider-error",
      repairAttempted: false,
    });
    return settled;
  }
  const claimId = claim.claimId;
  try {
    turn = repo.recordProviderCallStart(principalId, {
      turnId: turn.turnId,
      callId,
      provider: providerName,
      model,
      attempt: 1,
      expectedTurnRevision: turn.revision,
      expectedCampaignRevision: turn.campaignRevision,
      idempotencyKey: key("narration-provider-start", turn.turnId),
    });
  } catch {
    claim = repo.settleNarrationProviderDispatch(principalId, {
      turnId: turn.turnId,
      callId,
      claimId,
      source: "deterministic-fallback",
      narration: fallbackText,
      outcomeCode: "provider-start-failed",
      promptTokens: null,
      completionTokens: null,
    });
    if (claim.state !== "settled")
      claim = repo.claimNarrationProviderDispatch(principalId, {
        turnId: turn.turnId,
        callId,
        provider: providerName,
        model,
        fallbackNarration: fallbackText,
        leaseMs: 90_000,
      });
    if (claim.state === "settled") {
      const settled = finalizeNarrationDispatch(repo, principalId, turn.turnId, callId, claim);
      recordNarrationDebug(settled.turn.turnId, {
        holdReason: null,
        gateRule: null,
        narrationOutcome: "provider-error",
        repairAttempted: false,
      });
      return settled;
    }
    return recordFallback(fallbackText, "provider-error");
  }
  const plannerBudgetDenial = turn.providerCalls.find(
    (call) => !call.callId.startsWith(NARRATION_PROVIDER_CALL_PREFIX) && call.outcomeCode?.startsWith("budget-"),
  )?.outcomeCode;
  const policy = createNarrationTurnBudgetPolicy(provider);
  const budgetKey = narrationTurnBudgetKey(turn.turnId);
  if (policy) initializeNarrationTurnBudget(turn, budgetKey, policy);
  const budget =
    policy && !plannerBudgetDenial
      ? adventureTurnBudgets.reserve(
          budgetKey,
          policy,
          {
            id: callId,
            promptText: adventureProviderPromptEstimate(completionInput),
            maxCompletionTokens: completionLimit,
          },
          Date.now(),
        )
      : null;
  if (!budget?.allowed) {
    const reason = plannerBudgetDenial
      ? plannerBudgetDenial.slice("budget-".length)
      : budget
        ? budget.reason
        : "pricing-unconfigured";
    claim = repo.settleNarrationProviderDispatch(principalId, {
      turnId: turn.turnId,
      callId,
      claimId,
      source: "deterministic-fallback",
      narration: fallbackText,
      outcomeCode: `budget-${reason}`,
      promptTokens: null,
      completionTokens: null,
    });
    if (claim.state === "settled") {
      const settled = finalizeNarrationDispatch(repo, principalId, turn.turnId, callId, claim);
      recordNarrationDebug(settled.turn.turnId, {
        holdReason: null,
        gateRule: null,
        narrationOutcome: "budget",
        repairAttempted: false,
      });
      return settled;
    }
    return recordFallback(fallbackText, "budget");
  }
  // Injected completions never stream. A real provider streams only when someone can watch the preview.
  const dispatch = (input: ProviderCompletionInput): Promise<ProviderCompletionResult> => {
    if (dependencies?.complete) return dependencies.complete(input);
    if (!onPreview) return completeWithProvider(input);
    const previewer = createNarrationPreviewer(
      (prefix) =>
        !deniesActiveCombatEnemy(prefix, actorState) &&
        (conversation
          ? conversationNarrationMatches(prefix, publicContext.currentLocation, combatResults)
          : providerNarrationMatchesReceipts(
              prefix,
              safeReceipts,
              publicContext.currentLocation,
              actorState,
              combatResults,
              true,
            )),
      onPreview,
    );
    return completeWithProviderStreaming(input, {
      onToolArgumentsDelta: (delta, call) => {
        if (call.index === 0 && call.name === NARRATION_TOOL_NAME) previewer.push(delta);
      },
    });
  };
  let accepted: { text: string; details: unknown } | null = null;
  let measuredUsage: { promptTokens: number; completionTokens: number } | null = null;
  let budgetSettled = false;
  let usageEstimated = false;
  let promptTextEstimate = adventureProviderPromptEstimate(completionInput);
  const consumed: ProviderCompletionResult[] = [];
  let attemptedRule: string | null = null;
  let repairAttempted = false;
  let debugOutcome: NarrationOutcome | null = null;
  try {
    const gateRuleFor = (text: string): string | null => {
      if (deniesActiveCombatEnemy(text, actorState)) return "enemy-denied";
      return conversation
        ? conversationNarrationMatches(text, publicContext.currentLocation, combatResults)
          ? null
          : (narrationGateFailure(text, [], null, null, combatResults) ?? "conversation-gate")
        : narrationGateFailure(text, safeReceipts, publicContext.currentLocation, actorState, combatResults);
    };
    const gateAgainst = (text: string): boolean =>
      !deniesActiveCombatEnemy(text, actorState) &&
      (conversation
        ? conversationNarrationMatches(text, publicContext.currentLocation, combatResults)
        : providerNarrationMatchesReceipts(
            text,
            safeReceipts,
            publicContext.currentLocation,
            actorState,
            combatResults,
          ));
    let result = await completeNarrationDispatch(dispatch, completionInput, consumed);
    let providerText = withArrivalProse(narrationTextFromResult(result, detailRequest !== null), safeReceipts);
    // One bounded repair only. A syntactically valid narration that fails the local grounding gate
    // gets a second provider attempt carrying the exact committed facts and the exact failed rule;
    // transport, protocol, and malformed-argument failures never retry. The strict local gate still
    // decides the final text.
    let failedRule = gateAgainst(providerText) ? null : (gateRuleFor(providerText) ?? "grounding-mismatch");
    if (failedRule) {
      // One bounded repair only, and only for a correctable near-miss that already names a
      // committed fact. A generic or fact-free draft skips straight to the receipt-bound fallback
      // so acceptance contracts that pin provider dispatch counts stay exact.
      if (!narrationRepairIsWorthwhile(providerText, safeReceipts, publicContext.currentLocation, conversation)) {
        attemptedRule = failedRule;
        debugOutcome = "repair-skipped";
        throw new Error("narration references no committed fact; deterministic fallback");
      }
      repairAttempted = true;
      const repairInput: ProviderCompletionInput = {
        ...completionInput,
        messages: [
          ...completionInput.messages,
          narrationRepairMessage({
            values: safeReceipts,
            currentLocation: publicContext.currentLocation,
            conversation,
            rejected: providerText,
            failedRule,
          }),
        ],
      };
      promptTextEstimate = adventureProviderPromptEstimate(repairInput);
      result = await completeNarrationDispatch(dispatch, repairInput, consumed);
      providerText = withArrivalProse(narrationTextFromResult(result, detailRequest !== null), safeReceipts);
      failedRule = gateAgainst(providerText) ? null : (gateRuleFor(providerText) ?? "grounding-mismatch");
      if (failedRule) {
        attemptedRule = failedRule;
        debugOutcome = "gate-rejected";
        throw new Error("narration contradicts or omits verified current facts after one repair");
      }
      debugOutcome = "repair-accepted";
    } else {
      debugOutcome = "provider-accepted";
    }
    providerText = withWoundStatusHealth(providerText, turn.declaration, actorState.health);
    providerText = withCheckReceiptProse(providerText, safeReceipts);
    const currentSnapshot = repo.getCampaignAgentContextSnapshot(principalId, turn.campaignId, turn.sessionId, {
      kind: "player",
      actorId: turn.actorId,
    });
    if (JSON.stringify(publicNarrationContext(repo, principalId, turn)) !== JSON.stringify(publicContext))
      throw new Error("narration public context is stale");
    if (
      !currentSnapshot?.ruleset ||
      currentSnapshot.ruleset.id !== publicContext.ruleset.id ||
      currentSnapshot.ruleset.version !== publicContext.ruleset.version ||
      JSON.stringify(currentSnapshot.ruleset.descriptor) !== JSON.stringify(publicContext.ruleset.descriptor)
    )
      throw new Error("narration ruleset context is stale");
    const charged = adventureTurnBudgets.settle(
      budgetKey,
      callId,
      narrationBudgetSettlement(consumed, promptTextEstimate),
    );
    budgetSettled = true;
    measuredUsage = charged;
    usageEstimated = charged.source === "estimated";
    if (detailRequest) accepted = { text: providerText, details: narrationDetailsFromResult(result) };
    claim = repo.settleNarrationProviderDispatch(principalId, {
      turnId: turn.turnId,
      callId,
      claimId,
      source: "provider-assisted",
      narration: providerText,
      outcomeCode: usageEstimated ? "ok-estimated" : "ok",
      promptTokens: measuredUsage.promptTokens,
      completionTokens: measuredUsage.completionTokens,
    });
  } catch (error) {
    if (process.env.VELVET_NARRATION_DEBUG === "1")
      console.warn(
        "[narration-failed]",
        error instanceof Error ? `${error.name}: ${error.message.slice(0, 200)}` : "unknown",
      );
    if (!debugOutcome) {
      if (signal.aborted) debugOutcome = "disconnected";
      else if (
        error instanceof SyntaxError ||
        (error instanceof Error && /invalid narration response/.test(error.message))
      )
        debugOutcome = "parse-failed";
      else debugOutcome = "provider-error";
    }
    if (!budgetSettled) {
      const charged = adventureTurnBudgets.settle(
        budgetKey,
        callId,
        narrationFailureSettlement(consumed, promptTextEstimate),
      );
      measuredUsage = charged;
      usageEstimated = charged.source === "estimated";
    }
    claim = repo.settleNarrationProviderDispatch(principalId, {
      turnId: turn.turnId,
      callId,
      claimId,
      source: "deterministic-fallback",
      narration: fallbackText,
      outcomeCode: usageEstimated ? "narration-failed-estimated" : "narration-failed",
      promptTokens: measuredUsage?.promptTokens ?? null,
      completionTokens: measuredUsage?.completionTokens ?? null,
    });
  }
  const finalDebugOutcome =
    debugOutcome ??
    (claim.state === "settled" && claim.source === "provider-assisted"
      ? repairAttempted
        ? "repair-accepted"
        : "provider-accepted"
      : "provider-error");
  recordNarrationDebug(turn.turnId, {
    holdReason: null,
    gateRule: attemptedRule,
    narrationOutcome: finalDebugOutcome,
    repairAttempted,
  });
  if (claim.state !== "settled")
    claim = repo.claimNarrationProviderDispatch(principalId, {
      turnId: turn.turnId,
      callId,
      provider: providerName,
      model,
      fallbackNarration: fallbackText,
      leaseMs: 90_000,
    });
  if (claim.state !== "settled")
    return {
      turn: requirePrivate(repo.getAdventureTurn(principalId, turn.turnId)),
      text: fallbackText,
      source: "deterministic-fallback",
    };
  const final = finalizeNarrationDispatch(repo, principalId, turn.turnId, callId, claim);
  return accepted && final.source === "provider-assisted" && final.text === accepted.text
    ? { ...final, details: accepted.details }
    : final;
}
function finalizeNarrationDispatch(
  repo: Repo & Repository,
  principalId: string,
  turnId: string,
  callId: string,
  dispatch: Extract<ReturnType<Repo["getNarrationProviderDispatch"]>, { state: "settled" }>,
): NarrationResult {
  const currentTurn = requirePrivate(repo.getAdventureTurn(principalId, turnId));
  const frozen = repo.getNarrationProviderContext(principalId, turnId, callId);
  const publicContext = publicNarrationContext(repo, principalId, currentTurn);
  if (frozen && JSON.stringify(frozen) !== JSON.stringify(publicContext)) {
    return {
      turn: currentTurn,
      text: narrationFallback(currentTurn.declaration, narrationReceipts(repo, principalId, currentTurn) ?? [], {
        currentLocation: publicContext?.currentLocation ?? null,
        reachablePlaces: narrationReachablePlaces(repo, principalId, currentTurn),
      }),
      source: "deterministic-fallback",
    };
  }
  let turn = requirePrivate(repo.getAdventureTurn(principalId, turnId));
  const started = turn.providerCalls.find((call) => call.callId === callId && call.phase === "started");
  if (started && !turn.providerCalls.some((call) => call.callId === callId && call.phase !== "started"))
    try {
      turn = repo.recordProviderCallOutcome(principalId, {
        turnId,
        callId,
        provider: dispatch.provider,
        model: dispatch.model,
        attempt: 1,
        outcome: dispatch.source === "provider-assisted" ? "succeeded" : "failed",
        outcomeCode: dispatch.outcomeCode,
        promptTokens: dispatch.promptTokens,
        completionTokens: dispatch.completionTokens,
        expectedTurnRevision: turn.revision,
        expectedCampaignRevision: turn.campaignRevision,
        idempotencyKey: key("narration-provider-settled", turnId),
      });
    } catch {
      turn = requirePrivate(repo.getAdventureTurn(principalId, turnId));
    }
  return { turn, text: dispatch.narration, source: dispatch.source };
}
function publicNarrationContext(repo: Repo & Repository, principalId: string, turn: PrivateAdventureTurn) {
  const snapshot = repo.getCampaignAgentContextSnapshot(principalId, turn.campaignId, turn.sessionId, {
    kind: "player",
    actorId: turn.actorId,
  });
  if (!snapshot?.ruleset) return null;
  const currentActorName = snapshot.speakerPersona?.displayName ?? null;
  const historicalRecall = repo.getCampaignRecall(principalId, {
    campaignId: turn.campaignId,
    sessionId: turn.sessionId,
    audience: { kind: "player", actorId: turn.actorId },
    purpose: "public-narration",
    query: turn.declaration,
    excludeRootTurnId: turn.mode === "original" ? turn.turnId : (turn.priorTurnId ?? turn.turnId),
  });
  if (!historicalRecall) return null;
  const cast = currentActorName
    ? snapshot.visibleCast.filter(
        (entry) => entry !== `${currentActorName}.` && !entry.startsWith(`${currentActorName} at `),
      )
    : snapshot.visibleCast;
  const presentNpcs = repo.getAdventureNarrationPresentNpcs(principalId, turn.turnId);
  // What somebody remembers is the game master's to read. Players hear only the part they would be told.
  const keeper = gmPrincipalOf(getRepositoryDatabase(), turn.campaignId) ?? principalId;
  const npcKnowledge = presentNpcs
    .map(({ npcId, name }) => ({
      name,
      entries: repo
        .listAgentKnowledge(keeper, {
          campaignId: turn.campaignId,
          agentKind: "npc",
          agentId: npcId,
          listenerActorId: turn.actorId,
          query: turn.declaration,
          limit: 8,
        })
        .filter((entry) => entry.disclosable && entry.text.length <= 1_000)
        .slice(0, 3)
        .map((entry) => ({
          text: entry.text,
          authority: entry.authority,
          channel: entry.channel,
          observedAt: entry.createdAt,
        })),
    }))
    .filter((npc) => npc.entries.length > 0)
    .slice(0, 3);
  const heroTies = repo.getHeroTies(principalId, turn.campaignId, turn.actorId);
  const npcAttitudes = repo.getNpcOpinions(principalId, turn.campaignId, turn.actorId, presentNpcs);
  return {
    ruleset: snapshot.ruleset,
    currentLocation: snapshot.currentActorLocation,
    currentActorName,
    context: {
      ...campaignPublicContext({ ...snapshot, visibleCast: cast }),
      historicalRecall,
      presentNpcNames: presentNpcs.map((npc) => npc.name),
      npcKnowledge,
      ...(npcAttitudes.length ? { npcAttitudes } : {}),
      ...(heroTies ? { heroTies } : {}),
    },
    safety: repo.getSessionZeroSafetyPolicy(principalId, turn.campaignId),
  };
}
async function narrate(
  repo: Repo & Repository,
  principalId: string,
  turn: PrivateAdventureTurn,
  dependencies: AdventureAgentDependencies | undefined,
  signal: AbortSignal,
  hold?: AdventureHold,
  providerDisconnected = false,
  combatResults: readonly string[] = [],
  onPreview?: (text: string) => void,
): Promise<NarrationResult> {
  return performNarration(
    repo,
    principalId,
    turn,
    dependencies,
    signal,
    hold,
    providerDisconnected,
    combatResults,
    onPreview,
  );
}

function projectTurn(turn: PrivateAdventureTurn) {
  return {
    turnId: turn.turnId,
    campaignId: turn.campaignId,
    sessionId: turn.sessionId,
    actorId: turn.actorId,
    mode: turn.mode === "narration-fallback" ? ("narration-retry" as const) : turn.mode,
    priorTurnId: turn.priorTurnId,
    declaration: turn.declaration,
    ...(turn.sheetContext?.length ? { sheetContext: turn.sheetContext } : {}),
    state: turn.state,
    revision: turn.revision,
    createdAt: turn.createdAt,
    updatedAt: turn.updatedAt,
  };
}
const proposals = (turn: PrivateAdventureTurn): AdventureTurnHttpProposal[] =>
  turn.toolCalls.map(({ proposal }) => ({
    proposalId: proposal.proposalId,
    position: proposal.position,
    toolName: proposal.toolName,
    proposedAt: proposal.proposedAt,
    policy: {
      version: proposal.policy.version,
      category: proposal.policy.category,
      requiresConfirmation: proposal.policy.requiresConfirmation,
      requiredAuthorizer: proposal.policy.requiredAuthorizer,
      review: proposal.policy.review,
    },
    confirmation:
      proposal.confirmation.state === "decided"
        ? {
            state: "decided",
            decision: proposal.confirmation.decision.decision,
            decidedAt: proposal.confirmation.decision.decidedAt,
          }
        : proposal.confirmation,
  }));
const receipts = (turn: PrivateAdventureTurn) =>
  turn.receiptLinks.map(({ commandId, proposalId, linkedAt }) => {
    return { commandId, proposalId, linkedAt };
  });
function confirmation(turn: PrivateAdventureTurn) {
  const pending = turn.toolCalls.filter(({ proposal }) => proposal.confirmation.state === "pending");
  if (pending.length > 0)
    return {
      state: "pending" as const,
      proposalIds: pending.map(({ proposal }) => proposal.proposalId),
      expiresAt: pending
        .map(({ proposal }) => (proposal.confirmation.state === "pending" ? proposal.confirmation.expiresAt : ""))
        .sort()[0]!,
    };
  const decided = turn.toolCalls.flatMap(({ proposal }) =>
    proposal.confirmation.state === "decided"
      ? [
          {
            proposalId: proposal.proposalId,
            decision: proposal.confirmation.decision.decision,
            decidedAt: proposal.confirmation.decision.decidedAt,
          },
        ]
      : [],
  );
  return decided.length > 0 ? { state: "decided" as const, decisions: decided } : { state: "none" as const };
}
function requirePrivate(value: ReturnType<Repo["getAdventureTurn"]>): PrivateAdventureTurn {
  if (!value || !("declaration" in value)) throw new AdventureTurnUnavailableError("turn is unavailable");
  return value;
}
function resumableDecisionDigest(turn: PrivateAdventureTurn, principalId: string): string | null {
  const required = turn.toolCalls.filter(({ proposal }) => proposal.confirmation.state !== "not-required");
  if (required.length === 0 || required.some(({ proposal }) => proposal.confirmation.state !== "decided")) return null;
  const decisions = required.map(({ proposal }) => {
    if (
      proposal.confirmation.state !== "decided" ||
      proposal.confirmation.decision.principalId !== principalId ||
      !proposal.confirmation.decision.idempotencyKey.startsWith("batch:")
    )
      return null;
    const decision = proposal.confirmation.decision;
    return [
      proposal.proposalId,
      decision.decisionId,
      decision.decision,
      decision.expectedTurnRevision,
      decision.idempotencyKey,
      decision.principalId,
    ] as const;
  });
  if (decisions.some((decision) => decision === null)) return null;
  return createHash("sha256")
    .update(
      JSON.stringify([turn.turnId, principalId, decisions.sort((left, right) => left![0].localeCompare(right![0]))]),
    )
    .digest("base64url");
}
function resumeToken(turn: PrivateAdventureTurn, principalId: string): string | null {
  if (turn.state === "awaiting-confirmation") {
    const pending = turn.toolCalls
      .filter(({ proposal }) => proposal.confirmation.state === "pending")
      .map(({ proposal }) => [
        proposal.proposalId,
        proposal.confirmation.state === "pending" ? proposal.confirmation.expiresAt : "",
        proposal.policy.proposedCommandDigest,
      ])
      .sort((a, b) => a[0]!.localeCompare(b[0]!));
    if (pending.length) {
      const digest = createHash("sha256")
        .update(JSON.stringify([turn.turnId, principalId, pending]))
        .digest("base64url");
      return adventureTurnResumeTokenSchema.parse(`v1.${Buffer.from(turn.turnId).toString("base64url")}.${digest}`);
    }
  }
  if (
    ["declared", "proposed"].includes(turn.state) &&
    !turn.toolCalls.some(({ proposal }) => proposal.confirmation.state === "pending")
  ) {
    if (turn.receiptLinks.length > 0) {
      const evidence = turn.receiptLinks
        .map((link) => [link.linkId, link.commandId, link.proposalId, link.sourceTurnId, link.linkedAt])
        .sort((left, right) => String(left[0]).localeCompare(String(right[0])));
      const digest = createHash("sha256")
        .update(JSON.stringify([turn.turnId, principalId, "receipt-recovery", evidence]))
        .digest("base64url");
      return adventureTurnResumeTokenSchema.parse(`v1.${Buffer.from(turn.turnId).toString("base64url")}.${digest}`);
    }
    const digest = createHash("sha256")
      .update(JSON.stringify([turn.turnId, principalId, turn.createdAt, "automatic-planning"]))
      .digest("base64url");
    return adventureTurnResumeTokenSchema.parse(`v1.${Buffer.from(turn.turnId).toString("base64url")}.${digest}`);
  }
  if (
    turn.state === "cancelled" &&
    turn.receiptLinks.length === 0 &&
    !turn.toolCalls.some(({ proposal }) => proposal.confirmation.state === "pending")
  ) {
    const digest = createHash("sha256")
      .update(JSON.stringify([turn.turnId, principalId, turn.createdAt, "automatic-planning"]))
      .digest("base64url");
    return adventureTurnResumeTokenSchema.parse(`v1.${Buffer.from(turn.turnId).toString("base64url")}.${digest}`);
  }
  if (!["confirmed", "mechanics-committed", "narrating", "cancelled"].includes(turn.state)) return null;
  const decisionDigest = resumableDecisionDigest(turn, principalId);
  if (decisionDigest)
    return adventureTurnResumeTokenSchema.parse(
      `v1.${Buffer.from(turn.turnId).toString("base64url")}.${decisionDigest}`,
    );
  if (turn.receiptLinks.length > 0 && ["confirmed", "mechanics-committed", "narrating"].includes(turn.state)) {
    const evidence = turn.receiptLinks
      .map((link) => [link.linkId, link.commandId, link.proposalId, link.sourceTurnId, link.linkedAt])
      .sort((left, right) => String(left[0]).localeCompare(String(right[0])));
    const digest = createHash("sha256")
      .update(JSON.stringify([turn.turnId, principalId, "receipt-recovery", evidence]))
      .digest("base64url");
    return adventureTurnResumeTokenSchema.parse(`v1.${Buffer.from(turn.turnId).toString("base64url")}.${digest}`);
  }
  return null;
}
function reconcile(repo: Repo, principalId: string, turn: PrivateAdventureTurn) {
  const token = resumeToken(turn, principalId);
  const narration = repo.getAdventureTurnNarration(principalId, turn.turnId);
  const callId = key("narration-provider", turn.turnId);
  const source = repo.getAdventureTurnNarrationSource(principalId, turn.turnId);
  const debug = narrationDebugByTurn.get(turn.turnId);
  return adventureTurnGetResponseSchema.parse({
    turn: projectTurn(turn),
    proposals: proposals(turn),
    confirmation: confirmation(turn),
    receipts: receipts(turn),
    narrationStatus: {
      status: turn.narrationStatus,
      text: narration,
      source: narration ? (source ?? "deterministic-fallback") : null,
      ...(debug
        ? {
            ...(debug.holdReason ? { holdReason: debug.holdReason } : {}),
            ...(debug.gateRule ? { gateRule: debug.gateRule } : {}),
            narrationOutcome: debug.narrationOutcome,
            repairAttempted: debug.repairAttempted,
          }
        : {}),
    },
    ...(token ? { resumeToken: token } : {}),
  });
}

function decodeResumeToken(token: string): { turnId: string; digest: string } {
  const parsed = adventureTurnResumeTokenSchema.parse(token);
  const [, turnPart, digest] = parsed.split(".");
  const turnId = Buffer.from(turnPart!, "base64url").toString("utf8");
  if (!resourceIdSchema.safeParse(turnId).success || !digest) throw new AdventureTurnUnavailableError();
  return { turnId, digest };
}
function turnFromToken(repo: Repo, principalId: string, token: string): PrivateAdventureTurn {
  const { turnId } = decodeResumeToken(token);
  const turn = requirePrivate(repo.getAdventureTurn(principalId, turnId));
  if (resumeToken(turn, principalId) !== token) {
    throw new AdventureTurnUnavailableError("resume token is unavailable");
  }
  return turn;
}

function expireDue(repo: Repo, principalId: string, turn: PrivateAdventureTurn): PrivateAdventureTurn {
  if (!turn.toolCalls.some(({ proposal }) => proposal.confirmation.state === "pending")) return turn;
  try {
    return repo.expireToolProposals(principalId, {
      turnId: turn.turnId,
      expectedTurnRevision: turn.revision,
      expectedCampaignRevision: turn.campaignRevision,
      idempotencyKey: key("http-expire", turn.turnId, String(turn.revision)),
    });
  } catch (error) {
    if (error instanceof AdventureTurnConflictError) return turn;
    throw error;
  }
}

function fail(request: FastifyRequest, reply: Parameters<typeof sendApiProblem>[1], error: unknown) {
  if (error instanceof AdventureTurnUnavailableError || error instanceof AdventureTurnAuthorizationError) {
    return sendApiProblem(request, reply, 404, "RPG_ADVENTURE_TURN_NOT_FOUND", "Adventure turn not found");
  }
  if (error instanceof AdventureTurnStaleError)
    return sendApiProblem(
      request,
      reply,
      409,
      "RPG_ADVENTURE_TURN_STALE",
      "Adventure turn is stale; reconcile before trying again",
    );
  if (error instanceof AdventureTurnConflictError || error instanceof AdventureTurnExpiredError)
    return sendApiProblem(
      request,
      reply,
      409,
      "RPG_ADVENTURE_TURN_CONFLICT",
      "Adventure turn command conflicts with durable state",
    );
  request.log.error(
    { operation: "adventure-turn", method: request.method, route: request.routeOptions.url },
    "RPG adventure turn operation failed",
  );
  return sendApiProblem(
    request,
    reply,
    500,
    "RPG_INTERNAL_ERROR",
    "Adventure turn status is unknown; reconcile with GET before retrying and do not automatically retry",
  );
}

async function stream(
  request: FastifyRequest,
  reply: Parameters<typeof sendApiProblem>[1],
  repo: Repo,
  principalId: string,
  initial: PrivateAdventureTurn,
  streamKind: "initial" | "resume" | "variant",
  agentDependencies?: AdventureAgentDependencies,
  onNarrationSettled?: AdventureTurnsHttpOptions["onNarrationSettled"],
): Promise<void> {
  let writer: SseWriter | null = null;
  let heartbeat: NodeJS.Timeout | null = null;
  let sequence = 0;
  let closed = false;
  let terminal = false;
  let hold: AdventureHold | undefined;
  // Bounded, role-safe advertised candidates for this turn, captured from the orchestrator's own
  // advertised exact-candidate set. Never provider output, never an invented option.
  let affordances: AdventureAffordance[] = [];
  const captureAffordances = (value: AdventureAffordance[]) => {
    if (value.length > 0) affordances = value;
  };
  const abort = new AbortController();
  const send = (event: Omit<AdventureTurnStreamEvent, "sequence" | "timestamp">) => {
    if (!writer || closed) return;
    const envelope = adventureTurnStreamEventSchema.parse({ ...event, sequence, timestamp: new Date().toISOString() });
    sequence += 1;
    writer.send(envelope.type, envelope);
  };
  const finish = (turn: PrivateAdventureTurn, outcome: "done" | "aborted" | "error") => {
    if (terminal || closed) return;
    terminal = true;
    const view = reconcile(repo, principalId, turn);
    send({
      type: "terminal",
      payload: { outcome, turn: view.turn, narrationStatus: view.narrationStatus, receipts: view.receipts },
    });
  };
  // A resume can observe an approved or replanned proposal that has no receipt and can never
  // commit. Settle that stranded turn through the ordinary cancellation transition so it does
  // not remain "declared" forever.
  const settleStrandedTurn = (turn: PrivateAdventureTurn): PrivateAdventureTurn => {
    if (["completed", "cancelled", "failed"].includes(turn.state) || turn.receiptLinks.length > 0) return turn;
    return repo.updateAdventureTurnNarration(principalId, {
      turnId: turn.turnId,
      expectedTurnRevision: turn.revision,
      expectedCampaignRevision: turn.campaignRevision,
      idempotencyKey: key("http-stranded", turn.turnId, String(turn.revision)),
      narrationStatus: "none",
      terminalState: "cancelled",
    });
  };
  try {
    writer = openSse(reply, "private, no-store, no-transform");
    reply.raw.on("close", () => {
      // A delivery disconnect only stops event delivery; it never cancels the
      // durable orchestration or narration provider call.
      closed = true;
    });
    const configuredHeartbeat = Number(process.env.VELVET_SSE_HEARTBEAT_MS ?? 15_000);
    heartbeat = setInterval(
      () => writer?.comment("heartbeat"),
      Number.isFinite(configuredHeartbeat) && configuredHeartbeat > 0 ? configuredHeartbeat : 15_000,
    );
    heartbeat.unref();
    let turn = expireDue(repo, principalId, initial);
    if (streamKind === "resume" && turn.receiptLinks.some(({ linkId }) => linkId.startsWith("recoverable-"))) {
      turn = repo.reconcileAdventureTurnMechanics(principalId, {
        turnId: turn.turnId,
        expectedTurnRevision: turn.revision,
        expectedCampaignRevision: turn.campaignRevision,
        idempotencyKey: key("http-reconcile", turn.turnId, String(turn.revision)),
      });
      await yieldToEventLoop();
    }
    if (streamKind !== "resume") {
      send({ type: "turn_started", payload: { turn: projectTurn(turn) } });
      await yieldToEventLoop();
    }
    if (turn.state === "completed") {
      const narration = repo.getAdventureTurnNarration(principalId, turn.turnId);
      if (narration) {
        send({ type: "narration_delta", payload: { text: narration } });
        await yieldToEventLoop();
      }
      finish(turn, "done");
      return;
    }
    if (["cancelled", "failed"].includes(turn.state)) {
      const decisions = turn.toolCalls.flatMap(({ proposal }) =>
        proposal.confirmation.state === "decided" ? [proposal.confirmation.decision.decision] : [],
      );
      send({
        type: "agent_status",
        payload: { status: decisions.includes("expired") ? "expired" : "decision-rejected" },
      });
      await yieldToEventLoop();
      finish(turn, turn.state === "cancelled" ? "aborted" : "error");
      return;
    }
    send({
      type: "agent_status",
      payload: { status: turn.state === "awaiting-confirmation" ? "awaiting-confirmation" : "planning" },
    });
    await yieldToEventLoop();
    if (
      (streamKind === "initial" || streamKind === "resume") &&
      (["declared", "proposed"].includes(turn.state) || turn.toolCalls.some((call) => call.status === "approved"))
    ) {
      if (streamKind === "initial") await directorAtRest(turn);
      let agent = await orchestrateAdventureTurn(
        repo as Repo & Repository,
        turn.turnId,
        agentDependencies,
        abort.signal,
        captureAffordances,
      );
      turn = agent.turn;
      hold = agent.hold;
      await yieldToEventLoop();
      // An exclusive dispatch owner may be running in another resume. Wait for
      // its durable response and reconcile it; never emit a false aborted
      // terminal that suggests the already-dispatched request was cancelled.
      while (agent.outcome === "in-progress") {
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
        turn = requirePrivate(repo.getAdventureTurn(principalId, turn.turnId));
        agent = await orchestrateAdventureTurn(
          repo as Repo & Repository,
          turn.turnId,
          agentDependencies,
          abort.signal,
          captureAffordances,
        );
        turn = agent.turn;
        hold = agent.hold;
      }
    }

    const visibleProposals =
      streamKind === "initial"
        ? proposals(turn)
        : proposals(turn).filter((proposal) => proposal.confirmation.state === "pending");
    for (const proposal of visibleProposals) {
      send({ type: "tool_proposed", payload: { proposal } });
      await yieldToEventLoop();
    }
    const pending = turn.toolCalls.filter(({ proposal }) => proposal.confirmation.state === "pending");
    if (pending.length > 0) {
      if (turn.state === "proposed")
        turn = repo.waitForToolConfirmation(principalId, {
          turnId: turn.turnId,
          expectedTurnRevision: turn.revision,
          expectedCampaignRevision: turn.campaignRevision,
          idempotencyKey: key("http-wait", turn.turnId),
        });
      await yieldToEventLoop();
      const state = confirmation(turn);
      if (state.state !== "pending") throw new Error("confirmation projection changed unexpectedly");
      send({ type: "confirmation_required", payload: { proposalIds: state.proposalIds, expiresAt: state.expiresAt } });
      await yieldToEventLoop();
      finish(turn, "aborted");
      return;
    }
    if (["cancelled", "failed"].includes(turn.state)) {
      finish(turn, turn.state === "cancelled" ? "aborted" : "error");
      return;
    }

    if (turn.toolCalls.some((call) => call.status === "approved") && turn.receiptLinks.length === 0) {
      send({ type: "agent_status", payload: { status: "pending-mechanics" } });
      await yieldToEventLoop();
      finish(settleStrandedTurn(turn), "error");
      return;
    }
    if (
      turn.toolCalls.length > 0 &&
      turn.toolCalls.every((call) => ["rejected", "expired", "cancelled"].includes(call.status))
    ) {
      const replanned = turn.state === "declared" && turn.toolCalls.some((call) => call.status === "cancelled");
      finish(replanned ? settleStrandedTurn(turn) : turn, replanned ? "error" : "aborted");
      return;
    }
    if (turn.receiptLinks.length > 0) {
      send({ type: "mechanics_committed", payload: { receipts: receipts(turn) } });
      await yieldToEventLoop();
    }
    // Autopilot: the opposition replies, and elapsed time takes effect, before the turn is narrated.
    if (turn.mode === "original" && turn.state !== "completed" && turn.receiptLinks.length > 0) {
      advanceCombat(repo as Repo & Repository, turn.campaignId, turn.sessionId, turn.actorId);
      tickWorld(repo as Repo & Repository, turn.campaignId, turn.sessionId);
    }
    let narration = repo.getAdventureTurnNarration(principalId, turn.turnId);
    // True only when this request durably completed the narration; a resume or
    // a lost settlement race never re-fires the post-narration side hook.
    let narrationSettledHere = false;
    if (turn.narrationStatus !== "completed") {
      send({ type: "agent_status", payload: { status: "narrating" } });
      await yieldToEventLoop();
      const startedNarrationHere = turn.state !== "narrating";
      if (startedNarrationHere)
        turn = repo.updateAdventureTurnNarration(principalId, {
          turnId: turn.turnId,
          expectedTurnRevision: turn.revision,
          expectedCampaignRevision: turn.campaignRevision,
          idempotencyKey: key("http-narrating", turn.turnId),
          narrationStatus: "in-progress",
        });
      await yieldToEventLoop();
      // What the server resolved for the opposition and allies is truth the narrator writes from.
      const facts: CombatFact[] =
        turn.mode === "original" ? combatFacts(turn.campaignId, turn.sessionId, turn.createdAt) : [];
      const narrated = await narrate(
        repo as Repo & Repository,
        principalId,
        turn,
        agentDependencies,
        abort.signal,
        hold,
        closed && startedNarrationHere,
        facts.map((fact) => fact.line),
        (text) => send({ type: "narration_preview", payload: { text } }),
      );
      turn = narrated.turn;
      narration = narrated.text;
      // The plain lines are added only when the prose leaves out who was hit or who fell.
      if (turn.state !== "completed" && facts.length) {
        const self = (repo as Repo & Repository).getCampaignAgentContextSnapshot(
          principalId,
          turn.campaignId,
          turn.sessionId,
          {
            kind: "player",
            actorId: turn.actorId,
          },
        )?.speakerPersona?.displayName;
        if (proseOmitsCombatFacts(narration, facts, self ?? null))
          narration = `${narration}\n\n${facts.map((fact) => fact.line).join(" ")}`.slice(0, 8000);
      }
      if (turn.state !== "completed")
        try {
          turn = repo.updateAdventureTurnNarration(principalId, {
            turnId: turn.turnId,
            expectedTurnRevision: turn.revision,
            expectedCampaignRevision: turn.campaignRevision,
            idempotencyKey: key("http-narrated", turn.turnId),
            narrationStatus: "completed",
            terminalState: "completed",
            fallbackNarration: narration,
            narrationSource: narrated.source,
          });
          narrationSettledHere = true;
          // Autonomous campaigns keep the details the accepted provider response listed with its prose.
          if (narrated.details !== undefined)
            recordNarrationDetails(repo as Repo & Repository, turn, narrated.details, narration);
        } catch (error) {
          if (!(error instanceof AdventureTurnConflictError || error instanceof AdventureTurnStaleError)) throw error;
          turn = requirePrivate(repo.getAdventureTurn(principalId, turn.turnId));
          if (turn.state !== "completed") throw error;
          narration = repo.getAdventureTurnNarration(principalId, turn.turnId) ?? narration;
        }
      await yieldToEventLoop();
    }
    if (narration) {
      send({ type: "narration_delta", payload: { text: narration } });
      await yieldToEventLoop();
    }
    // Best-effort post-narration seam for side lanes (automatic scene images).
    // The hook is synchronous, wrapped, and never awaited: it cannot delay,
    // fail, or alter this turn response.
    if (narrationSettledHere && narration && turn.mode === "original" && onNarrationSettled) {
      try {
        onNarrationSettled({
          campaignId: turn.campaignId,
          sessionId: turn.sessionId,
          actorId: turn.actorId,
          turnId: turn.turnId,
          declaration: turn.declaration,
          narration,
        });
      } catch {
        /* side lanes are best-effort by contract */
      }
    }
    // At most one bounded, read-only affordance event, ordered before the terminal event. It
    // reflects exactly the advertised candidate set captured for this turn and changes no
    // mechanics, receipts, confirmation, or terminal payload.
    if (affordances.length > 0) {
      send({ type: "choice", payload: { choices: affordances } });
      await yieldToEventLoop();
    }
    finish(requirePrivate(repo.getAdventureTurn(principalId, turn.turnId)), "done");
    // After the terminal event: Director beats and summaries never delay or change this turn.
    if (narrationSettledHere && turn.mode === "original") {
      tickWorld(repo as Repo & Repository, turn.campaignId, turn.sessionId);
      scheduleAutopilotBackground(repo as Repo & Repository, turn, agentDependencies);
    }
  } catch (error) {
    if (closed || abort.signal.aborted) return;
    request.log.error(
      { phase: "stream", errorCode: "RPG_ADVENTURE_TURN_STREAM_FAILED" },
      "RPG adventure turn stream failed",
    );
    try {
      finish(requirePrivate(repo.getAdventureTurn(principalId, initial.turnId)), "error");
    } catch {
      /* connection or durable state is unavailable */
    }
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    if (terminal) {
      adventureTurnBudgets.clear(initial.turnId);
      adventureTurnBudgets.clear(narrationTurnBudgetKey(initial.turnId));
    }
    if (!reply.raw.destroyed && !reply.raw.writableEnded) writer?.end();
  }
}

/** Registers strict adventure-turn stream, reconciliation, and confirmation routes. */
export const adventureTurnsHttpRoutes: FastifyPluginAsync<AdventureTurnsHttpOptions> = async (app, options) => {
  app.get<{ Querystring: Record<string, unknown> }>(
    "/adventure-turns/transcript",
    {
      exposeHeadRoute: false,
      onRequest: async (request, reply) => {
        reply.header("cache-control", "private, no-store");
        if (!enabled()) {
          await sendApiProblem(request, reply, 404, "RPG_ROUTE_NOT_FOUND", "RPG route not found");
          return;
        }
      },
    },
    async (request, reply) => {
      const query = adventureTurnTranscriptRequestSchema.safeParse(request.query);
      if (!query.success)
        return sendApiProblem(request, reply, 400, "RPG_INVALID_REQUEST", "Adventure transcript locator is invalid");
      const principalId = getRequestPrincipal(request);
      if (principalId === null)
        return sendApiProblem(request, reply, 401, "RPG_AUTHENTICATION_REQUIRED", "Authentication required");
      try {
        const repo = options.adventureTurnRepositoryAccessor();
        const entries = repo.getAdventureTurnTranscript(principalId, query.data.campaignId, query.data.sessionId);
        const placeOf = (repo as Repo & Repository).getTurnPlaces?.(
          principalId,
          query.data.campaignId,
          query.data.sessionId,
        );
        const turns = entries.map((entry) => {
          const place = placeOf?.(entry.actorId, entry.completedAt);
          return {
            ...entry,
            ...changesOfTurn(repo as Repo & Repository, principalId, entry.turnId),
            ...(place ? { place } : {}),
          };
        });
        return reply.send(adventureTurnTranscriptResponseSchema.parse({ ...query.data, turns }));
      } catch (error) {
        return fail(request, reply, error);
      }
    },
  );

  app.post<{ Querystring: Record<string, unknown>; Body: unknown }>(
    "/adventure-turns/stream",
    {
      onRequest: async (request, reply) => {
        reply.header("cache-control", "no-store");
        if (!enabled()) {
          await sendApiProblem(request, reply, 404, "RPG_ROUTE_NOT_FOUND", "RPG route not found");
          return;
        }
        if (hasQuery(request)) {
          await sendApiProblem(
            request,
            reply,
            400,
            "RPG_INVALID_REQUEST",
            "Adventure turn streams do not accept query parameters",
          );
          return;
        }
        const type = request.headers["content-type"];
        if (typeof type !== "string" || !JSON_TYPE.test(type))
          await sendApiProblem(
            request,
            reply,
            415,
            "RPG_UNSUPPORTED_MEDIA_TYPE",
            "Adventure turn streams require application/json",
          );
      },
      errorHandler: (_error, request, reply) =>
        sendApiProblem(request, reply, 400, "RPG_INVALID_REQUEST", "Adventure turn stream request is invalid"),
    },
    async (request, reply) => {
      const body = adventureTurnStreamRequestSchema.safeParse(request.body);
      if (!body.success)
        return sendApiProblem(request, reply, 400, "RPG_INVALID_REQUEST", "Adventure turn stream request is invalid");
      const principalId = getRequestPrincipal(request);
      if (principalId === null)
        return sendApiProblem(request, reply, 401, "RPG_AUTHENTICATION_REQUIRED", "Authentication required");
      try {
        const repo = options.adventureTurnRepositoryAccessor();
        let turn: PrivateAdventureTurn;
        let streamKind: "initial" | "resume" | "variant" = "initial";
        if ("resumeToken" in body.data) {
          streamKind = "resume";
          turn = turnFromToken(repo, principalId, body.data.resumeToken);
        } else if ("variant" in body.data) {
          streamKind = "variant";
          const campaign = repo.getCampaign(principalId, body.data.campaignId);
          if (!campaign) throw new AdventureTurnUnavailableError();
          const prior = requirePrivate(repo.getAdventureTurn(principalId, body.data.priorTurnId));
          if (
            prior.campaignId !== body.data.campaignId ||
            prior.sessionId !== body.data.sessionId ||
            prior.actorId !== body.data.actorId ||
            !["completed", "cancelled", "failed"].includes(prior.state)
          )
            throw new AdventureTurnConflictError("narration ancestor is out of scope");
          turn = repo.createAdventureTurn(principalId, {
            campaignId: body.data.campaignId,
            timelineId: campaign.activeTimelineId,
            sessionId: body.data.sessionId,
            actorId: body.data.actorId,
            declaration: prior.declaration,
            mode: body.data.variant,
            priorTurnId: prior.turnId,
            expectedCampaignRevision: body.data.expectedRevision,
            idempotencyKey: body.data.idempotencyKey,
          });
          turn = requirePrivate(repo.getAdventureTurn(principalId, turn.turnId));
        } else {
          const campaign = repo.getCampaign(principalId, body.data.campaignId);
          if (!campaign) throw new AdventureTurnUnavailableError();
          turn = repo.createAdventureTurn(principalId, {
            campaignId: body.data.campaignId,
            timelineId: campaign.activeTimelineId,
            sessionId: body.data.sessionId,
            actorId: body.data.actorId,
            declaration: body.data.declaration,
            ...(body.data.sheetReferences?.length ? { sheetReferences: body.data.sheetReferences } : {}),
            expectedCampaignRevision: body.data.expectedRevision,
            idempotencyKey: body.data.idempotencyKey,
          });
          // Creation receipts intentionally replay their historical result; stream the fresh durable aggregate.
          turn = requirePrivate(repo.getAdventureTurn(principalId, turn.turnId));
        }
        // The durable identity exists before SSE framing for both initial and
        // resume requests, allowing clients to reconcile even if the first body
        // frame is never delivered.
        // openSse hijacks Fastify and writes directly to the Node response, so
        // bind this route-specific header on the raw response before writeHead.
        reply.raw.setHeader("X-Adventure-Turn-Id", turn.turnId);
        await stream(
          request,
          reply,
          repo,
          principalId,
          turn,
          streamKind,
          options.agentDependencies,
          options.onNarrationSettled,
        );
      } catch (error) {
        return fail(request, reply, error);
      }
    },
  );

  // Register the fixed reconciliation locator before the turn-ID resource so
  // every route and error path retains its reviewed static identity.
  app.get<{ Querystring: Record<string, unknown> }>(
    "/adventure-turns/reconcile-initial",
    {
      exposeHeadRoute: false,
      onRequest: async (request, reply) => {
        reply.header("cache-control", "private, no-store");
        if (!enabled()) {
          await sendApiProblem(request, reply, 404, "RPG_ROUTE_NOT_FOUND", "RPG route not found");
          return;
        }
      },
    },
    async (request, reply) => {
      const query = adventureTurnInitialReconcileRequestSchema.safeParse(request.query);
      if (!query.success)
        return sendApiProblem(
          request,
          reply,
          400,
          "RPG_INVALID_REQUEST",
          "Initial turn reconciliation locator is invalid",
        );
      const principalId = getRequestPrincipal(request);
      if (principalId === null)
        return sendApiProblem(request, reply, 401, "RPG_AUTHENTICATION_REQUIRED", "Authentication required");
      try {
        const repo = options.adventureTurnRepositoryAccessor();
        const found = repo.getAdventureTurnByInitialIdempotencyKey(
          principalId,
          query.data.campaignId,
          query.data.sessionId,
          query.data.actorId,
          query.data.idempotencyKey,
        );
        const result = found ? reconcile(repo, principalId, expireDue(repo, principalId, requirePrivate(found))) : null;
        return reply.send(adventureTurnInitialReconcileResponseSchema.parse({ result }));
      } catch (error) {
        return fail(request, reply, error);
      }
    },
  );

  app.get<{ Params: { turnId: string }; Querystring: Record<string, unknown> }>(
    "/adventure-turns/:turnId",
    {
      exposeHeadRoute: false,
      onRequest: async (request, reply) => {
        reply.header("cache-control", "no-store");
        if (!enabled()) {
          await sendApiProblem(request, reply, 404, "RPG_ROUTE_NOT_FOUND", "RPG route not found");
          return;
        }
        if (hasQuery(request))
          await sendApiProblem(
            request,
            reply,
            400,
            "RPG_INVALID_REQUEST",
            "Adventure turn reads do not accept query parameters",
          );
      },
    },
    async (request, reply) => {
      const turnId = resourceIdSchema.safeParse(request.params.turnId);
      if (!turnId.success)
        return sendApiProblem(request, reply, 404, "RPG_ADVENTURE_TURN_NOT_FOUND", "Adventure turn not found");
      const principalId = getRequestPrincipal(request);
      if (principalId === null)
        return sendApiProblem(request, reply, 401, "RPG_AUTHENTICATION_REQUIRED", "Authentication required");
      try {
        const repo = options.adventureTurnRepositoryAccessor();
        return reply.send(
          reconcile(
            repo,
            principalId,
            expireDue(repo, principalId, requirePrivate(repo.getAdventureTurn(principalId, turnId.data))),
          ),
        );
      } catch (error) {
        return fail(request, reply, error);
      }
    },
  );

  app.post<{ Params: { turnId: string }; Querystring: Record<string, unknown>; Body: unknown }>(
    "/adventure-turns/:turnId/confirm",
    {
      onRequest: async (request, reply) => {
        reply.header("cache-control", "no-store");
        if (!enabled()) {
          await sendApiProblem(request, reply, 404, "RPG_ROUTE_NOT_FOUND", "RPG route not found");
          return;
        }
        if (hasQuery(request)) {
          await sendApiProblem(
            request,
            reply,
            400,
            "RPG_INVALID_REQUEST",
            "Adventure turn confirmation does not accept query parameters",
          );
          return;
        }
        if (!resourceIdSchema.safeParse(request.params.turnId).success) {
          await sendApiProblem(request, reply, 404, "RPG_ADVENTURE_TURN_NOT_FOUND", "Adventure turn not found");
          return;
        }
        const type = request.headers["content-type"];
        if (typeof type !== "string" || !JSON_TYPE.test(type))
          await sendApiProblem(
            request,
            reply,
            415,
            "RPG_UNSUPPORTED_MEDIA_TYPE",
            "Adventure turn confirmation requires application/json",
          );
      },
      errorHandler: (_error, request, reply) =>
        sendApiProblem(request, reply, 400, "RPG_INVALID_REQUEST", "Adventure turn confirmation request is invalid"),
    },
    async (request, reply) => {
      const turnId = resourceIdSchema.safeParse(request.params.turnId),
        body = adventureTurnConfirmRequestSchema.safeParse(request.body);
      if (!turnId.success)
        return sendApiProblem(request, reply, 404, "RPG_ADVENTURE_TURN_NOT_FOUND", "Adventure turn not found");
      if (!body.success)
        return sendApiProblem(
          request,
          reply,
          400,
          "RPG_INVALID_REQUEST",
          "Adventure turn confirmation request is invalid",
        );
      const principalId = getRequestPrincipal(request);
      if (principalId === null)
        return sendApiProblem(request, reply, 401, "RPG_AUTHENTICATION_REQUIRED", "Authentication required");
      try {
        const repo = options.adventureTurnRepositoryAccessor();
        const before = requirePrivate(repo.getAdventureTurn(principalId, turnId.data));
        let turn = repo.decideToolProposals(principalId, {
          turnId: turnId.data,
          proposalIds: body.data.proposalIds,
          decision: body.data.decision === "approve" ? "approved" : "rejected",
          expectedTurnRevision: body.data.expectedRevision,
          expectedCampaignRevision: before.campaignRevision,
          idempotencyKey: body.data.idempotencyKey,
        });
        const planning = (repo as Repo & Repository).getDurableAgentPlanningState(principalId, turn.turnId);
        // A single approval executes the confirmed mechanics for any agent-originated turn: the
        // approval is the only human decision, and the following resume request only narrates the
        // already-committed receipt. Directly appended legacy proposals (no provider start, no
        // decision round, no tool call) stay decision-only so their own callers keep controlling
        // execution, and a rejection never resumes.
        const agentOriginated = Boolean(
          planning && (planning.providerStarts > 0 || planning.decisionRounds > 0 || planning.totalToolCalls > 0),
        );
        const providerSelected =
          turn.toolCalls.some(
            (call) => call.status === "approved" && call.proposal.executionBinding.commandType === "combat_action",
          ) ||
          Boolean(planning?.toolCalls.some((call) => call.kind === "mutation")) ||
          agentOriginated;
        const hasApproved = turn.toolCalls.some((call) => call.status === "approved");
        const noPending = !turn.toolCalls.some(({ proposal }) => proposal.confirmation.state === "pending");
        if (noPending && hasApproved && providerSelected)
          turn = (await orchestrateAdventureTurn(repo as Repo & Repository, turn.turnId, options.agentDependencies))
            .turn;
        const token = resumeToken(turn, principalId);
        const response = { turn: projectTurn(turn), ...(token ? { resumeToken: token } : {}) };
        return reply.send(adventureTurnConfirmResponseSchema.parse(response));
      } catch (error) {
        return fail(request, reply, error);
      }
    },
  );
};
