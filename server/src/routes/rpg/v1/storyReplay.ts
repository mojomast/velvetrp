import {
  MAX_REPLAY_TURNS,
  campaignSessionAttachmentSchema,
  resourceIdSchema,
  storyReplaySchema,
  type StoryReplay,
} from "@velvet/contracts";
import type { FastifyPluginAsync } from "fastify";
import { readRpgFeatureFlags } from "../../../features.js";
import { sendApiProblem } from "../../../http/problem.js";
import { getRequestPrincipal } from "../../../http/requestPrincipal.js";
import { AdventureTurnUnavailableError } from "../../../repo/adventureTurn/errors.js";
import { WHOLE_STORY } from "../../../repo/adventureTurn/read.js";
import type { WorldRepository } from "../../../repo/worldRepo.js";
import { changesOfTurn } from "./adventureTurns.js";

const REPLAY = "/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/replay";
const sessionIdSchema = campaignSessionAttachmentSchema.shape.sessionId;
/** A long story takes a while to read back; other players get their turn after every few of its turns. */
const BREATH = 8;

type TurnReader = Parameters<typeof changesOfTurn>[0];
export type StoryReplayHttpRepository = Pick<WorldRepository, "getStoryRecord"> & TurnReader;
export interface StoryReplayHttpOptions {
  storyReplayRepositoryAccessor: () => StoryReplayHttpRepository;
}

/** The story as this player has read it, with where everybody was after each turn. */
export async function readStoryReplay(
  repo: StoryReplayHttpRepository,
  principalId: string,
  campaignId: string,
  sessionId: string,
): Promise<StoryReplay | null> {
  const all = repo.getAdventureTurnTranscript(principalId, campaignId, sessionId, WHOLE_STORY);
  const told = all.slice(-MAX_REPLAY_TURNS);
  const changed: ReturnType<typeof changesOfTurn>[] = [];
  for (const [index, turn] of told.entries()) {
    if (index % BREATH === BREATH - 1) await new Promise((resolve) => setImmediate(resolve));
    changed.push(changesOfTurn(repo, principalId, turn.turnId));
  }
  const record = repo.getStoryRecord(
    principalId,
    campaignId,
    sessionId,
    told.map((turn, index) => ({
      turnId: turn.turnId,
      actorId: turn.actorId,
      text: [turn.declaration, turn.narration, ...(changed[index]!.changes ?? [])].join("\n"),
    })),
  );
  if (!record) return null;
  const at = new Map(told.map((turn, index) => [turn.turnId, index]));
  return {
    ...record,
    cut: all.length > told.length,
    turns: record.turns.map(({ turnId, ...turn }) => {
      const index = at.get(turnId)!;
      const { changes = [], changeKinds = [], roll } = changed[index]!;
      return {
        ...turn,
        say: told[index]!.declaration,
        told: told[index]!.narration,
        at: told[index]!.completedAt,
        roll: roll ?? null,
        changes: changes.map((text, line) => ({ text, kind: changeKinds[line] ?? "world" })),
      };
    }),
  };
}

export const storyReplayHttpRoutes: FastifyPluginAsync<StoryReplayHttpOptions> = async (app, options) => {
  app.get<{ Params: { campaignId: string; sessionId: string } }>(
    "/campaigns/:campaignId/rooms/:sessionId/replay",
    { exposeHeadRoute: false },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      const instance = REPLAY;
      const flags = readRpgFeatureFlags();
      if (!flags.campaign || !flags.mechanics)
        return sendApiProblem(request, reply, 404, "RPG_ROUTE_NOT_FOUND", "RPG route not found", { instance });
      const campaignId = resourceIdSchema.safeParse(request.params.campaignId);
      const sessionId = sessionIdSchema.safeParse(request.params.sessionId);
      if (!campaignId.success || !sessionId.success || (request.raw.url ?? "").includes("?"))
        return sendApiProblem(request, reply, 400, "RPG_INVALID_REQUEST", "Request is invalid", { instance });
      const principalId = getRequestPrincipal(request);
      if (principalId === null)
        return sendApiProblem(request, reply, 401, "RPG_AUTHENTICATION_REQUIRED", "Authentication required", {
          instance,
        });
      const missing = () =>
        sendApiProblem(request, reply, 404, "RPG_CAMPAIGN_NOT_FOUND", "Campaign not found", { instance });
      try {
        const replay = await readStoryReplay(
          options.storyReplayRepositoryAccessor(),
          principalId,
          campaignId.data,
          sessionId.data,
        );
        return replay ? reply.code(200).send(storyReplaySchema.parse(replay)) : missing();
      } catch (error) {
        if (error instanceof AdventureTurnUnavailableError) return missing();
        request.log.error({ operation: "story-replay" }, "RPG story replay read failed");
        return sendApiProblem(request, reply, 500, "RPG_INTERNAL_ERROR", "The operation could not be completed", {
          instance,
        });
      }
    },
  );
};
