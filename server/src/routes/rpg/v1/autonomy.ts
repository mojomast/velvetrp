import {
  campaignAutonomySchema,
  campaignSessionAttachmentSchema,
  resourceIdSchema,
  setCampaignAutonomyRequestSchema,
  storySoFarResponseSchema,
  worldStateProjectionSchema,
} from "@velvet/contracts";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { readRpgFeatureFlags } from "../../../features.js";
import { sendApiProblem } from "../../../http/problem.js";
import { getRequestPrincipal } from "../../../http/requestPrincipal.js";
import {
  WorldAuthorizationError,
  WorldStaleError,
  WorldUnavailableError,
  type WorldRepository,
} from "../../../repo/worldRepo.js";

const LOCAL_OWNER = "local-owner";
const APPLICATION_JSON = /^application\/json(?:\s*;\s*charset\s*=\s*(?:[!#$%&'*+.^_`|~0-9A-Za-z-]+|"[^"]+"))?\s*$/i;
const sessionIdSchema = campaignSessionAttachmentSchema.shape.sessionId;
const AUTONOMY = "/api/rpg/v1/campaigns/:campaignId/autonomy";
const WORLD_STATE = "/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/world-state";
const STORY = "/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/story-so-far";

export type AutonomyHttpRepository = Pick<
  WorldRepository,
  "getCampaignAutonomy" | "setCampaignAutonomy" | "getRoomWorldState" | "getStorySoFar"
>;
export interface AutonomyHttpOptions {
  autonomyRepositoryAccessor: () => AutonomyHttpRepository;
}

/** Feature gate, query and media-type checks shared by these routes. */
const guardRequest = (instance: string) => async (request: FastifyRequest, reply: FastifyReply) => {
  reply.header("cache-control", "no-store");
  const flags = readRpgFeatureFlags();
  if (!flags.campaign || !flags.mechanics)
    return sendApiProblem(request, reply, 404, "RPG_ROUTE_NOT_FOUND", "RPG route not found", { instance });
  if ((request.raw.url ?? request.url).includes("?"))
    return sendApiProblem(request, reply, 400, "RPG_INVALID_REQUEST", "Query parameters are not accepted", {
      instance,
    });
  const contentType = request.headers["content-type"];
  if (request.method === "PUT" && (typeof contentType !== "string" || !APPLICATION_JSON.test(contentType)))
    return sendApiProblem(request, reply, 415, "RPG_UNSUPPORTED_MEDIA_TYPE", "application/json is required", {
      instance,
    });
};

function failure(request: FastifyRequest, reply: FastifyReply, error: unknown, instance: string) {
  if (error instanceof WorldAuthorizationError || error instanceof WorldUnavailableError)
    return sendApiProblem(request, reply, 404, "RPG_CAMPAIGN_NOT_FOUND", "Campaign not found", { instance });
  if (error instanceof WorldStaleError)
    return sendApiProblem(request, reply, 409, "RPG_AUTONOMY_STALE", "Autonomy settings are stale; refresh them", {
      instance,
    });
  request.log.error({ method: request.method, route: request.routeOptions.url }, "RPG autonomy operation failed");
  return sendApiProblem(request, reply, 500, "RPG_INTERNAL_ERROR", "The operation could not be completed", {
    instance,
  });
}

const invalid = (request: FastifyRequest, reply: FastifyReply, instance: string) =>
  sendApiProblem(request, reply, 400, "RPG_INVALID_REQUEST", "Request is invalid", { instance });

/** Campaign autonomy settings and the player-safe living-world projection. */
export const autonomyHttpRoutes: FastifyPluginAsync<AutonomyHttpOptions> = async (app, options) => {
  app.get<{ Params: { campaignId: string } }>(
    "/campaigns/:campaignId/autonomy",
    { exposeHeadRoute: false, onRequest: guardRequest(AUTONOMY) },
    async (request, reply) => {
      const campaignId = resourceIdSchema.safeParse(request.params.campaignId);
      if (!campaignId.success) return invalid(request, reply, AUTONOMY);
      try {
        const result = options.autonomyRepositoryAccessor().getCampaignAutonomy(LOCAL_OWNER, campaignId.data);
        return reply.code(200).send(campaignAutonomySchema.parse(result));
      } catch (error) {
        return failure(request, reply, error, AUTONOMY);
      }
    },
  );

  app.put<{ Params: { campaignId: string }; Body: unknown }>(
    "/campaigns/:campaignId/autonomy",
    {
      onRequest: guardRequest(AUTONOMY),
      errorHandler: (_error, request, reply) => invalid(request, reply, AUTONOMY),
    },
    async (request, reply) => {
      const campaignId = resourceIdSchema.safeParse(request.params.campaignId);
      const body = setCampaignAutonomyRequestSchema.safeParse(request.body);
      if (!campaignId.success || !body.success) return invalid(request, reply, AUTONOMY);
      try {
        const result = options
          .autonomyRepositoryAccessor()
          .setCampaignAutonomy(LOCAL_OWNER, campaignId.data, body.data);
        return reply.code(200).send(campaignAutonomySchema.parse(result));
      } catch (error) {
        return failure(request, reply, error, AUTONOMY);
      }
    },
  );

  app.get<{ Params: { campaignId: string; sessionId: string } }>(
    "/campaigns/:campaignId/rooms/:sessionId/world-state",
    { exposeHeadRoute: false, onRequest: guardRequest(WORLD_STATE) },
    async (request, reply) => {
      const campaignId = resourceIdSchema.safeParse(request.params.campaignId);
      const sessionId = sessionIdSchema.safeParse(request.params.sessionId);
      if (!campaignId.success || !sessionId.success) return invalid(request, reply, WORLD_STATE);
      try {
        const result = options
          .autonomyRepositoryAccessor()
          .getRoomWorldState(LOCAL_OWNER, campaignId.data, sessionId.data);
        return reply.code(200).send(worldStateProjectionSchema.parse(result));
      } catch (error) {
        return failure(request, reply, error, WORLD_STATE);
      }
    },
  );

  app.get<{ Params: { campaignId: string; sessionId: string } }>(
    "/campaigns/:campaignId/rooms/:sessionId/story-so-far",
    { exposeHeadRoute: false, onRequest: guardRequest(STORY) },
    async (request, reply) => {
      const campaignId = resourceIdSchema.safeParse(request.params.campaignId);
      const sessionId = sessionIdSchema.safeParse(request.params.sessionId);
      if (!campaignId.success || !sessionId.success) return invalid(request, reply, STORY);
      const principalId = getRequestPrincipal(request);
      if (principalId === null)
        return sendApiProblem(request, reply, 401, "RPG_AUTHENTICATION_REQUIRED", "Authentication required", {
          instance: STORY,
        });
      try {
        const result = options.autonomyRepositoryAccessor().getStorySoFar(principalId, campaignId.data, sessionId.data);
        return reply.code(200).send(storySoFarResponseSchema.parse({ story: result }));
      } catch (error) {
        return failure(request, reply, error, STORY);
      }
    },
  );
};
