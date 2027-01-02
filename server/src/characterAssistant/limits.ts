/**
 * In-memory guards for the build assistant: a per-principal rate limit, one question in flight per
 * draft, and a short replay cache so a retried request gets the same answer without a second
 * completion. Nothing here is persisted; a restart forgets it, which only makes the limits kinder.
 */

export const ASSISTANT_PER_MINUTE = 8;
export const ASSISTANT_PER_DAY = 60;
export const ASSISTANT_REPLAY_ENTRIES = 500;
export const ASSISTANT_REPLAY_TTL_MS = 15 * 60 * 1_000;
const MINUTE_MS = 60 * 1_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** A question already running for the same draft should be answered within the model timeout. */
const IN_FLIGHT_RETRY_SECONDS = 2;
const MAX_TRACKED_PRINCIPALS = 10_000;

export type AssistantLimitDecision = { allowed: true; release(): void } | { allowed: false; retryAfterSeconds: number };

export interface CharacterAssistantLimiter {
  /** Counts one question for `principal` and marks `draftId` busy until `release` is called. */
  acquire(principal: string, draftId: string, nowMs: number): AssistantLimitDecision;
}

export function createCharacterAssistantLimiter(
  options: { perMinute?: number; perDay?: number } = {},
): CharacterAssistantLimiter {
  const perMinute = options.perMinute ?? ASSISTANT_PER_MINUTE;
  const perDay = options.perDay ?? ASSISTANT_PER_DAY;
  const asked = new Map<string, number[]>();
  const busy = new Set<string>();

  const recent = (principal: string, nowMs: number): number[] => {
    const kept = (asked.get(principal) ?? []).filter((at) => at > nowMs - DAY_MS);
    if (kept.length === 0) asked.delete(principal);
    else asked.set(principal, kept);
    return kept;
  };
  const secondsUntil = (atMs: number, nowMs: number) => Math.max(1, Math.ceil((atMs - nowMs) / 1_000));

  return {
    acquire(principal, draftId, nowMs) {
      const times = recent(principal, nowMs);
      const lastMinute = times.filter((at) => at > nowMs - MINUTE_MS);
      if (times.length >= perDay) return { allowed: false, retryAfterSeconds: secondsUntil(times[0]! + DAY_MS, nowMs) };
      if (lastMinute.length >= perMinute)
        return { allowed: false, retryAfterSeconds: secondsUntil(lastMinute[0]! + MINUTE_MS, nowMs) };
      if (busy.has(draftId)) return { allowed: false, retryAfterSeconds: IN_FLIGHT_RETRY_SECONDS };
      if (!asked.has(principal) && asked.size >= MAX_TRACKED_PRINCIPALS) {
        for (const key of asked.keys()) {
          if (recent(key, nowMs).length === 0) continue;
          asked.delete(key);
          break;
        }
      }
      asked.set(principal, [...times, nowMs]);
      busy.add(draftId);
      let released = false;
      return {
        allowed: true,
        release() {
          if (released) return;
          released = true;
          busy.delete(draftId);
        },
      };
    },
  };
}

/** What a finished question produced: a 200 body that may be replayed, or a problem that is not cached. */
export type AssistantOutcome<Body> =
  { kind: "answer"; body: Body } | { kind: "problem"; status: number; code: string; detail: string };

export type ReplayLookup<Body> =
  { kind: "miss" } | { kind: "conflict" } | { kind: "hit"; outcome: Promise<AssistantOutcome<Body>> };

export interface CharacterAssistantReplayCache<Body> {
  lookup(key: string, bodyHash: string, nowMs: number): ReplayLookup<Body>;
  /** Remembers a running question; a problem outcome is forgotten once it settles. */
  remember(key: string, bodyHash: string, nowMs: number, outcome: Promise<AssistantOutcome<Body>>): void;
}

export function createCharacterAssistantReplayCache<Body>(
  options: { entries?: number; ttlMs?: number } = {},
): CharacterAssistantReplayCache<Body> {
  const limit = options.entries ?? ASSISTANT_REPLAY_ENTRIES;
  const ttlMs = options.ttlMs ?? ASSISTANT_REPLAY_TTL_MS;
  const entries = new Map<string, { bodyHash: string; expiresAt: number; outcome: Promise<AssistantOutcome<Body>> }>();
  const prune = (nowMs: number) => {
    for (const [key, entry] of entries) if (entry.expiresAt <= nowMs) entries.delete(key);
    while (entries.size > limit) entries.delete(entries.keys().next().value as string);
  };
  return {
    lookup(key, bodyHash, nowMs) {
      prune(nowMs);
      const entry = entries.get(key);
      if (!entry) return { kind: "miss" };
      return entry.bodyHash === bodyHash ? { kind: "hit", outcome: entry.outcome } : { kind: "conflict" };
    },
    remember(key, bodyHash, nowMs, outcome) {
      const entry = { bodyHash, expiresAt: nowMs + ttlMs, outcome };
      entries.delete(key);
      entries.set(key, entry);
      prune(nowMs);
      void outcome.then(
        (settled) => {
          if (settled.kind === "problem" && entries.get(key) === entry) entries.delete(key);
        },
        () => {
          if (entries.get(key) === entry) entries.delete(key);
        },
      );
    },
  };
}
