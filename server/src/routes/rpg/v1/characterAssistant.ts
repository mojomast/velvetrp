import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import {
  CHARACTER_ASSISTANT_RATE_LIMITED,
  CHARACTER_ASSISTANT_REPLAY_CONFLICT,
  CHARACTER_DRAFT_STALE,
  characterBuildAssistantRequestSchema,
  characterDraftHttpViewSchema,
  resourceIdSchema,
  type CharacterBuildAssistantResponse,
  type CharacterDraftHttpView,
  type CharacterDraftPresetsHttpResponse,
  type CharacterDraftPreviewHttpInput,
  type CharacterDraftPreviewHttpResponse,
  type CharacterDraftView,
} from "@velvet/contracts";
import {
  createCharacterAssistantLimiter,
  createCharacterAssistantReplayCache,
  type AssistantOutcome,
  type CharacterAssistantLimiter,
  type CharacterAssistantReplayCache,
} from "../../../characterAssistant/limits.js";
import {
  answerBuildQuestion,
  type CharacterAssistantDependencies,
  type DraftPreviewer,
} from "../../../characterAssistant/service.js";
import { readRpgFeatureFlags } from "../../../features.js";
import { sendApiProblem } from "../../../http/problem.js";
import { principalOf, requireRequestPrincipal } from "../../../http/requestPrincipal.js";
import { completeWithTransientRetry } from "../../../provider/index.js";
import {
  CharacterBuilderAuthorizationError,
  CharacterBuilderExpiredError,
  CharacterBuilderStaleError,
  CharacterBuilderUnavailableError,
} from "../../../repo/characterBuilderRepo.js";
import { getCharacter } from "../../../repo/characterRepo.js";
import { canonicalCatalogJson } from "../../../repo/contentCatalog/catalogValidation.js";
import { getHarnessSettings, getProviderSettings } from "../../../repo/settingsRepo.js";

/** What the assistant reads from the draft engine, always as the asker. */
export interface CharacterAssistantRepository {
  getCharacterDraft(actorPrincipalId: string, draftId: string): CharacterDraftView | null;
  previewCharacterDraft(
    actorPrincipalId: string,
    draftId: string,
    input: CharacterDraftPreviewHttpInput,
  ): CharacterDraftPreviewHttpResponse;
  getCharacterDraftPresets(actorPrincipalId: string, draftId: string): CharacterDraftPresetsHttpResponse;
}

export interface CharacterAssistantRoutesOptions {
  repositoryAccessor: () => CharacterAssistantRepository;
  /** Only the persona's name reaches the prompt. */
  personaName?: (personaId: string) => Promise<string | null>;
  dependencies?: CharacterAssistantDependencies;
  featureFlags?: () => { campaign?: boolean; mechanics: boolean };
  limiter?: CharacterAssistantLimiter;
  replay?: CharacterAssistantReplayCache<CharacterBuildAssistantResponse>;
}

const JSON_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*(?:[!#$%&'*+.^_`|~0-9A-Za-z-]+|"[^"]+"))?\s*$/i;
export const CHARACTER_ASSISTANT_PATH = "/campaigns/:campaignId/character-drafts/:draftId/assistant-messages";

const productionDependencies: CharacterAssistantDependencies = {
  complete: (input) => completeWithTransientRetry(input),
  getProvider: getProviderSettings,
  getHarness: getHarnessSettings,
  now: () => new Date(),
};

function flags(options: CharacterAssistantRoutesOptions): boolean {
  const value = (options.featureFlags ?? (() => readRpgFeatureFlags()))();
  return value.campaign !== false && value.mechanics;
}
const invalidId = (value: unknown) => typeof value !== "string" || !resourceIdSchema.safeParse(value).success;

/** The public view only: controller and role are removed before anything else sees the draft. */
function publicDraft(value: unknown, campaignId: string, draftId: string): CharacterDraftHttpView | null {
  const safe =
    value && typeof value === "object"
      ? (({ controllerPrincipalId: _controller, role: _role, ...rest }) => rest)(value as Record<string, unknown>)
      : value;
  const parsed = characterDraftHttpViewSchema.safeParse(safe);
  return parsed.success && parsed.data.campaignId === campaignId && parsed.data.id === draftId ? parsed.data : null;
}

function failure(error: unknown): AssistantOutcome<never> | null {
  if (error instanceof CharacterBuilderAuthorizationError)
    return { kind: "problem", status: 404, code: "CHARACTER_DRAFT_NOT_FOUND", detail: "Character draft not found" };
  if (error instanceof CharacterBuilderStaleError)
    return { kind: "problem", status: 409, code: CHARACTER_DRAFT_STALE, detail: "Character draft revision is stale" };
  if (error instanceof CharacterBuilderExpiredError)
    return { kind: "problem", status: 409, code: "CHARACTER_DRAFT_EXPIRED", detail: "Character draft has expired" };
  if (error instanceof CharacterBuilderUnavailableError)
    return {
      kind: "problem",
      status: 503,
      code: "CHARACTER_DRAFT_UNAVAILABLE",
      detail: "Character draft dependency is unavailable",
    };
  return null;
}

export const characterAssistantRoutes: FastifyPluginAsync<CharacterAssistantRoutesOptions> = async (app, options) => {
  app.addHook("onRequest", requireRequestPrincipal);
  const dependencies = options.dependencies ?? productionDependencies;
  const getHarness = dependencies.getHarness?.bind(dependencies) ?? getHarnessSettings;
  const limiter = options.limiter ?? createCharacterAssistantLimiter();
  const replay = options.replay ?? createCharacterAssistantReplayCache<CharacterBuildAssistantResponse>();
  const personaName =
    options.personaName ?? (async (personaId: string) => (await getCharacter(personaId))?.name ?? null);
  const problem = (request: FastifyRequest, reply: FastifyReply, status: number, code: string, detail: string) =>
    sendApiProblem(request, reply, status, code, detail);
  const send = (
    request: FastifyRequest,
    reply: FastifyReply,
    outcome: AssistantOutcome<CharacterBuildAssistantResponse>,
  ) =>
    outcome.kind === "answer"
      ? reply.code(200).send(outcome.body)
      : problem(request, reply, outcome.status, outcome.code, outcome.detail);

  /** Steps 4-8 of the plan: load as the asker, check freshness, ground, ask, validate. Never applies anything. */
  const answer = async (
    request: FastifyRequest<{ Params: { campaignId: string; draftId: string } }>,
    body: ReturnType<typeof characterBuildAssistantRequestSchema.parse>,
  ): Promise<AssistantOutcome<CharacterBuildAssistantResponse>> => {
    const principal = principalOf(request);
    const { campaignId, draftId } = request.params;
    try {
      const repository = options.repositoryAccessor();
      const draft = publicDraft(repository.getCharacterDraft(principal, draftId), campaignId, draftId);
      if (!draft)
        return { kind: "problem", status: 404, code: "CHARACTER_DRAFT_NOT_FOUND", detail: "Character draft not found" };
      if (draft.revision !== body.basedOnRevision)
        return {
          kind: "problem",
          status: 409,
          code: CHARACTER_DRAFT_STALE,
          detail: "Character draft revision is stale",
        };
      const preview: DraftPreviewer = (input) => repository.previewCharacterDraft(principal, draftId, input);
      const presets = () => repository.getCharacterDraftPresets(principal, draftId).presets;
      let name: string | null = null;
      try {
        name = await personaName(draft.personaId);
      } catch {
        name = null;
      }
      const response = await answerBuildQuestion({
        draft,
        personaName: name,
        request: body,
        preview,
        presets,
        dependencies,
        getHarness,
        log: (fields) => request.log.info({ operation: "character-assistant", ...fields }, "build assistant answered"),
      });
      return { kind: "answer", body: response };
    } catch (error) {
      const mapped = failure(error);
      if (mapped) return mapped;
      request.log.error({ operation: "character-assistant" }, "build assistant failed");
      return {
        kind: "problem",
        status: 500,
        code: "RPG_INTERNAL_ERROR",
        detail: "The build assistant could not answer",
      };
    }
  };

  /** Step 1: the builder's own checks, before the body is read. */
  const before = async (request: FastifyRequest, reply: FastifyReply) => {
    reply.header("cache-control", "no-store");
    if (!flags(options)) return problem(request, reply, 404, "RPG_ROUTE_NOT_FOUND", "RPG route not found");
    if ((request.raw.url ?? request.url).includes("?"))
      return problem(request, reply, 400, "RPG_INVALID_REQUEST", "Build assistant does not accept query parameters");
    const { campaignId, draftId } = request.params as { campaignId?: unknown; draftId?: unknown };
    if (invalidId(campaignId) || invalidId(draftId))
      return problem(request, reply, 404, "CHARACTER_DRAFT_NOT_FOUND", "Character draft not found");
    const contentType = request.headers["content-type"];
    if (typeof contentType !== "string" || !JSON_TYPE.test(contentType))
      return problem(request, reply, 415, "RPG_UNSUPPORTED_MEDIA_TYPE", "Build assistant requires application/json");
    return undefined;
  };

  app.post<{ Params: { campaignId: string; draftId: string }; Body: unknown }>(
    CHARACTER_ASSISTANT_PATH,
    {
      exposeHeadRoute: false,
      onRequest: async (request, reply) => {
        await before(request, reply);
      },
      errorHandler: (_error, request, reply) =>
        problem(request, reply, 400, "RPG_INVALID_REQUEST", "Build assistant request is invalid"),
    },
    async (request, reply) => {
      const { campaignId, draftId } = request.params;
      const parsed = characterBuildAssistantRequestSchema.safeParse(request.body);
      if (!parsed.success)
        return problem(request, reply, 400, "RPG_INVALID_REQUEST", "Build assistant request is invalid");

      const principal = principalOf(request);
      const nowMs = dependencies.now().getTime();
      const key = JSON.stringify([principal, draftId, parsed.data.idempotencyKey]);
      const bodyHash = canonicalCatalogJson({ campaignId, body: parsed.data });
      // A retried request (same key, same body) gets the same answer without counting again.
      const earlier = replay.lookup(key, bodyHash, nowMs);
      if (earlier.kind === "conflict")
        return problem(
          request,
          reply,
          409,
          CHARACTER_ASSISTANT_REPLAY_CONFLICT,
          "This idempotency key was already used for a different question",
        );
      if (earlier.kind === "hit") return send(request, reply, await earlier.outcome);

      const slot = limiter.acquire(principal, draftId, nowMs);
      if (!slot.allowed) {
        reply.header("retry-after", String(slot.retryAfterSeconds));
        return problem(request, reply, 429, CHARACTER_ASSISTANT_RATE_LIMITED, "Too many questions; try again shortly");
      }
      const outcome = answer(request, parsed.data).finally(() => slot.release());
      replay.remember(key, bodyHash, nowMs, outcome);
      return send(request, reply, await outcome);
    },
  );
};
