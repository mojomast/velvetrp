import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { readRpgFeatureFlags } from "../../../features.js";
import { sendApiProblem } from "../../../http/problem.js";
import { principalOf, requireRequestPrincipal } from "../../../http/requestPrincipal.js";
import {
  CharacterBuilderAuthorizationError,
  CharacterBuilderConflictError,
  CharacterBuilderExpiredError,
  CharacterBuilderIncompleteError,
  CharacterBuilderStaleError,
  CharacterBuilderUnavailableError,
  type CharacterBuilderRepository,
} from "../../../repo/characterBuilderRepo.js";
import {
  characterDraftFinalizationResultSchema,
  characterDraftHttpFinalizationResultSchema,
  characterDraftListHttpResponseSchema,
  characterDraftPresetsHttpResponseSchema,
  characterDraftPreviewHttpInputSchema,
  characterDraftPreviewHttpResponseSchema,
  characterDraftHttpViewSchema,
  characterDraftHttpMutationResultSchema,
  createCharacterDraftHttpInputSchema,
  updateCharacterDraftHttpInputSchema,
  createCharacterDraftInputSchema,
  finalizeCharacterDraftHttpInputSchema,
  rerollCharacterDraftHttpInputSchema,
  resourceIdSchema,
  type ActorResource,
  type CampaignCharacterRead,
} from "@velvet/contracts";

export interface CharacterBuilderHttpRoutesOptions {
  characterBuilderRepositoryAccessor: () => Pick<
    CharacterBuilderRepository,
    | "createCharacterDraft"
    | "getCharacterDraft"
    | "updateCharacterDraft"
    | "rerollCharacterDraft"
    | "finalizeCharacterDraft"
    | "listCharacterDrafts"
    | "previewCharacterDraft"
    | "getCharacterDraftPresets"
  > & {
    getCampaignCharacter(
      actorPrincipalId: string,
      campaignId: string,
      campaignCharacterId: string,
    ): CampaignCharacterRead | null;
    listActorResources(actorPrincipalId: string, campaignId: string, actorId: string): ActorResource[];
  };
  featureFlags?: () => { campaign?: boolean; mechanics: boolean };
}

const JSON_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*(?:[!#$%&'*+.^_`|~0-9A-Za-z-]+|"[^"]+"))?\s*$/i;
const BASE = "/campaigns/:campaignId/character-drafts";
const DETAIL = `${BASE}/:draftId`;
const FINALIZE = `${DETAIL}/finalize`;
const REROLL = `${DETAIL}/reroll`;
const PREVIEW = `${DETAIL}/preview`;
const PRESETS = `${DETAIL}/presets`;

function queryPresent(request: FastifyRequest): boolean {
  return (request.raw.url ?? request.url).includes("?");
}
function noStore(reply: FastifyReply): void {
  reply.header("cache-control", "no-store");
}
function flags(options: CharacterBuilderHttpRoutesOptions): boolean {
  const value = (options.featureFlags ?? (() => readRpgFeatureFlags()))();
  return value.campaign !== false && value.mechanics;
}
function invalidPath(value: unknown): value is string {
  return typeof value !== "string" || !resourceIdSchema.safeParse(value).success;
}
function safeDraft(value: unknown, campaignId: string, draftId?: string) {
  // Repository views intentionally contain controller/role authority fields;
  // remove them before applying the strict public wire contract.
  const publicValue =
    value && typeof value === "object"
      ? (({ controllerPrincipalId: _controller, role: _role, ...safe }) => safe)(value as Record<string, unknown>)
      : value;
  const parsed = characterDraftHttpViewSchema.safeParse(publicValue);
  if (!parsed.success || parsed.data.campaignId !== campaignId || (draftId !== undefined && parsed.data.id !== draftId))
    return null;
  return parsed.data;
}
function receiptProjection(receipt: Record<string, unknown>) {
  const { commandId: _commandId, draft: _draft, ...safe } = receipt;
  return safe;
}
function problem(request: FastifyRequest, reply: FastifyReply, status: number, code: string, detail: string) {
  return sendApiProblem(request, reply, status, code, detail);
}
function mapFailure(request: FastifyRequest, reply: FastifyReply, error: unknown) {
  if (error instanceof CharacterBuilderAuthorizationError)
    return problem(request, reply, 404, "CHARACTER_DRAFT_NOT_FOUND", "Character draft not found");
  if (error instanceof CharacterBuilderStaleError)
    return problem(request, reply, 409, "CHARACTER_DRAFT_STALE", "Character draft revision is stale");
  if (error instanceof CharacterBuilderExpiredError)
    return problem(request, reply, 409, "CHARACTER_DRAFT_EXPIRED", "Character draft has expired");
  if (error instanceof CharacterBuilderIncompleteError)
    return problem(request, reply, 422, "CHARACTER_DRAFT_INCOMPLETE", "Character draft is incomplete");
  if (error instanceof CharacterBuilderConflictError)
    return problem(
      request,
      reply,
      409,
      "CHARACTER_DRAFT_CONFLICT",
      "Character draft conflicts with authoritative state; do not retry automatically",
    );
  if (error instanceof CharacterBuilderUnavailableError)
    return problem(request, reply, 503, "CHARACTER_DRAFT_UNAVAILABLE", "Character draft dependency is unavailable");
  request.log.error({ operation: "character-draft" }, "character draft operation failed");
  return problem(request, reply, 500, "RPG_INTERNAL_ERROR", "Character draft could not be loaded");
}

export const characterBuilderHttpRoutes: FastifyPluginAsync<CharacterBuilderHttpRoutesOptions> = async (
  app,
  options,
) => {
  app.addHook("onRequest", requireRequestPrincipal);
  const before = async (request: FastifyRequest, reply: FastifyReply, mutation: boolean) => {
    noStore(reply);
    if (!flags(options)) {
      await problem(request, reply, 404, "RPG_ROUTE_NOT_FOUND", "RPG route not found");
      return false;
    }
    if (queryPresent(request)) {
      await problem(request, reply, 400, "RPG_INVALID_REQUEST", "Character draft does not accept query parameters");
      return false;
    }
    const params = request.params as { campaignId?: unknown; draftId?: unknown };
    if (invalidPath(params.campaignId) || (params.draftId !== undefined && invalidPath(params.draftId))) {
      await problem(request, reply, 404, "CHARACTER_DRAFT_NOT_FOUND", "Character draft not found");
      return false;
    }
    if (mutation) {
      const contentType = request.headers["content-type"];
      if (typeof contentType !== "string" || !JSON_TYPE.test(contentType)) {
        await problem(
          request,
          reply,
          415,
          "RPG_UNSUPPORTED_MEDIA_TYPE",
          "Character draft mutation requires application/json",
        );
        return false;
      }
    }
    return true;
  };

  app.post<{ Params: { campaignId: string }; Body: unknown }>(
    BASE,
    {
      exposeHeadRoute: false,
      onRequest: async (req, rep) => {
        await before(req, rep, true);
      },
      errorHandler: (_error, req, rep) =>
        problem(req, rep, 400, "RPG_INVALID_REQUEST", "Character draft request is invalid"),
    },
    async (request, reply) => {
      const body = createCharacterDraftHttpInputSchema.safeParse(request.body);
      if (!body.success)
        return problem(request, reply, 400, "RPG_INVALID_REQUEST", "Character draft request is invalid");
      try {
        const result = options
          .characterBuilderRepositoryAccessor()
          .createCharacterDraft(
            principalOf(request),
            request.params.campaignId,
            createCharacterDraftInputSchema.parse({ ...body.data, controllerPrincipalId: principalOf(request) }),
          );
        const draft = safeDraft(result.draft, request.params.campaignId);
        const projected = characterDraftHttpMutationResultSchema.safeParse({
          draft,
          receipt: receiptProjection(result.receipt as unknown as Record<string, unknown>),
        });
        if (!draft || !projected.success) throw new Error("invalid character draft projection");
        return reply.code(201).send(projected.data);
      } catch (error) {
        return mapFailure(request, reply, error);
      }
    },
  );

  app.get<{ Params: { campaignId: string } }>(
    BASE,
    {
      exposeHeadRoute: false,
      onRequest: async (req, rep) => {
        await before(req, rep, false);
      },
    },
    async (request, reply) => {
      try {
        const listed = characterDraftListHttpResponseSchema.safeParse(
          options
            .characterBuilderRepositoryAccessor()
            .listCharacterDrafts(principalOf(request), request.params.campaignId),
        );
        if (!listed.success) throw new Error("invalid character draft list projection");
        return reply.send(listed.data);
      } catch (error) {
        return mapFailure(request, reply, error);
      }
    },
  );

  app.post<{ Params: { campaignId: string; draftId: string }; Body: unknown }>(
    PREVIEW,
    {
      exposeHeadRoute: false,
      onRequest: async (req, rep) => {
        await before(req, rep, true);
      },
      errorHandler: (_error, req, rep) =>
        problem(req, rep, 400, "RPG_INVALID_REQUEST", "Character draft preview request is invalid"),
    },
    async (request, reply) => {
      const body = characterDraftPreviewHttpInputSchema.safeParse(request.body);
      if (!body.success)
        return problem(request, reply, 400, "RPG_INVALID_REQUEST", "Character draft preview request is invalid");
      try {
        const repository = options.characterBuilderRepositoryAccessor();
        const existing = safeDraft(
          repository.getCharacterDraft(principalOf(request), request.params.draftId),
          request.params.campaignId,
          request.params.draftId,
        );
        if (!existing) return problem(request, reply, 404, "CHARACTER_DRAFT_NOT_FOUND", "Character draft not found");
        const preview = characterDraftPreviewHttpResponseSchema.safeParse(
          repository.previewCharacterDraft(principalOf(request), request.params.draftId, body.data),
        );
        if (!preview.success) throw new Error("invalid character draft preview projection");
        return reply.send(preview.data);
      } catch (error) {
        return mapFailure(request, reply, error);
      }
    },
  );

  app.get<{ Params: { campaignId: string; draftId: string } }>(
    PRESETS,
    {
      exposeHeadRoute: false,
      onRequest: async (req, rep) => {
        await before(req, rep, false);
      },
    },
    async (request, reply) => {
      try {
        const repository = options.characterBuilderRepositoryAccessor();
        const existing = safeDraft(
          repository.getCharacterDraft(principalOf(request), request.params.draftId),
          request.params.campaignId,
          request.params.draftId,
        );
        if (!existing) return problem(request, reply, 404, "CHARACTER_DRAFT_NOT_FOUND", "Character draft not found");
        const presets = characterDraftPresetsHttpResponseSchema.safeParse(
          repository.getCharacterDraftPresets(principalOf(request), request.params.draftId),
        );
        if (!presets.success) throw new Error("invalid character draft presets projection");
        return reply.send(presets.data);
      } catch (error) {
        return mapFailure(request, reply, error);
      }
    },
  );

  app.get<{ Params: { campaignId: string; draftId: string } }>(
    DETAIL,
    {
      exposeHeadRoute: false,
      onRequest: async (req, rep) => {
        await before(req, rep, false);
      },
    },
    async (request, reply) => {
      try {
        const draft = safeDraft(
          options.characterBuilderRepositoryAccessor().getCharacterDraft(principalOf(request), request.params.draftId),
          request.params.campaignId,
          request.params.draftId,
        );
        return draft
          ? reply.send(draft)
          : problem(request, reply, 404, "CHARACTER_DRAFT_NOT_FOUND", "Character draft not found");
      } catch (error) {
        return mapFailure(request, reply, error);
      }
    },
  );

  app.patch<{ Params: { campaignId: string; draftId: string }; Body: unknown }>(
    DETAIL,
    {
      exposeHeadRoute: false,
      onRequest: async (req, rep) => {
        await before(req, rep, true);
      },
      errorHandler: (_error, req, rep) =>
        problem(req, rep, 400, "RPG_INVALID_REQUEST", "Character draft request is invalid"),
    },
    async (request, reply) => {
      const body = updateCharacterDraftHttpInputSchema.safeParse(request.body);
      if (!body.success)
        return problem(request, reply, 400, "RPG_INVALID_REQUEST", "Character draft request is invalid");
      try {
        const repository = options.characterBuilderRepositoryAccessor();
        // Bind the draft to the campaign before any mutation. The repository
        // update API is draft-ID based, so the route must perform this
        // authoritative ownership check itself rather than trust the path.
        const existing = safeDraft(
          repository.getCharacterDraft(principalOf(request), request.params.draftId),
          request.params.campaignId,
          request.params.draftId,
        );
        if (!existing) return problem(request, reply, 404, "CHARACTER_DRAFT_NOT_FOUND", "Character draft not found");
        const result = repository.updateCharacterDraft(principalOf(request), request.params.draftId, body.data);
        const draft = safeDraft(result.draft, request.params.campaignId, request.params.draftId);
        const projected = characterDraftHttpMutationResultSchema.safeParse({
          draft,
          receipt: receiptProjection(result.receipt as unknown as Record<string, unknown>),
        });
        if (!draft || !projected.success) throw new Error("invalid character draft projection");
        return reply.send(projected.data);
      } catch (error) {
        return mapFailure(request, reply, error);
      }
    },
  );

  app.post<{ Params: { campaignId: string; draftId: string }; Body: unknown }>(
    REROLL,
    {
      exposeHeadRoute: false,
      onRequest: async (req, rep) => {
        await before(req, rep, true);
      },
      errorHandler: (_error, req, rep) =>
        problem(req, rep, 400, "RPG_INVALID_REQUEST", "Character draft reroll request is invalid"),
    },
    async (request, reply) => {
      const body = rerollCharacterDraftHttpInputSchema.safeParse(request.body);
      if (!body.success)
        return problem(request, reply, 400, "RPG_INVALID_REQUEST", "Character draft reroll request is invalid");
      try {
        const repository = options.characterBuilderRepositoryAccessor();
        const existing = safeDraft(
          repository.getCharacterDraft(principalOf(request), request.params.draftId),
          request.params.campaignId,
          request.params.draftId,
        );
        if (!existing) return problem(request, reply, 404, "CHARACTER_DRAFT_NOT_FOUND", "Character draft not found");
        const result = repository.rerollCharacterDraft(principalOf(request), request.params.draftId, body.data);
        const draft = safeDraft(result.draft, request.params.campaignId, request.params.draftId);
        const projected = characterDraftHttpMutationResultSchema.safeParse({
          draft,
          receipt: receiptProjection(result.receipt as unknown as Record<string, unknown>),
        });
        if (!draft || !projected.success) throw new Error("invalid character draft reroll projection");
        return reply.send(projected.data);
      } catch (error) {
        return mapFailure(request, reply, error);
      }
    },
  );

  app.post<{ Params: { campaignId: string; draftId: string }; Body: unknown }>(
    FINALIZE,
    {
      exposeHeadRoute: false,
      onRequest: async (req, rep) => {
        await before(req, rep, true);
      },
      errorHandler: (_error, req, rep) =>
        problem(req, rep, 400, "RPG_INVALID_REQUEST", "Character draft finalization request is invalid"),
    },
    async (request, reply) => {
      const body = finalizeCharacterDraftHttpInputSchema.safeParse(request.body);
      if (!body.success)
        return problem(request, reply, 400, "RPG_INVALID_REQUEST", "Character draft finalization request is invalid");
      try {
        const repository = options.characterBuilderRepositoryAccessor();
        const existing = safeDraft(
          repository.getCharacterDraft(principalOf(request), request.params.draftId),
          request.params.campaignId,
          request.params.draftId,
        );
        if (!existing) return problem(request, reply, 404, "CHARACTER_DRAFT_NOT_FOUND", "Character draft not found");
        const result = characterDraftFinalizationResultSchema.safeParse(
          repository.finalizeCharacterDraft(principalOf(request), request.params.draftId, body.data),
        );
        if (
          !result.success ||
          result.data.draft.campaignId !== request.params.campaignId ||
          result.data.draft.id !== request.params.draftId ||
          result.data.receipt.draftId !== request.params.draftId
        )
          throw new Error("invalid character draft finalization projection");
        const aggregate = repository.getCampaignCharacter(
          principalOf(request),
          request.params.campaignId,
          result.data.receipt.campaignCharacterId,
        );
        if (!aggregate) throw new Error("finalized character is unavailable");
        const { campaignCharacter, sheet, actor } = aggregate.projection;
        if (
          campaignCharacter.id !== result.data.receipt.campaignCharacterId ||
          sheet.id !== result.data.receipt.sheetId ||
          actor.id !== result.data.receipt.actorId
        ) {
          throw new Error("finalized character does not match receipt");
        }
        const health = repository
          .listActorResources(principalOf(request), request.params.campaignId, actor.id)
          .find((resource) => resource.name === "health");
        const projected = characterDraftHttpFinalizationResultSchema.safeParse({
          character: {
            id: campaignCharacter.id,
            createdAt: campaignCharacter.createdAt,
            updatedAt: campaignCharacter.updatedAt,
          },
          sheet: {
            id: sheet.id,
            race: sheet.race,
            background: sheet.background,
            classes: sheet.classes,
            attributes: sheet.attributes,
            proficiencies: sheet.proficiencies,
            choices: sheet.choices,
            createdAt: sheet.createdAt,
            updatedAt: sheet.updatedAt,
          },
          resources: health ? [{ name: health.name, current: health.current, max: health.max }] : [],
          receipt: {
            idempotencyKey: result.data.receipt.idempotencyKey,
            revisionBefore: result.data.receipt.revisionBefore,
            revisionAfter: result.data.receipt.revisionAfter,
            occurredAt: result.data.receipt.occurredAt,
            derived: result.data.receipt.derived,
            startingGrants: result.data.receipt.startingGrants,
          },
        });
        if (!projected.success) throw new Error("invalid public character finalization projection");
        return reply.code(201).send(projected.data);
      } catch (error) {
        return mapFailure(request, reply, error);
      }
    },
  );
};
