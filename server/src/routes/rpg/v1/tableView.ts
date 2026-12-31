import { campaignSessionAttachmentSchema, resourceIdSchema, tableViewSchema } from "@velvet/contracts";
import type { FastifyPluginAsync } from "fastify";
import { readRpgFeatureFlags } from "../../../features.js";
import { sendApiProblem } from "../../../http/problem.js";
import { getRequestPrincipal } from "../../../http/requestPrincipal.js";
import { isTyping } from "../../../http/typing.js";
import type { WorldRepository } from "../../../repo/worldRepo.js";

const TABLE_VIEW = "/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/actors/:actorId/table-view";
const sessionIdSchema = campaignSessionAttachmentSchema.shape.sessionId;

export type TableViewHttpRepository = Pick<WorldRepository, "getTableView">;
export interface TableViewHttpOptions {
  tableViewRepositoryAccessor: () => TableViewHttpRepository;
}

/** The one read behind the play screen. Each signed-in player sees it as themselves. */
export const tableViewHttpRoutes: FastifyPluginAsync<TableViewHttpOptions> = async (app, options) => {
  app.get<{ Params: { campaignId: string; sessionId: string; actorId: string } }>(
    "/campaigns/:campaignId/rooms/:sessionId/actors/:actorId/table-view",
    { exposeHeadRoute: false },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      const instance = TABLE_VIEW;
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
        const view = options
          .tableViewRepositoryAccessor()
          .getTableView(principalId, campaignId.data, sessionId.data, actorId.data);
        if (!view)
          return sendApiProblem(request, reply, 404, "RPG_CAMPAIGN_NOT_FOUND", "Campaign not found", { instance });
        const party = view.party.map((hero) =>
          !hero.you && isTyping(campaignId.data, sessionId.data, hero.actorId) ? { ...hero, typing: true } : hero,
        );
        return reply.code(200).send(tableViewSchema.parse({ ...view, party }));
      } catch {
        request.log.error({ operation: "table-view" }, "RPG table view read failed");
        return sendApiProblem(request, reply, 500, "RPG_INTERNAL_ERROR", "The operation could not be completed", {
          instance,
        });
      }
    },
  );
};
