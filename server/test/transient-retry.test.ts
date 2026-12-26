import { describe, expect, it } from "vitest";
import { defaultHarnessSettings, defaultProviderSettings } from "../src/defaults.js";
import { getPromptPreset } from "../src/presets.js";
import {
  completeWithTransientRetry,
  fallbackModelFromEnv,
  ProviderCallerAbortError,
  ProviderCompletionError,
  ProviderHttpError,
  ProviderProtocolError,
  ProviderTimeoutError,
  ProviderTransportError,
  type ProviderCompletionInput,
  type ProviderCompletionResult,
} from "../src/provider/index.js";

const PRIMARY = "primary-model";
const FALLBACK = "fallback-model";

function input(extra: Partial<ProviderCompletionInput> = {}): ProviderCompletionInput {
  return {
    provider: { ...defaultProviderSettings(), model: PRIMARY, baseUrl: "https://example.invalid/v1", apiKey: "k" },
    harness: defaultHarnessSettings(),
    preset: getPromptPreset("default"),
    messages: [{ role: "user", content: "Open the door." }],
    ...extra,
  };
}

const ok = (model = PRIMARY): ProviderCompletionResult => ({
  message: { role: "assistant", content: "The door opens." },
  usage: null,
  model: { requestedModel: model, responseModel: null },
});

const connectionRefused = () =>
  new ProviderTransportError("Provider completion transport failed", {
    cause: Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1"), { code: "ECONNREFUSED" }),
    }),
  });

const dnsFailure = () =>
  new ProviderTransportError("Provider completion transport failed", {
    cause: Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error("getaddrinfo ENOTFOUND nowhere"), { code: "ENOTFOUND" }),
    }),
  });

const midResponseReset = () =>
  new ProviderTransportError("Provider completion transport failed", {
    cause: Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
    }),
  });

interface Harness {
  calls: ProviderCompletionInput[];
  sleeps: number[];
  complete: (next: ProviderCompletionInput) => Promise<ProviderCompletionResult>;
  sleep: (ms: number) => Promise<void>;
}

/** Builds a fake completion that plays back outcomes in order; errors are thrown, results resolved. */
function fakeProvider(outcomes: Array<ProviderCompletionResult | Error>): Harness {
  const calls: ProviderCompletionInput[] = [];
  const sleeps: number[] = [];
  return {
    calls,
    sleeps,
    complete: async (next) => {
      calls.push(next);
      const outcome = outcomes.shift();
      if (outcome === undefined) throw new Error("fake provider ran out of outcomes");
      if (outcome instanceof Error) throw outcome;
      return outcome;
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  };
}

const NO_JITTER = () => 0;

describe("completeWithTransientRetry", () => {
  it("returns the first success without sleeping", async () => {
    const fake = fakeProvider([ok()]);
    const result = await completeWithTransientRetry(input(), {
      complete: fake.complete,
      sleep: fake.sleep,
      random: NO_JITTER,
    });
    expect(result.message.content).toBe("The door opens.");
    expect(fake.calls).toHaveLength(1);
    expect(fake.sleeps).toEqual([]);
  });

  it("retries HTTP 429 once after the 400 ms backoff and then succeeds", async () => {
    const fake = fakeProvider([new ProviderHttpError(429, "slow down"), ok()]);
    const result = await completeWithTransientRetry(input(), {
      complete: fake.complete,
      sleep: fake.sleep,
      random: NO_JITTER,
    });
    expect(result.message.content).toBe("The door opens.");
    expect(fake.calls).toHaveLength(2);
    expect(fake.sleeps).toEqual([400]);
  });

  it("uses the 1,500 ms second backoff and stops after two retries", async () => {
    const fake = fakeProvider([
      new ProviderHttpError(503, "busy"),
      new ProviderHttpError(503, "busy"),
      new ProviderHttpError(503, "busy"),
    ]);
    await expect(
      completeWithTransientRetry(input(), { complete: fake.complete, sleep: fake.sleep, random: NO_JITTER }),
    ).rejects.toMatchObject({ status: 503 });
    expect(fake.calls).toHaveLength(3);
    expect(fake.sleeps).toEqual([400, 1_500]);
  });

  it("applies jitter as a bounded addition to each backoff", async () => {
    const fake = fakeProvider([new ProviderHttpError(429, ""), new ProviderHttpError(429, ""), ok()]);
    await completeWithTransientRetry(input(), { complete: fake.complete, sleep: fake.sleep, random: () => 0.999 });
    expect(fake.sleeps).toHaveLength(2);
    expect(fake.sleeps[0]).toBeGreaterThanOrEqual(400);
    expect(fake.sleeps[0]).toBeLessThanOrEqual(500);
    expect(fake.sleeps[1]).toBeGreaterThanOrEqual(1_500);
    expect(fake.sleeps[1]).toBeLessThanOrEqual(1_875);
  });

  it("retries a bodyless HTTP 502 but not a 502 that produced a body", async () => {
    const bodyless = fakeProvider([new ProviderHttpError(502, "   "), ok()]);
    await completeWithTransientRetry(input(), {
      complete: bodyless.complete,
      sleep: bodyless.sleep,
      random: NO_JITTER,
    });
    expect(bodyless.calls).toHaveLength(2);

    const withBody = fakeProvider([new ProviderHttpError(502, "upstream exploded")]);
    await expect(
      completeWithTransientRetry(input(), { complete: withBody.complete, sleep: withBody.sleep, random: NO_JITTER }),
    ).rejects.toMatchObject({ status: 502 });
    expect(withBody.calls).toHaveLength(1);
    expect(withBody.sleeps).toEqual([]);
  });

  it("retries connection refused and DNS failures", async () => {
    const refused = fakeProvider([connectionRefused(), ok()]);
    await completeWithTransientRetry(input(), { complete: refused.complete, sleep: refused.sleep, random: NO_JITTER });
    expect(refused.calls).toHaveLength(2);

    const dns = fakeProvider([dnsFailure(), ok()]);
    await completeWithTransientRetry(input(), { complete: dns.complete, sleep: dns.sleep, random: NO_JITTER });
    expect(dns.calls).toHaveLength(2);
  });

  it.each([
    ["HTTP 400", new ProviderHttpError(400, "bad request")],
    ["HTTP 401", new ProviderHttpError(401, "no key")],
    ["HTTP 403", new ProviderHttpError(403, "forbidden")],
    ["HTTP 404", new ProviderHttpError(404, "missing")],
    ["HTTP 422", new ProviderHttpError(422, "unprocessable")],
    ["HTTP 500", new ProviderHttpError(500, "")],
    ["HTTP 504", new ProviderHttpError(504, "")],
    ["a provider timeout", new ProviderTimeoutError("Provider completion timed out")],
    ["a mid-response reset", midResponseReset()],
    ["a transport error with no network code", new ProviderTransportError("opaque")],
    ["malformed provider output", new ProviderProtocolError("Provider completion response was not valid JSON")],
    ["a generic completion error", new ProviderCompletionError("declared failure")],
    ["an unrelated thrown error", new Error("boom")],
  ])("never retries %s", async (_label, failure) => {
    const fake = fakeProvider([failure, ok()]);
    await expect(
      completeWithTransientRetry(input(), { complete: fake.complete, sleep: fake.sleep, random: NO_JITTER }),
    ).rejects.toBe(failure);
    expect(fake.calls).toHaveLength(1);
    expect(fake.sleeps).toEqual([]);
  });

  it("honours Retry-After when it exceeds the jittered backoff but not beyond 5 s", async () => {
    const fake = fakeProvider([new ProviderHttpError(429, "", "", "2"), ok()]);
    await completeWithTransientRetry(input(), { complete: fake.complete, sleep: fake.sleep, random: NO_JITTER });
    expect(fake.sleeps).toEqual([2_000]);
  });

  it("fails closed when Retry-After is longer than 5 s", async () => {
    const long = new ProviderHttpError(429, "", "", "30");
    const fake = fakeProvider([long, ok()]);
    await expect(
      completeWithTransientRetry(input(), { complete: fake.complete, sleep: fake.sleep, random: NO_JITTER }),
    ).rejects.toBe(long);
    expect(fake.calls).toHaveLength(1);
  });

  it("does not schedule a retry whose sleep would reach the deadline", async () => {
    const failure = new ProviderHttpError(429, "");
    let clock = 1_000;
    const fake = fakeProvider([failure, ok()]);
    await expect(
      completeWithTransientRetry(input(), {
        complete: fake.complete,
        sleep: fake.sleep,
        random: NO_JITTER,
        now: () => clock,
        deadlineMs: 1_000 + 400,
      }),
    ).rejects.toBe(failure);
    expect(fake.calls).toHaveLength(1);

    clock = 1_000;
    const roomy = fakeProvider([new ProviderHttpError(429, ""), ok()]);
    await completeWithTransientRetry(input(), {
      complete: roomy.complete,
      sleep: roomy.sleep,
      random: NO_JITTER,
      now: () => clock,
      deadlineMs: 1_000 + 401,
    });
    expect(roomy.sleeps).toEqual([400]);
  });

  it("refuses to start an attempt when the caller's signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const fake = fakeProvider([ok()]);
    await expect(
      completeWithTransientRetry(input({ signal: controller.signal }), { complete: fake.complete, sleep: fake.sleep }),
    ).rejects.toBeInstanceOf(ProviderCallerAbortError);
    expect(fake.calls).toHaveLength(0);
  });

  it("passes the caller's signal to the backoff sleep and propagates its abort without another attempt", async () => {
    const controller = new AbortController();
    const calls: ProviderCompletionInput[] = [];
    const sleepSignals: Array<AbortSignal | undefined> = [];
    await expect(
      completeWithTransientRetry(input({ signal: controller.signal }), {
        complete: async (next) => {
          calls.push(next);
          throw new ProviderHttpError(503, "");
        },
        sleep: async (_ms, signal) => {
          sleepSignals.push(signal);
          throw new ProviderCallerAbortError("Provider completion aborted by caller");
        },
        random: NO_JITTER,
      }),
    ).rejects.toBeInstanceOf(ProviderCallerAbortError);
    expect(calls).toHaveLength(1);
    expect(sleepSignals).toEqual([controller.signal]);
  });

  describe("fallback model", () => {
    it("makes one attempt with the fallback model after retries are exhausted on 429", async () => {
      const original = input();
      const fake = fakeProvider([
        new ProviderHttpError(429, ""),
        new ProviderHttpError(429, ""),
        new ProviderHttpError(429, ""),
        ok(FALLBACK),
      ]);
      const result = await completeWithTransientRetry(original, {
        complete: fake.complete,
        sleep: fake.sleep,
        random: NO_JITTER,
        fallbackModel: FALLBACK,
      });
      expect(result.model.requestedModel).toBe(FALLBACK);
      expect(fake.calls.map((call) => call.provider.model)).toEqual([PRIMARY, PRIMARY, PRIMARY, FALLBACK]);
      expect(fake.calls[3]?.provider.baseUrl).toBe(original.provider.baseUrl);
      expect(original.provider.model).toBe(PRIMARY);
    });

    it("does not use the fallback for a deterministic rejection", async () => {
      const failure = new ProviderHttpError(400, "bad request");
      const fake = fakeProvider([failure, ok(FALLBACK)]);
      await expect(
        completeWithTransientRetry(input(), { complete: fake.complete, sleep: fake.sleep, fallbackModel: FALLBACK }),
      ).rejects.toBe(failure);
      expect(fake.calls).toHaveLength(1);
    });

    it("surfaces the fallback failure without another attempt", async () => {
      const fallbackFailure = new ProviderHttpError(503, "");
      const fake = fakeProvider([
        new ProviderHttpError(503, ""),
        new ProviderHttpError(503, ""),
        new ProviderHttpError(503, ""),
        fallbackFailure,
      ]);
      await expect(
        completeWithTransientRetry(input(), {
          complete: fake.complete,
          sleep: fake.sleep,
          random: NO_JITTER,
          fallbackModel: FALLBACK,
        }),
      ).rejects.toBe(fallbackFailure);
      expect(fake.calls).toHaveLength(4);
    });

    it("is skipped when unset, blank or equal to the primary model", async () => {
      for (const fallbackModel of [undefined, "  ", PRIMARY]) {
        const fake = fakeProvider([
          new ProviderHttpError(429, ""),
          new ProviderHttpError(429, ""),
          new ProviderHttpError(429, ""),
        ]);
        await expect(
          completeWithTransientRetry(input(), {
            complete: fake.complete,
            sleep: fake.sleep,
            random: NO_JITTER,
            fallbackModel,
          }),
        ).rejects.toBeInstanceOf(ProviderHttpError);
        expect(fake.calls).toHaveLength(3);
      }
    });
  });

  it("reads VELVET_FALLBACK_MODEL, trimming it and treating blank as unset", () => {
    expect(fallbackModelFromEnv({ VELVET_FALLBACK_MODEL: "  other-model " })).toBe("other-model");
    expect(fallbackModelFromEnv({ VELVET_FALLBACK_MODEL: "   " })).toBeUndefined();
    expect(fallbackModelFromEnv({})).toBeUndefined();
  });
});
