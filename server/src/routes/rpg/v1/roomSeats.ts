import {
  campaignSessionAttachmentSchema,
  resourceIdSchema,
  roomSeatsSchema,
  takeSeatRequestSchema,
  takeSeatResponseSchema,
} from "@velvet/contracts";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { readRpgFeatureFlags } from "../../../features.js";
import { sendApiProblem } from "../../../http/problem.js";
import {
  canIssueSessions,
  principalOf,
  requireRequestPrincipal,
  requiresSignIn,
} from "../../../http/requestPrincipal.js";
import { mayTellOfTyping, setTyping } from "../../../http/typing.js";
import { SeatTakenError, SeatUnavailableError } from "../../../repo/worldState/seats.js";
import type { WorldRepository } from "../../../repo/worldRepo.js";

const ROOM = "/campaigns/:campaignId/rooms/:sessionId";
const JSON_TYPE = /^application\/json\b/iu;
const sessionIdSchema = campaignSessionAttachmentSchema.shape.sessionId;
type Params = { campaignId: string; sessionId: string; actorId?: string };

export type RoomSeatsHttpRepository = Pick<WorldRepository, "getRoomSeats" | "takeRoomSeat" | "playsHeroHere">;

const missing = (request: FastifyRequest, reply: FastifyReply) =>
  sendApiProblem(request, reply, 404, "RPG_ROOM_NOT_FOUND", "There is nothing here for you");
const invalid = (request: FastifyRequest, reply: FastifyReply) =>
  sendApiProblem(request, reply, 400, "RPG_INVALID_REQUEST", "Request is invalid");

/** Joining a room: the heroes a newcomer can play, taking one, and telling the others that you are writing. */
export const roomSeatsHttpRoutes: FastifyPluginAsync<{
  roomSeatsRepositoryAccessor: () => RoomSeatsHttpRepository;
}> = async (app, options) => {
  app.addHook("onRequest", requireRequestPrincipal);
  app.addHook("onRequest", async (request, reply) => {
    reply.header("cache-control", "private, no-store");
    const flags = readRpgFeatureFlags();
    if (!flags.campaign || !flags.mechanics)
      return sendApiProblem(request, reply, 404, "RPG_ROUTE_NOT_FOUND", "RPG route not found");
    const { campaignId, sessionId, actorId } = request.params as Params;
    if (
      (request.raw.url ?? "").includes("?") ||
      !resourceIdSchema.safeParse(campaignId).success ||
      !sessionIdSchema.safeParse(sessionId).success ||
      (actorId !== undefined && !resourceIdSchema.safeParse(actorId).success)
    )
      return invalid(request, reply);
  });
  const errorHandler = (_error: Error, request: FastifyRequest, reply: FastifyReply) => invalid(request, reply);
  const failed = (request: FastifyRequest, reply: FastifyReply) => {
    request.log.error({ operation: "room-seats" }, "RPG room seat operation failed");
    return sendApiProblem(request, reply, 500, "RPG_INTERNAL_ERROR", "The operation could not be completed");
  };

  app.get<{ Params: Params }>(`${ROOM}/seats`, { exposeHeadRoute: false }, async (request, reply) => {
    const { campaignId, sessionId } = request.params;
    try {
      const seats = options.roomSeatsRepositoryAccessor().getRoomSeats(principalOf(request), campaignId, sessionId);
      if (!seats) return missing(request, reply);
      return reply.send(
        roomSeatsSchema.parse({ ...seats, invites: canIssueSessions(), invitesSafe: requiresSignIn() }),
      );
    } catch {
      return failed(request, reply);
    }
  });

  app.post<{ Params: Params; Body: unknown }>(`${ROOM}/seat-commands`, { errorHandler }, async (request, reply) => {
    const { campaignId, sessionId } = request.params;
    // A page of another site can send a form to this address, but not this type.
    if (!JSON_TYPE.test(request.headers["content-type"] ?? ""))
      return sendApiProblem(request, reply, 415, "RPG_UNSUPPORTED_MEDIA_TYPE", "Expected application/json");
    const body = takeSeatRequestSchema.safeParse(request.body);
    if (!body.success) return invalid(request, reply);
    try {
      const seat = options
        .roomSeatsRepositoryAccessor()
        .takeRoomSeat(principalOf(request), campaignId, sessionId, body.data);
      return reply.send(takeSeatResponseSchema.parse(seat));
    } catch (error) {
      if (error instanceof SeatUnavailableError) return missing(request, reply);
      if (error instanceof SeatTakenError)
        return sendApiProblem(request, reply, 409, "RPG_SEAT_TAKEN", "This hero cannot be taken now");
      return failed(request, reply);
    }
  });

  app.post<{ Params: Params & { actorId: string } }>(
    `${ROOM}/actors/:actorId/typing`,
    { errorHandler },
    async (request, reply) => {
      const { campaignId, sessionId, actorId } = request.params;
      if (request.body !== undefined && request.body !== null) return invalid(request, reply);
      const principalId = principalOf(request);
      if (!mayTellOfTyping(principalId))
        return sendApiProblem(request, reply, 429, "RPG_TOO_MANY_REQUESTS", "Too many requests");
      try {
        if (!options.roomSeatsRepositoryAccessor().playsHeroHere(principalId, campaignId, sessionId, actorId))
          return missing(request, reply);
        setTyping(campaignId, sessionId, actorId);
        return reply.code(204).send();
      } catch {
        return failed(request, reply);
      }
    },
  );
};
