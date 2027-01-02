/** Who is writing right now: a few seconds in memory, never stored, and never what they write. */
const LASTS_MS = 6_000;
const PER_MINUTE = 40;

const until = new Map<string, number>();
const asked = new Map<string, { from: number; count: number }>();
const keyOf = (...ids: string[]) => ids.join("\u0000");

/** False once somebody says it far more often than a screen would. */
export function mayTellOfTyping(principalId: string, now = Date.now()): boolean {
  for (const [id, window] of asked) if (now - window.from >= 60_000) asked.delete(id);
  const window = asked.get(principalId) ?? { from: now, count: 0 };
  asked.set(principalId, window);
  window.count += 1;
  return window.count <= PER_MINUTE;
}
export function setTyping(campaignId: string, sessionId: string, actorId: string, now = Date.now()): void {
  for (const [key, end] of until) if (end <= now) until.delete(key);
  until.set(keyOf(campaignId, sessionId, actorId), now + LASTS_MS);
}
export const isTyping = (campaignId: string, sessionId: string, actorId: string, now = Date.now()): boolean =>
  (until.get(keyOf(campaignId, sessionId, actorId)) ?? 0) > now;
