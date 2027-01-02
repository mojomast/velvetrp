import {
  campaignInviteCreateResponseSchema,
  campaignInviteRedeemRequestSchema,
  campaignInviteRedeemResponseSchema,
  resourceIdSchema,
  roomSeatsSchema,
  takeSeatRequestSchema,
  takeSeatResponseSchema,
  type CampaignInviteCreateResponse,
  type CampaignInviteRedeemResponse,
  type RoomSeats,
  type TakeSeatRequest,
} from "@velvet/contracts";
import { ApiInputError, errorFromResponse } from "./api";
import { rememberInviteMade } from "./roleplay/JoinLink";
import { createClientId } from "./utils/clientId";

/** Calls for playing together: who is writing, seats and invites. Kept apart from api.ts so each part stays small. */

const part = (value: string) => encodeURIComponent(value);

/**
 * Tells the table that this person is writing for a hero they play. The server remembers it for a few seconds and
 * never learns what they write. Nothing comes back.
 */
export async function tellTyping(campaignId: string, sessionId: string, actorId: string): Promise<void> {
  const response = await fetch(
    `/api/rpg/v1/campaigns/${part(campaignId)}/rooms/${part(sessionId)}/actors/${part(actorId)}/typing`,
    { method: "POST", cache: "no-store" },
  );
  if (!response.ok) throw new Error(`Writing was not told (${response.status})`);
}

// Inviting a friend, joining with the link, and taking a hero.

const campaignPart = (value: string) => {
  const parsed = resourceIdSchema.safeParse(value);
  if (!parsed.success) throw new ApiInputError();
  return part(parsed.data);
};
const roomPath = (campaignId: string, sessionId: string) => {
  if (sessionId.length === 0 || sessionId.length > 200) throw new ApiInputError();
  return `/api/rpg/v1/campaigns/${campaignPart(campaignId)}/rooms/${part(sessionId)}`;
};

async function sendJson(path: string, init: RequestInit): Promise<unknown> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined) headers.set("Content-Type", "application/json");
  const response = await fetch(path, { ...init, headers, cache: "no-store" });
  if (!response.ok) throw await errorFromResponse(response);
  if (response.status !== 200) throw new Error("The answer was not confirmed");
  return response.json();
}

/** Makes a one-use link that lets somebody join this game as a player. */
export async function createPlayerInvite(
  campaignId: string,
  expectedRevision: number,
  idempotencyKey = `invite-${createClientId()}`,
): Promise<CampaignInviteCreateResponse> {
  const body = await sendJson(`/api/rpg/v1/campaigns/${campaignPart(campaignId)}/invites`, {
    method: "POST",
    body: JSON.stringify({ role: "player", expectedRevision, idempotencyKey }),
  });
  const invite = campaignInviteCreateResponseSchema.parse(body);
  // So that opening the link in this same browser warns before it turns the owner into the new player.
  rememberInviteMade(campaignId);
  return invite;
}

/** Uses up an invite. The server answers with a sign-in cookie for this browser. */
export async function redeemInvite(token: string, name?: string): Promise<CampaignInviteRedeemResponse> {
  const parsed = campaignInviteRedeemRequestSchema.safeParse(name === undefined ? { token } : { token, name });
  if (!parsed.success) throw new ApiInputError();
  const body = await sendJson("/api/rpg/v1/invites/redeem", {
    method: "POST",
    credentials: "same-origin",
    body: JSON.stringify(parsed.data),
  });
  return campaignInviteRedeemResponseSchema.parse(body);
}

/** The heroes somebody who just joined can play here. */
export async function getRoomSeats(campaignId: string, sessionId: string): Promise<RoomSeats> {
  return roomSeatsSchema.parse(await sendJson(`${roomPath(campaignId, sessionId)}/seats`, { method: "GET" }));
}

/** Takes a hero nobody plays, or brings one the player made. */
export async function takeRoomSeat(
  campaignId: string,
  sessionId: string,
  input: TakeSeatRequest,
): Promise<{ actorId: string }> {
  const parsed = takeSeatRequestSchema.safeParse(input);
  if (!parsed.success) throw new ApiInputError();
  const body = await sendJson(`${roomPath(campaignId, sessionId)}/seat-commands`, {
    method: "POST",
    body: JSON.stringify(parsed.data),
  });
  return takeSeatResponseSchema.parse(body);
}
