import { classifyProviderFailure } from "./capabilityPreflight.js";
import {
  completeWithProvider,
  ProviderCallerAbortError,
  ProviderHttpError,
  ProviderTransportError,
  type ProviderCompletionInput,
  type ProviderCompletionResult,
} from "./openAiCompatibleCompletion.js";

/** Retries per call, excluding the initial attempt. */
export const TRANSIENT_RETRY_MAX_RETRIES = 2;
/** Backoff before the first and second retry, before jitter. */
export const TRANSIENT_RETRY_BACKOFF_MS = [400, 1_500] as const;
/** A Retry-After longer than this fails closed: the request is not retried early or late. */
export const TRANSIENT_RETRY_MAX_RETRY_AFTER_MS = 5_000;
/** Jitter adds up to this fraction of the scheduled backoff. */
const JITTER_FRACTION = 0.25;
/** Node fetch error codes that prove no connection was established, so nothing reached the provider. */
const UNPROCESSED_NETWORK_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);

export interface TransientRetryOptions {
  /** The completion function being wrapped; defaults to the real OpenAI-compatible adapter. */
  complete?: (input: ProviderCompletionInput) => Promise<ProviderCompletionResult>;
  /**
   * Same-provider model name used for one final attempt after retries are exhausted on a provably
   * unprocessed failure. Callers must only pass this where the requested model is not recorded
   * before dispatch (see docs/provider-hardening.md).
   */
  fallbackModel?: string | undefined;
  /** Absolute epoch-ms deadline; no retry or fallback is scheduled that would start at or after it. */
  deadlineMs?: number;
  now?: () => number;
  /** Injectable sleep; the default rejects with ProviderCallerAbortError when the signal aborts. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Injectable random source in [0, 1) for jitter. */
  random?: () => number;
}

/** Reads VELVET_FALLBACK_MODEL; blank or unset means no fallback. */
export function fallbackModelFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = env.VELVET_FALLBACK_MODEL?.trim();
  return value ? value : undefined;
}

/** Sleeps for `ms`, rejecting early with ProviderCallerAbortError if the signal aborts. */
export function sleepUnlessAborted(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ProviderCallerAbortError("Provider completion aborted by caller"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new ProviderCallerAbortError("Provider completion aborted by caller"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Collects every error code in a cause/AggregateError tree, bounded in depth. */
function errorCodes(error: unknown, depth = 0, codes: string[] = []): string[] {
  if (depth > 4 || typeof error !== "object" || error === null) return codes;
  const record = error as { code?: unknown; cause?: unknown; errors?: unknown };
  if (typeof record.code === "string") codes.push(record.code);
  if (record.cause !== undefined) errorCodes(record.cause, depth + 1, codes);
  if (Array.isArray(record.errors)) for (const nested of record.errors) errorCodes(nested, depth + 1, codes);
  return codes;
}

/**
 * Returns the Retry-After hint when the failure proves the request was not processed or billed, and
 * null for everything else. Timeouts, caller aborts, mid-response disconnects, malformed output and
 * 400/401/403/404/422 are never retried; 500 and 504 are excluded because they may follow a paid outcome.
 */
export function unprocessedFailureRetryAfter(error: unknown, nowMs: number): { retryAfterMs: number | null } | null {
  if (error instanceof ProviderHttpError) {
    const bodyless = error.detail.trim() === "";
    if (error.status !== 429 && error.status !== 503 && !(error.status === 502 && bodyless)) return null;
    const failure = classifyProviderFailure({ httpStatus: error.status, retryAfter: error.retryAfter }, nowMs);
    return failure.permanence === "transient" ? { retryAfterMs: failure.retryAfterMs } : null;
  }
  if (error instanceof ProviderTransportError) {
    const codes = errorCodes(error);
    if (codes.length === 0 || !codes.every((code) => UNPROCESSED_NETWORK_CODES.has(code))) return null;
    return { retryAfterMs: null };
  }
  return null;
}

/** Backoff with jitter for retry index 0 or 1, honouring Retry-After; null when Retry-After is too long. */
function retryDelayMs(retryIndex: number, retryAfterMs: number | null, random: () => number): number | null {
  const base = TRANSIENT_RETRY_BACKOFF_MS[Math.min(retryIndex, TRANSIENT_RETRY_BACKOFF_MS.length - 1)] ?? 0;
  const unit = Math.min(Math.max(random(), 0), 0.999_999);
  const jittered = base + Math.floor(unit * base * JITTER_FRACTION);
  if (retryAfterMs === null) return jittered;
  if (retryAfterMs > TRANSIENT_RETRY_MAX_RETRY_AFTER_MS) return null;
  return Math.max(jittered, retryAfterMs);
}

/**
 * Wraps one completion with bounded retries for provably unprocessed failures only (429, 503, bodyless
 * 502, and connection-refused or DNS failures), then at most one attempt with `fallbackModel`. The retry
 * count, backoff and fallback are all deterministic given the injected `sleep`, `random` and `now`.
 * Caller aborts propagate immediately, including during a backoff sleep.
 */
export async function completeWithTransientRetry(
  input: ProviderCompletionInput,
  options: TransientRetryOptions = {},
): Promise<ProviderCompletionResult> {
  const complete = options.complete ?? completeWithProvider;
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? sleepUnlessAborted;
  const random = options.random ?? Math.random;
  const deadlineMs = options.deadlineMs;
  const pastDeadline = () => deadlineMs !== undefined && now() >= deadlineMs;

  let retriesUsed = 0;
  for (;;) {
    if (input.signal?.aborted) throw new ProviderCallerAbortError("Provider completion aborted by caller");
    let error: unknown;
    try {
      return await complete(input);
    } catch (caught) {
      error = caught;
    }
    const failure = unprocessedFailureRetryAfter(error, now());
    if (!failure) throw error;

    if (retriesUsed < TRANSIENT_RETRY_MAX_RETRIES) {
      const delayMs = retryDelayMs(retriesUsed, failure.retryAfterMs, random);
      if (delayMs === null || (deadlineMs !== undefined && now() + delayMs >= deadlineMs)) throw error;
      retriesUsed += 1;
      await sleep(delayMs, input.signal);
      continue;
    }

    const fallback = options.fallbackModel?.trim();
    if (!fallback || fallback === input.provider.model.trim() || pastDeadline()) throw error;
    if (input.signal?.aborted) throw new ProviderCallerAbortError("Provider completion aborted by caller");
    return complete({ ...input, provider: { ...input.provider, model: fallback } });
  }
}
