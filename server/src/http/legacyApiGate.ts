import type { FastifyReply, FastifyRequest } from "fastify";
import { getDb } from "../repo/db/connection.js";
import { getRequestPrincipal, LOCAL_OWNER_PRINCIPAL_ID } from "./requestPrincipal.js";

/**
 * The routes outside `/api/rpg/v1` come from the single-user app: characters, chats, memories, lore, prompt templates,
 * provider settings and keys, usage, and the voice studio. They know only the owner and act as the owner whoever asks.
 * This gate keeps them for the owner. An invited player gets no more than the play screen needs: the rooms and voice of
 * a game they belong to, a persona of their own for a new hero, and libraries that hold only their own things.
 */
const OPEN = new Set(["/api/health", "/api/features"]);
const VOICE = /^\/api\/campaigns\/([^/]+)\/voice(\/.*)?$/u;
const ROOM = /^\/api\/sessions\/([^/]+)(\/messages)?$/u;

function segment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function isCampaignMember(principalId: string, campaignId: string): boolean {
  return (
    getDb()
      .prepare("SELECT 1 FROM campaign_memberships WHERE campaign_id=? AND principal_id=?")
      .get(campaignId, principalId) !== undefined
  );
}

function isRoomMember(principalId: string, sessionId: string): boolean {
  return (
    getDb()
      .prepare(
        `SELECT 1 FROM campaign_sessions room JOIN campaign_memberships member ON member.campaign_id=room.campaign_id
         WHERE room.session_id=? AND member.principal_id=?`,
      )
      .get(sessionId, principalId) !== undefined
  );
}

function isMemberOfAnyGame(principalId: string): boolean {
  return getDb().prepare("SELECT 1 FROM campaign_memberships WHERE principal_id=?").get(principalId) !== undefined;
}

/** The personas behind the heroes, and heroes in the making, that this person plays. */
export function personasPlayedBy(principalId: string): Set<string> {
  const rows = getDb()
    .prepare(
      `SELECT persona_id id FROM character_drafts_v19 WHERE controller_principal_id=?
       UNION SELECT hero.character_id FROM campaign_characters hero
       JOIN campaign_actors actor ON actor.campaign_id=hero.campaign_id AND actor.campaign_character_id=hero.id
       JOIN campaign_actor_private_state seat ON seat.actor_id=actor.id
       WHERE seat.controller_principal_id=?`,
    )
    .all(principalId, principalId) as { id: string }[];
  return new Set(rows.map(({ id }) => id));
}

/** What a member of the game may do with its voice: hear it. Casting and scripts stay with the owner. */
function isVoiceListening(method: string, rest: string): boolean {
  if (rest === "") return method === "GET";
  if (rest === "/play") return method === "POST";
  if (/^\/jobs\/[^/]+$/u.test(rest)) return method === "GET" || method === "DELETE";
  return /^\/jobs\/[^/]+\/audio\/[^/]+$/u.test(rest) && method === "GET";
}

export async function legacyApiGate(request: FastifyRequest, reply: FastifyReply) {
  const path = (request.raw.url ?? request.url).split("?", 1)[0]!;
  if (!path.startsWith("/api/") || path === "/api/rpg/v1" || path.startsWith("/api/rpg/v1/")) return;
  const method = request.method === "HEAD" ? "GET" : request.method;
  if (method === "GET" && OPEN.has(path)) return;
  const principalId = getRequestPrincipal(request);
  if (principalId === LOCAL_OWNER_PRINCIPAL_ID) return;
  reply.header("cache-control", "private, no-store");
  if (principalId === null) return reply.code(401).send({ error: "Authentication required" });

  const voice = VOICE.exec(path);
  if (voice) {
    const campaignId = segment(voice[1]!);
    if (!isVoiceListening(method, voice[2] ?? ""))
      return reply.code(403).send({ error: "Only the owner of this game can do this" });
    if (campaignId === null || !isCampaignMember(principalId, campaignId))
      return reply.code(404).send({ error: "Campaign voice unavailable" });
    return;
  }
  // Joining a game means making a persona for the hero; the list shows only the player's own (see `personasPlayedBy`).
  if (path === "/api/characters" && (method === "GET" || (method === "POST" && isMemberOfAnyGame(principalId)))) return;
  if (method === "GET" && path === "/api/sessions") return reply.send({ sessions: [] });
  const room = ROOM.exec(path);
  if (room && method === "GET") {
    const sessionId = segment(room[1]!);
    if (sessionId === null || !isRoomMember(principalId, sessionId))
      return reply.code(404).send({ error: "session not found" });
    return;
  }
  return reply.code(403).send({ error: "Only the owner of this game can do this" });
}
