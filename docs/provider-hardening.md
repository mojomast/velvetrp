# Provider production hardening

The provider hardening helpers are server-only policy modules. Production routes/orchestrators now supply their credentials and network adapter; the helpers themselves do not read credentials, log prompt content, sleep, or automatically retry requests.

## Capability preflight

`server/src/provider/capabilityPreflight.ts` creates independent probes for schema-bound function tool calls and strict JSON Schema response format. `POST /api/provider/preflight` maps them onto `completeWithProvider` and reports function-tool DM-play compatibility separately from strict-JSON campaign-generation compatibility. It runs only after an explicit user action, is never triggered on settings load/save, is `no-store`, and does not cache a result that could become stale.

Exact hook:

1. On an explicit preflight request, call `runProviderCapabilityPreflight({ model, probe, signal })`.
2. In `probe`, pass `messages`, `tools`, `toolChoice`, and `jsonSchema` from the probe request unchanged to `completeWithProvider`; add the selected provider, harness, and preset locally.
3. Convert adapter/HTTP errors to `ProviderFailure` with `classifyProviderFailure`. Do not include response bodies, prompts, tool arguments, or credentials in the observation.
4. Treat `unsupported` as a durable incompatibility until settings change. Treat `unavailable` as an operational failure, not evidence that strict mode is unsupported.
5. Never replace a failed function-tool probe with free-form tool instructions or downgrade a failed strict JSON probe to free-form JSON.

## Failure and retry policy

`classifyProviderFailure` distinguishes permanent failures from a narrow transient set. `recommendProviderRetry` returns a decision only; the owning lane remains responsible for idempotency, cancellation, sleeping, and dispatch. It respects provider `Retry-After`, exponential delay, total-attempt bounds, maximum delay, and the caller's absolute deadline. A requested `Retry-After` beyond the configured delay/deadline fails closed rather than retrying early.

Exact hook:

1. Capture HTTP status, a non-sensitive provider error code, `Retry-After`, and transport/timeout flags at the adapter boundary.
2. Classify once with `classifyProviderFailure`.
3. Retry only when the operation has an idempotency/recovery key and no durable response already exists. Adventure and DM production dispatch use `completeWithTransientRetry` (see below), which repeats the same request only for failures that prove it was not processed, inside the one durable claim; no sub-attempt is recorded separately.
4. Persist only the taxonomy code and safe provenance. Do not implement catch-all retries.

## Transient retry and fallback model

`completeWithTransientRetry` (`server/src/provider/transientRetry.ts`) wraps the completion used by adventure turns and by the campaign Director and narration lane. It retries only failures that prove the request was not processed or billed:

- HTTP 429 and HTTP 503;
- HTTP 502 with an empty body;
- connection refused, DNS failure, and temporary DNS failure (`ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`).

It never retries timeouts, caller aborts, mid-response disconnects, malformed output, HTTP 500 or 504, or HTTP 400/401/403/404/422. At most two retries run, after 400 ms and then 1,500 ms, each with up to 25% added jitter. A `Retry-After` up to 5 s is honoured; a longer value fails closed and is not retried. No retry is scheduled whose sleep would reach `deadlineMs`, and the caller's abort signal interrupts a backoff. `classifyProviderFailure` and `parseRetryAfterMs` supply the classification and header parsing. `recommendProviderRetry` is not used because its exponential schedule (400 ms, then 800 ms) differs from the fixed backoff.

`VELVET_FALLBACK_MODEL` names a same-provider fallback. After the retries are exhausted on one of the failures above, the wrapper makes a single attempt with that model. The production adventure and DM dispatch paths do not pass an in-call fallback: each claims its provider round with the requested model before dispatch, and the durable request digest and recorded model would no longer match what was sent. The one exception is a Director beat that autopilot starts by itself: when its planning dispatch provably went unprocessed, a second beat claims the fallback model durably and dispatches with it once.

Autopilot Director beats get the fallback through a new durable claim instead. When every failed planning dispatch of a beat was provably unprocessed (or an unbilled 400/404/422, with at least one unprocessed one), the run settles `blocked` with the retriable blocker, and a second run keyed `director:<turn>:<beat>:fallback` claims the fallback model and dispatches once. A timeout or a disconnect never switches models. Director narration and adventure narration do not switch. Adventure planning cannot: the schema allows one provider start per decision round, so a second claim after a failed one needs a migration. Blank or unset means no fallback.

Layering: on the DM lane, the Director's own unbilled retry (`dispatchWithUnbilledRetry`) wraps this one. A connection-refused or DNS failure can therefore be attempted up to three times by the wrapper on each Director attempt. The 400/404/422 codes are never retried by the wrapper, so that retry is not stacked for them.

## Per-turn budgets

`server/src/agent/turnBudget.ts` is an immutable state machine. Reservations include prompt estimates and the configured maximum completion tokens, preventing concurrent calls from overcommitting a turn. Provider usage is authoritative when valid. When usage is absent, settlement uses a conservative three UTF-8-byte token heuristic and, if completion text is unavailable, charges the full reserved completion allowance.

Exact hook around every provider dispatch:

1. The shared `AdventureTurnBudgetManager` creates one state at first dispatch and retains it for every planning/narration call in that turn.
2. Serialize the exact outbound messages/tools/schema to the prompt-estimation text, then call `reserveTurnBudget(state, { id: providerCallId, promptText, maxCompletionTokens }, nowMs)`.
3. Dispatch only when `allowed` is true. A denial is deterministic fallback/backpressure; `retryAtMs` is supplied only for the rolling rate limit. Concretely, a planning denial settles the dispatch as `budget-<reason>` and completes the turn with deterministic fallback narration; an enemy-audience turn additionally runs the deterministic enemy fallback and fails only if that cannot settle. The prompt estimate is conservative (`bytes ÷ 3`) and can exceed measured tokens by a third, so the graceful path is what keeps a conservative denial from becoming a player-visible failure.
4. Immediately replace state with the returned state so concurrent dispatches see the reservation.
5. On any possibly-dispatched request, call `settleTurnBudget` with provider usage, or with local prompt/completion text when usage is absent. This conservatively accounts uncertain failures.
6. Call `releaseTurnBudgetReservation` only when it is proven that no provider request was dispatched. The rolling request-rate charge intentionally remains.

Pricing is USD per million prompt/completion tokens. A dollar cap requires pricing; startup policy validation rejects a cap without prices. Budget settlement records overages rather than hiding them, while all subsequent dispatches fail their projected limits.

## Provenance

The adapter captures provider request ID, requested/response model, system fingerprint, normalized finish reason, monotonic latency, prompt version, and schema/tool-registry version in its in-process result. The current durable adventure schema stores only requested model, attempt, safe outcome code, and token counts; the additional fields are intentionally not persisted without a schema change. Prompts, schemas, arguments, response text, headers, API keys, and exception messages never enter provenance metadata.

## Thinking-mode gateways and DM narration

Some OpenAI-compatible gateways route one model id to a mix of thinking and non-thinking upstreams
(for example `deepseek-v4-flash` behind the agentrouter `/v1` endpoint). A thinking upstream:

- **rejects any forced tool choice** — named `{ type: "function", function: { name } }` and the string
  `"required"` both fail with `400 invalid_request_error: Thinking mode does not support this tool_choice`,
  intermittently, depending on which upstream the gateway selected; and
- **burns the whole completion budget on hidden `reasoning_content`**, returning an empty `content`
  with `finish_reason: "length"` when reasoning is not disabled.

This is why the campaign Director's planning rounds succeed (`tool_choice: "auto"`) while a forced
`submit_dm_scene` narration can settle `unknown-or-invalid-provider-outcome`. Two rules keep the DM
lanes working:

1. Disable reasoning in the request (`reasoning_effort: "none"`, sent through
   `DIRECT_TOOL_BODY_OVERRIDES`) so no budget is spent on hidden deliberation.
2. Prefer `tool_choice: "auto"` with **exactly one advertised tool** over a forced named tool choice.
   The owning orchestrator still requires the one expected call and rejects anything else, so schema
   authority is unchanged; `auto` is accepted by every upstream the gateway routes to.

Required environment for a live thinking-mode gateway:

```
OPENROUTER_BASE_URL=http://192.0.2.9:8787/v1
OPENROUTER_API_KEY=<gateway key>
OPENROUTER_MODEL=deepseek-v4-flash
```

`requesty-deepseek-v4.1-flash` and the `openrouter:*` routes are exposed by the same gateway but were
not usable in validation (402 low balance / upstream provider error), so they are not a fallback. The
narration lane performs at most one extra dispatch **only** for a pre-dispatch rejection
(`ProviderTransportError`, or HTTP 400/404/422) where no completion could have been generated;
timeouts and 5xx stay on the no-ambiguous-paid-retry path. 429 and 503 are retried by the transient retry below, because they prove no processing.

The same gateway also intermittently rejects a **tool-result follow-up** on the Director planning lane
with `400 The content[].thinking in the thinking mode must be passed back to the API`, even though the
request already disables reasoning and even when the prior assistant `reasoning_content` is replayed
verbatim on the next round. This was reproduced directly against the gateway: replaying the exact
`reasoning_content` did not change the intermittent failure rate (`4/8 with` vs `3/8 without` in one
sampled window; `30/30` for both when the gateway happened to route to a compatible upstream). The
gateway translates between a `reasoning_content` response field and an Anthropic-style `content[].thinking`
input block, so no OpenAI-format client field can satisfy the incompatible upstream; capture-and-replay
is therefore **not** a reliable fix and is not forced. Instead the planning lane retries a deterministic
unbilled 4xx a small bounded number of times (each attempt is unbilled and usually lands on a compatible
upstream) and, if every attempt is rejected, settles the beat `blocked` with
`director-provider-request-rejected-retry` — a clean, durably recorded, retriable outcome — rather than a
terminal `unknown`. Only a deterministic 4xx is treated this way (the Director's own unbilled retry; connection-refused and DNS failures are also retried one layer down by the transient retry below): timeouts, other transport failures, 429, 5xx,
forged selections, and over-budget usage still settle `unknown` because their paid outcome cannot be
proven and must never be automatically retried.

