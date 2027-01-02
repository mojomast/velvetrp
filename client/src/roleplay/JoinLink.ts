import { campaignInviteTokenSchema, resourceIdSchema } from "@velvet/contracts";

/**
 * An invite link: `#/join/<campaign>/<room>/<token>`. Everything sits after the `#`, which a browser never sends to the
 * server, so the token stays out of the server's logs. The campaign and room are not secrets: they only say where to
 * go once the invite has been used, and the server still decides who may see them.
 */
export interface JoinLink {
  campaignId: string;
  sessionId: string;
  token: string;
}

const PREFIX = "#/join/";

/** True for any address that was meant as an invite, even a broken one. */
export const isJoinRoute = (hash: string): boolean => hash === "#/join" || hash.startsWith(PREFIX);

/** Reads an invite link, or null when any part of it is missing or wrong. */
export function parseJoinLink(hash: string): JoinLink | null {
  if (!hash.startsWith(PREFIX)) return null;
  const parts = hash.slice(PREFIX.length).split("/");
  if (parts.length !== 3) return null;
  let decoded: string[];
  try {
    decoded = parts.map((part) => decodeURIComponent(part));
  } catch {
    return null;
  }
  const [campaignId, sessionId, token] = decoded as [string, string, string];
  if (!resourceIdSchema.safeParse(campaignId).success || !resourceIdSchema.safeParse(sessionId).success) return null;
  if (!campaignInviteTokenSchema.safeParse(token).success) return null;
  return { campaignId, sessionId, token };
}

/** The whole link to send to a friend, from where this page is served. */
export function joinLinkFor(base: { origin: string; pathname: string }, link: JoinLink): string {
  const part = encodeURIComponent;
  return `${base.origin}${base.pathname}${PREFIX}${part(link.campaignId)}/${part(link.sessionId)}/${part(link.token)}`;
}

/** The address of the room the friend was invited to, with the marker that lets a link open over a saved place. */
export function roomAddressFor(pathname: string, link: Pick<JoinLink, "campaignId" | "sessionId">): string {
  const part = encodeURIComponent;
  return `${pathname}?deepLink#/campaign/${part(link.campaignId)}/play/${part(link.sessionId)}`;
}

const MADE_KEY = "velvet.invites-made.v1";
const MADE_LIMIT = 20;

const readMade = (): string[] => {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(MADE_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
};

/**
 * Remembers, on this device only, that this browser made an invite to a game. Without remote sign-in every browser with
 * no session reads as the owner, so this is what tells the owner's own browser from a friend's on the join page.
 */
export function rememberInviteMade(campaignId: string): void {
  try {
    const made = [campaignId, ...readMade().filter((entry) => entry !== campaignId)].slice(0, MADE_LIMIT);
    localStorage.setItem(MADE_KEY, JSON.stringify(made));
  } catch {
    /* only a warning depends on it */
  }
}

/** Whether this browser made an invite to the game. */
export const madeInviteHere = (campaignId: string): boolean => readMade().includes(campaignId);
