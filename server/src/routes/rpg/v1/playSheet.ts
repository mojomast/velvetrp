import { campaignSessionAttachmentSchema, playSheetSchema, resourceIdSchema } from "@velvet/contracts";
import type { FastifyPluginAsync } from "fastify";
import { readRpgFeatureFlags } from "../../../features.js";
import { sendApiProblem } from "../../../http/problem.js";
import { getRequestPrincipal } from "../../../http/requestPrincipal.js";
import type { WorldRepository } from "../../../repo/worldRepo.js";

const PLAY_SHEET = "/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/actors/:actorId/play-sheet";
const sessionIdSchema = campaignSessionAttachmentSchema.shape.sessionId;

export type PlaySheetHttpRepository = Pick<WorldRepository, "getPlaySheet">;
export interface PlaySheetHttpOptions {
  playSheetRepositoryAccessor: () => PlaySheetHttpRepository;
}

/** The character sheet a hero is played from. Players see their own, whoever runs the game sees every one. */
export const playSheetHttpRoutes: FastifyPluginAsync<PlaySheetHttpOptions> = async (app, options) => {
  app.get<{ Params: { campaignId: string; sessionId: string; actorId: string } }>(
    "/campaigns/:campaignId/rooms/:sessionId/actors/:actorId/play-sheet",
    { exposeHeadRoute: false },
    async (request, reply) => {
      reply.header("cache-control", "private, no-store");
      const instance = PLAY_SHEET;
      const flags = readRpgFeatureFlags();
      if (!flags.campaign || !flags.mechanics)
        return sendApiProblem(request, reply, 404, "RPG_ROUTE_NOT_FOUND", "RPG route not found", { instance });
      const campaignId = resourceIdSchema.safeParse(request.params.campaignId);
      const sessionId = sessionIdSchema.safeParse(request.params.sessionId);
      const actorId = resourceIdSchema.safeParse(request.params.actorId);
      if (!campaignId.success || !sessionId.success || !actorId.success || (request.raw.url ?? "").includes("?"))
        return sendApiProblem(request, reply, 400, "RPG_INVALID_REQUEST", "Request is invalid", { instance });
      const principalId = getRequestPrincipal(request);
      if (principalId === null)
        return sendApiProblem(request, reply, 401, "RPG_AUTHENTICATION_REQUIRED", "Authentication required", {
          instance,
        });
      try {
        const sheet = options
          .playSheetRepositoryAccessor()
          .getPlaySheet(principalId, campaignId.data, sessionId.data, actorId.data);
        if (!sheet)
          return sendApiProblem(request, reply, 404, "RPG_ACTOR_GAMEPLAY_SHEET_NOT_FOUND", "Character not found", {
            instance,
          });
        return reply.code(200).send(playSheetSchema.parse(sheet));
      } catch {
        request.log.error({ operation: "play-sheet" }, "RPG play sheet read failed");
        return sendApiProblem(request, reply, 500, "RPG_INTERNAL_ERROR", "The operation could not be completed", {
          instance,
        });
      }
    },
  );
};
