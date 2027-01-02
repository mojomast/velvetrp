/**
 * The build assistant's pipeline once a request is authorized and fresh: ground, ask the model for
 * one forced tool call, check every proposal against the contracts and the draft engine's preview,
 * and build the before → after rows on the server. Nothing is ever applied here; the player applies
 * a proposal with an ordinary PATCH. With no model, or when it fails, the deterministic guide answers.
 */
import { createHash } from "node:crypto";
import {
  CHARACTER_BUILD_ADVICE_TOOL,
  MAX_CHARACTER_BUILD_ASSISTANT_ANSWER,
  MAX_CHARACTER_BUILD_PROPOSAL_DIFF,
  MAX_CHARACTER_BUILD_PROPOSALS,
  MAX_CHARACTER_DRAFT_PREVIEW_CANDIDATES,
  characterBuildAssistantResponseSchema,
  characterBuildProposalSchema,
  characterDraftChangeSchema,
  updateCharacterDraftHttpInputSchema,
  type CharacterBuildAssistantRequest,
  type CharacterBuildAssistantResponse,
  type CharacterBuildProposal,
  type CharacterBuildProposalDiffRow,
  type CharacterDraftChange,
  type CharacterDraftHttpView,
  type CharacterDraftPreset,
  type CharacterDraftPreviewEntry,
  type CharacterDraftPreviewHttpInput,
  type CharacterDraftPreviewHttpResponse,
  type CharacterDerivedStats,
} from "@velvet/contracts";
import { DIRECT_TOOL_BODY_OVERRIDES } from "../agent/directToolReasoning.js";
import { getPromptPreset } from "../presets.js";
import type { ProviderCompletionInput, ProviderCompletionResult } from "../provider/index.js";
import { CharacterBuilderAuthorizationError, CharacterBuilderStaleError } from "../repo/characterBuilderRepo.js";
import { canonicalCatalogJson } from "../repo/contentCatalog/catalogValidation.js";
import type { HarnessSettings, ProviderSettings } from "../types.js";
import {
  explainReply,
  guideIntent,
  helpReply,
  quickBuildReply,
  raceToughness,
  toughnessAbility,
  tougherReply,
  type GuideProposal,
  type GuideReply,
} from "./guide.js";
import { ASSISTANT_PROMPT_VERSION, buildAssistantMessages, cut } from "./prompt.js";
import {
  OPTION_GROUP_IDS,
  buildAdviceTool,
  draftOptionTokens,
  parseAdviceArguments,
  type DraftOptionTokens,
  type OptionGroupId,
} from "./tool.js";

type RaceReference = NonNullable<NonNullable<CharacterDraftChange["selections"]>["race"]>;

export const ASSISTANT_MAX_TOKENS = 700;
export const ASSISTANT_TIMEOUT_MS = 20_000;

/** Injected model access; production uses completeWithTransientRetry and the stored provider settings. */
export interface CharacterAssistantDependencies {
  complete(input: ProviderCompletionInput): Promise<ProviderCompletionResult>;
  getProvider(): Promise<ProviderSettings>;
  getHarness?(): Promise<HarnessSettings>;
  now(): Date;
}

/** The draft engine's pure preview, bound to the asker and the draft. */
export type DraftPreviewer = (input: CharacterDraftPreviewHttpInput) => CharacterDraftPreviewHttpResponse;

export interface AssistantUsageLog {
  source: "model" | "guide";
  reason: "answered" | "no-provider" | "provider-failed" | "bad-arguments";
  promptTokens: number | null;
  completionTokens: number | null;
  proposals: number;
  droppedProposals: number;
}

export interface AssistantQuestion {
  /** The public HTTP view: no controller or role. */
  draft: CharacterDraftHttpView;
  personaName: string | null;
  request: CharacterBuildAssistantRequest;
  preview: DraftPreviewer;
  presets: (() => CharacterDraftPreset[]) | null;
  dependencies: CharacterAssistantDependencies;
  getHarness: () => Promise<HarnessSettings>;
  /** Token counts and outcome only; never message text. */
  log(fields: AssistantUsageLog): void;
}

const GROUP_LABEL: Record<OptionGroupId, string> = { race: "Ancestry", background: "Background", class: "Class" };
const METHOD_LABEL: Record<string, string> = {
  "standard-array": "Standard array",
  "point-buy": "Point buy",
  manual: "Set by hand",
  "server-roll": "Rolled",
};
const abilityName = (id: string) => id.charAt(0).toUpperCase() + id.slice(1);
/** "srd-5.1:spell:magic-missile" → "Magic missile", for a spell the current list does not name yet. */
const readableId = (id: string) => {
  const words = (id.split(":").pop() ?? id).replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};
const signed = (value: number) => (value >= 0 ? `+${value}` : `${value}`);

export function proposalIdFor(revision: number, change: CharacterDraftChange): string {
  return createHash("sha256")
    .update(`${revision}${canonicalCatalogJson(change)}`)
    .digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Maps one model proposal's ids to exact draft references; anything unknown drops the proposal. */
export function modelProposalToCandidate(raw: unknown, tokens: DraftOptionTokens): GuideProposal | null {
  if (!isRecord(raw) || typeof raw.title !== "string" || typeof raw.why !== "string") return null;
  const title = cut(raw.title, 80);
  const why = cut(raw.why, 400);
  if (!title || !why || !isRecord(raw.change)) return null;
  const { selections, allocation, ...extra } = raw.change;
  if (Object.keys(extra).length > 0) return null;
  const change: Record<string, unknown> = {};
  if (selections !== undefined) {
    if (!isRecord(selections)) return null;
    const mapped: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(selections)) {
      if ((OPTION_GROUP_IDS as readonly string[]).includes(key)) {
        const reference = tokens.resolve(key as OptionGroupId, value);
        if (!reference) return null;
        mapped[key] = reference;
      } else if (key === "starterGrant" && (value === "kit" || value === "currency")) mapped[key] = value;
      else return null;
    }
    if (Object.keys(mapped).length > 0) change.selections = mapped;
  }
  if (allocation !== undefined) change.allocation = allocation;
  const parsed = characterDraftChangeSchema.safeParse(change);
  return parsed.success ? { title, why, change: parsed.data } : null;
}

const sameJson = (left: unknown, right: unknown) => canonicalCatalogJson(left) === canonicalCatalogJson(right);

/** Drops the parts of a change that would change nothing, and everything the draft does not offer. */
function effectiveChange(
  draft: CharacterDraftHttpView,
  tokens: DraftOptionTokens,
  change: CharacterDraftChange,
): CharacterDraftChange | null {
  const selections: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(change.selections ?? {})) {
    if (value === undefined) continue;
    if ((OPTION_GROUP_IDS as readonly string[]).includes(key) && !tokens.optionFor(value as never)) return null;
    // Spells follow the class, so the draft engine's preview (not today's spell list) judges them.
    if (!sameJson(value, draft.selections[key as keyof typeof draft.selections])) selections[key] = value;
  }
  let allocation = change.allocation;
  if (allocation) {
    const ids = Object.keys(allocation.scores).sort();
    if (!sameJson(ids, [...tokens.abilityIds].sort())) return null;
    if (allocation.method === draft.allocation.method && sameJson(allocation.scores, draft.allocation.scores))
      allocation = undefined;
  }
  const next = {
    ...(Object.keys(selections).length > 0 ? { selections } : {}),
    ...(allocation ? { allocation } : {}),
  };
  const parsed = characterDraftChangeSchema.safeParse(next);
  if (!parsed.success) return null;
  const update = updateCharacterDraftHttpInputSchema.safeParse({
    expectedRevision: draft.revision,
    idempotencyKey: "assistant-proposal-check",
    ...parsed.data,
  });
  return update.success ? parsed.data : null;
}

function selectionName(
  draft: CharacterDraftHttpView,
  tokens: DraftOptionTokens,
  key: string,
  value: unknown,
): string | null {
  if (value === null || value === undefined) return null;
  if ((OPTION_GROUP_IDS as readonly string[]).includes(key)) return tokens.optionFor(value as never)?.name ?? null;
  if (key === "starterGrant") return value === "kit" ? "Starting kit" : "Coins";
  if (key === "preparedSpells") {
    const group = draft.choiceGroups.find((candidate) => candidate.id === "prepared-spells");
    const names = new Map(
      group && group.id === "prepared-spells"
        ? group.options.map((option) => [option.reference.definitionId, option.name])
        : [],
    );
    const list = (value as { definitionId: string }[]).map(
      (spell) => names.get(spell.definitionId) ?? readableId(spell.definitionId),
    );
    return list.length > 0 ? cut(list.join(", "), 200) : "None";
  }
  return null;
}

const DERIVED_ROWS: [string, string, (stats: CharacterDerivedStats) => string | null][] = [
  ["derived.maxHp", "Hit points", (stats) => `${stats.maxHp}`],
  ["derived.armorClass", "Armor class", (stats) => (stats.armorClass === undefined ? null : `${stats.armorClass}`)],
  ["derived.initiative", "Initiative", (stats) => signed(stats.initiative)],
  ["derived.speed", "Speed", (stats) => `${stats.speed} ft`],
  [
    "derived.proficiencyBonus",
    "Proficiency bonus",
    (stats) => (stats.proficiencyBonus === undefined ? null : signed(stats.proficiencyBonus)),
  ],
  ["derived.spellAttack", "Spell attack", (stats) => signed(stats.spellAttack)],
  ["derived.saveDc", "Spell save DC", (stats) => `${stats.saveDc}`],
  ["derived.carryingLimit", "Carrying limit", (stats) => `${stats.carryingLimit} lb`],
];

/** Before → after rows written by the server from names, scores and the preview's numbers. */
export function diffRows(
  draft: CharacterDraftHttpView,
  tokens: DraftOptionTokens,
  change: CharacterDraftChange,
  current: CharacterDraftPreviewEntry,
  next: CharacterDraftPreviewEntry,
): CharacterBuildProposalDiffRow[] {
  const rows: CharacterBuildProposalDiffRow[] = [];
  const push = (path: string, label: string, before: string | null, after: string | null) => {
    if (before !== after) rows.push({ path, label, before, after });
  };
  const labels: Record<string, string> = {
    ...GROUP_LABEL,
    starterGrant: "Starting gear",
    preparedSpells: "Spells you start with",
  };
  for (const [key, value] of Object.entries(change.selections ?? {}))
    push(
      `selections.${key}`,
      labels[key] ?? key,
      selectionName(draft, tokens, key, draft.selections[key as keyof typeof draft.selections]),
      selectionName(draft, tokens, key, value),
    );
  if (change.allocation) {
    push(
      "allocation.method",
      "Ability method",
      METHOD_LABEL[draft.allocation.method] ?? draft.allocation.method,
      METHOD_LABEL[change.allocation.method] ?? change.allocation.method,
    );
    const before = draft.allocation.scores as Record<string, number>;
    const after = change.allocation.scores as Record<string, number>;
    for (const id of tokens.abilityIds)
      push(`allocation.scores.${id}`, abilityName(id), before[id]?.toString() ?? null, after[id]?.toString() ?? null);
  }
  const finalBefore = (current.finalScores ?? {}) as Record<string, number>;
  const finalAfter = (next.finalScores ?? {}) as Record<string, number>;
  if (next.finalScores)
    for (const id of tokens.abilityIds)
      push(
        `finalScores.${id}`,
        `${abilityName(id)} with ancestry`,
        finalBefore[id]?.toString() ?? null,
        finalAfter[id]?.toString() ?? null,
      );
  if (next.derived)
    for (const [path, label, read] of DERIVED_ROWS)
      push(path, label, current.derived ? read(current.derived) : null, read(next.derived));
  return rows.slice(0, MAX_CHARACTER_BUILD_PROPOSAL_DIFF);
}

function isAuthorityError(error: unknown) {
  return error instanceof CharacterBuilderStaleError || error instanceof CharacterBuilderAuthorizationError;
}

/** Keeps proposals the contracts and the draft engine accept, at most three, and counts the rest. */
export function validateProposals(
  question: Pick<AssistantQuestion, "draft" | "preview">,
  tokens: DraftOptionTokens,
  candidates: readonly (GuideProposal | null)[],
): { proposals: CharacterBuildProposal[]; droppedProposals: number } {
  const { draft } = question;
  const checked = candidates
    .map((candidate) => {
      const change = candidate ? effectiveChange(draft, tokens, candidate.change) : null;
      return candidate && change ? { ...candidate, change } : null;
    })
    .filter((candidate): candidate is GuideProposal => candidate !== null)
    .slice(0, MAX_CHARACTER_DRAFT_PREVIEW_CANDIDATES);
  const proposals: CharacterBuildProposal[] = [];
  if (checked.length > 0) {
    let preview: CharacterDraftPreviewHttpResponse | null = null;
    try {
      preview = question.preview({
        basedOnRevision: draft.revision,
        candidates: checked.map((candidate, index) => ({ key: `proposal-${index}`, change: candidate.change })),
      });
    } catch (error) {
      if (isAuthorityError(error)) throw error;
    }
    if (preview && preview.basedOnRevision !== draft.revision) throw new CharacterBuilderStaleError();
    const seen = new Set<string>();
    checked.forEach((candidate, index) => {
      const entry = preview?.candidates.find((value) => value.key === `proposal-${index}`);
      if (!preview || !entry?.valid || proposals.length >= MAX_CHARACTER_BUILD_PROPOSALS) return;
      const normalized = entry.normalizedChange ?? candidate.change;
      const change = effectiveChange(draft, tokens, normalized);
      if (!change) return;
      const proposalId = proposalIdFor(draft.revision, change);
      if (seen.has(proposalId)) return;
      const parsed = characterBuildProposalSchema.safeParse({
        proposalId,
        title: candidate.title,
        why: candidate.why,
        change,
        diff: diffRows(draft, tokens, change, preview.current, entry),
      });
      if (!parsed.success) return;
      seen.add(proposalId);
      proposals.push(parsed.data);
    });
  }
  return {
    proposals,
    droppedProposals: Math.min(MAX_CHARACTER_BUILD_PROPOSALS, Math.max(0, candidates.length - proposals.length)),
  };
}

/** The deterministic answer: it reads the preview for ancestry bonuses and the presets for a quick build. */
export function guideReply(
  question: Pick<AssistantQuestion, "draft" | "preview" | "presets" | "request">,
  tokens: DraftOptionTokens,
): GuideReply {
  const intent = guideIntent(question.request.message, question.draft, tokens);
  if (intent.kind === "explain") return explainReply(intent);
  if (intent.kind === "quick") {
    let presets: CharacterDraftPreset[] = [];
    try {
      presets = question.presets?.() ?? [];
    } catch (error) {
      if (isAuthorityError(error)) throw error;
    }
    return quickBuildReply(question.draft, presets);
  }
  if (intent.kind === "tougher") {
    const tough = toughnessAbility(tokens.abilityIds);
    const races = tokens.groups.race.slice(0, MAX_CHARACTER_DRAFT_PREVIEW_CANDIDATES);
    const entries = new Map<string, CharacterDraftPreviewEntry>();
    if (tough && races.length > 0)
      try {
        const preview = question.preview({
          basedOnRevision: question.draft.revision,
          candidates: races.map((option, index) => ({
            key: `race-${index}`,
            change: { selections: { race: option.reference as RaceReference } },
          })),
        });
        races.forEach((option, index) => {
          const entry = preview.candidates.find((value) => value.key === `race-${index}`);
          if (entry) entries.set(option.token, entry);
        });
        // The current ancestry's bonus comes from the saved draft itself.
        const chosen = question.draft.selections.race ? tokens.optionFor(question.draft.selections.race) : null;
        if (chosen && !entries.has(chosen.token)) entries.set(chosen.token, preview.current);
      } catch (error) {
        if (isAuthorityError(error)) throw error;
      }
    return tougherReply(question.draft, tokens, tough ? raceToughness(question.draft, tokens, tough, entries) : []);
  }
  return helpReply();
}

type ModelAttempt =
  | { ok: true; answer: string; proposals: unknown[]; usage: ProviderCompletionResult["usage"] }
  | { ok: false; reason: AssistantUsageLog["reason"]; usage: ProviderCompletionResult["usage"] };

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("build assistant timed out")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function askModel(question: AssistantQuestion, tokens: DraftOptionTokens): Promise<ModelAttempt> {
  let provider: ProviderSettings;
  let harness: HarnessSettings;
  try {
    provider = await question.dependencies.getProvider();
    if (!provider.baseUrl?.trim() || !provider.model?.trim()) return { ok: false, reason: "no-provider", usage: null };
    harness = await question.getHarness();
  } catch {
    return { ok: false, reason: "no-provider", usage: null };
  }
  const maxTokens = Math.min(provider.samplers.maxTokens ?? ASSISTANT_MAX_TOKENS, ASSISTANT_MAX_TOKENS);
  let result: ProviderCompletionResult;
  try {
    result = await withTimeout(
      question.dependencies.complete({
        provider: { ...provider, samplers: { ...provider.samplers, maxTokens } },
        harness,
        preset: getPromptPreset("default"),
        messages: buildAssistantMessages(question.draft, tokens, question.personaName, question.request),
        tools: [buildAdviceTool(tokens)],
        toolChoice: { name: CHARACTER_BUILD_ADVICE_TOOL },
        parallelToolCalls: false,
        bodyOverrides: DIRECT_TOOL_BODY_OVERRIDES,
        promptVersion: ASSISTANT_PROMPT_VERSION,
        schemaVersion: ASSISTANT_PROMPT_VERSION,
        signal: AbortSignal.timeout(ASSISTANT_TIMEOUT_MS),
      }),
      ASSISTANT_TIMEOUT_MS,
    );
  } catch {
    return { ok: false, reason: "provider-failed", usage: null };
  }
  const call = result.message.toolCalls?.find((candidate) => candidate.name === CHARACTER_BUILD_ADVICE_TOOL);
  const advice = call ? parseAdviceArguments(call.arguments) : null;
  if (!advice) return { ok: false, reason: "bad-arguments", usage: result.usage };
  return { ok: true, answer: advice.answer, proposals: advice.proposals, usage: result.usage };
}

export async function answerBuildQuestion(question: AssistantQuestion): Promise<CharacterBuildAssistantResponse> {
  const tokens = draftOptionTokens(question.draft);
  const attempt = await askModel(question, tokens);
  let source: "model" | "guide";
  let answer: string;
  let validated: ReturnType<typeof validateProposals>;
  if (attempt.ok) {
    source = "model";
    answer = attempt.answer;
    validated = validateProposals(
      question,
      tokens,
      attempt.proposals.map((raw) => modelProposalToCandidate(raw, tokens)),
    );
  } else {
    source = "guide";
    const reply = guideReply(question, tokens);
    answer = reply.answer;
    validated = validateProposals(question, tokens, reply.proposals);
  }
  question.log({
    source,
    reason: attempt.ok ? "answered" : attempt.reason,
    promptTokens: attempt.usage?.promptTokens ?? null,
    completionTokens: attempt.usage?.completionTokens ?? null,
    proposals: validated.proposals.length,
    droppedProposals: validated.droppedProposals,
  });
  return characterBuildAssistantResponseSchema.parse({
    basedOnRevision: question.draft.revision,
    source,
    answer: cut(answer, MAX_CHARACTER_BUILD_ASSISTANT_ANSWER),
    proposals: validated.proposals,
    droppedProposals: validated.droppedProposals,
  });
}
