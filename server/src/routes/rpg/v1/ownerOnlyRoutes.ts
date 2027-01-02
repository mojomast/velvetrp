import type { FastifyInstance, onRequestHookHandler } from "fastify";
import { requireLocalOwner } from "../../../http/requestPrincipal.js";

/**
 * Tools for making a world, which act as the local owner whoever asks. The play screen does not use them, so nobody
 * else may: an invited player is refused, and so is anybody unknown where remote sign-in is required. Paths are
 * relative to the RPG prefix. Do not add to them; a new route asks who is asking instead.
 */
export const OWNER_ONLY_RPG_ROUTES: ReadonlySet<string> = new Set([
  "GET /campaign-content-drafts/:draftId",
  "GET /campaigns/:campaignId/export",
  "GET /campaigns/:campaignId/generated-foundation",
  "GET /campaigns/:campaignId/npcs/:npcId/companion-administration",
  "GET /campaigns/:campaignId/published-materials",
  "GET /campaigns/:campaignId/rooms/:sessionId/activation-readiness",
  "GET /campaigns/:campaignId/starting-location",
  "GET /campaigns/:campaignId/story",
  "GET /generation-drafts/:draftId",
  "PATCH /campaigns/:campaignId",
  "POST /campaign-content-drafts",
  "POST /campaign-content-drafts/:draftId/apply",
  "POST /campaign-content-drafts/reconcile",
  "POST /campaign-imports",
  "POST /campaign-imports/:importId/apply",
  "POST /campaigns",
  "POST /campaigns/:campaignId/characters",
  "POST /campaigns/:campaignId/encounter-plans",
  "POST /campaigns/:campaignId/encounter-reward-previews",
  "POST /campaigns/:campaignId/material-publications",
  "POST /campaigns/:campaignId/npc-selections",
  "POST /campaigns/:campaignId/npcs/:npcId/companion-administration/commands",
  "POST /campaigns/:campaignId/region-packs",
  "POST /campaigns/:campaignId/rooms/:sessionId/activation-commands",
  "POST /campaigns/:campaignId/rooms/:sessionId/actors/:actorId/freeform-encounter-commands",
  "POST /campaigns/:campaignId/rooms/:sessionId/actors/:actorId/freeform-lore-commands",
  "POST /campaigns/:campaignId/rooms/:sessionId/actors/:actorId/freeform-npc-commands",
  "POST /campaigns/:campaignId/rooms/:sessionId/actors/:actorId/freeform-travel-commands",
  "POST /campaigns/:campaignId/starting-location-commands",
  "POST /campaigns/:campaignId/storylines",
  "POST /generation-drafts",
  "POST /generation-drafts/:draftId/apply",
  "POST /quick-adventures",
  "POST /storylines/:storylineId/commands",
  "PUT /campaigns/:campaignId/mechanics-starter-setup",
  "PUT /campaigns/:campaignId/rooms",
  "PUT /campaigns/:campaignId/starter-setup",
]);

/** Call at the top of the RPG plugin, before any route is added, so that every listed route checks for the owner first. */
export function guardOwnerOnlyRoutes(app: FastifyInstance): void {
  const base = app.prefix;
  app.addHook("onRoute", (route) => {
    const path = route.url.startsWith(base) ? route.url.slice(base.length) : route.url;
    const methods = [route.method].flat().map((method) => (method === "HEAD" ? "GET" : method));
    if (!methods.some((method) => OWNER_ONLY_RPG_ROUTES.has(`${method} ${path}`))) return;
    const existing = route.onRequest;
    const guard = requireLocalOwner as onRequestHookHandler;
    route.onRequest = existing === undefined ? [guard] : [guard, ...[existing].flat()];
  });
}
