import type { PromptPreset } from "../presets.js";
import type { HarnessSettings, ProviderSettings } from "../types.js";
import { buildRequestBody } from "../llm.js";
import {
  buildProviderHeaders,
  canUseProvider,
  isAuthorizedHttpProviderBaseUrl,
  validateProviderBaseUrl,
} from "./providerTransport.js";

const HTTP_ERROR_DETAIL_LIMIT = 1_000;
const HTTP_ERROR_READ_LIMIT = 4_096;
/** Successful provider bodies are bounded before JSON text is buffered. */
export const PROVIDER_SUCCESS_BODY_BYTE_LIMIT = 262_144;

/** A JSON value accepted in function parameters and response schemas. */
export type CompletionJsonValue =
  null | boolean | number | string | CompletionJsonValue[] | { [key: string]: CompletionJsonValue };

/** A system instruction sent to the completion provider. */
export interface CompletionSystemMessage {
  role: "system";
  content: string;
}

/** A user declaration sent to the completion provider. */
export interface CompletionUserMessage {
  role: "user";
  content: string;
}

/** A function call emitted by, or replayed to, the provider. */
export interface CompletionToolCall {
  id: string;
  name: string;
  /** The provider's exact argument text; parsing and validation belong to the caller. */
  arguments: string;
}

/** An assistant message, optionally containing function calls with raw arguments. */
export interface CompletionAssistantMessage {
  role: "assistant";
  content: string | null;
  toolCalls?: readonly CompletionToolCall[];
}

/** A deterministic tool result associated with an earlier assistant call. */
export interface CompletionToolResultMessage {
  role: "tool";
  toolCallId: string;
  content: string;
}

/** A message accepted by the non-stream completion adapter. */
export type CompletionMessage =
  CompletionSystemMessage | CompletionUserMessage | CompletionAssistantMessage | CompletionToolResultMessage;

/** A schema-bound function tool. Callers still validate every returned argument locally. */
export interface CompletionFunctionTool {
  name: string;
  description?: string;
  /** JSON Schema forwarded as function parameters; it is not locally evaluated here. */
  parameters: { [key: string]: CompletionJsonValue };
}

/** The provider's function-selection mode. */
export type CompletionToolChoice = "none" | "auto" | "required" | { name: string };

/**
 * A JSON Schema response format sent with provider strict mode enabled.
 * The adapter transports this capability request unchanged; callers still
 * validate returned JSON locally and provider incompatibility is surfaced.
 */
export interface CompletionJsonSchemaFormat {
  name: string;
  description?: string;
  /** Response JSON Schema forwarded to the provider and validated later by the caller. */
  schema: { [key: string]: CompletionJsonValue };
}

/** Input for one non-stream OpenAI-compatible completion. */
export interface ProviderCompletionInput {
  provider: ProviderSettings;
  harness: HarnessSettings;
  preset: PromptPreset;
  messages: readonly CompletionMessage[];
  /** Schema-bound function capabilities to advertise; an empty list is omitted. */
  tools?: readonly CompletionFunctionTool[];
  toolChoice?: CompletionToolChoice;
  /** Whether the provider may emit multiple tool calls in one response. */
  parallelToolCalls?: boolean;
  /** Strict provider response-format request; never silently downgraded. */
  jsonSchema?: CompletionJsonSchemaFormat;
  promptVersion?: string;
  schemaVersion?: string;
  signal?: AbortSignal;
  /**
   * Provider-specific body fields merged last for capability or reasoning control.
   * Core request fields (model, messages, tools, tool_choice, stream, response_format)
   * cannot be replaced here.
   */
  bodyOverrides?: { [key: string]: CompletionJsonValue };
}

/** Valid provider token accounting. Invalid or incomplete accounting is returned as null. */
export interface ProviderCompletionUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

/** Requested and provider-reported model identifiers for audit metadata. */
export interface ProviderCompletionModelMetadata {
  requestedModel: string;
  responseModel: string | null;
}

/** Parsed result from one non-stream completion request. */
export interface ProviderCompletionResult {
  message: CompletionAssistantMessage;
  usage: ProviderCompletionUsage | null;
  model: ProviderCompletionModelMetadata;
  provenance?: {
    requestId: string | null;
    systemFingerprint: string | null;
    finishReason: "stop" | "length" | "tool_calls" | "content_filter" | "error" | "unknown";
    latencyMs: number;
    promptVersion: string;
    schemaVersion: string;
  };
}

/** Base class for classified completion adapter failures. */
export class ProviderCompletionError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** Provider settings cannot produce a real, policy-compliant request. */
export class ProviderConfigurationError extends ProviderCompletionError {}

/** A successful HTTP response contained a provider-declared error. */
export class ProviderResponseError extends ProviderCompletionError {
  constructor(detail: string, apiKey = "") {
    super(redactSensitiveExcerpt(detail, apiKey));
  }
}

/** The provider response violated the expected completion protocol. */
export class ProviderProtocolError extends ProviderCompletionError {}

/** The provider returned a non-successful HTTP status. */
export class ProviderHttpError extends ProviderCompletionError {
  /** HTTP status returned by the provider. */
  readonly status: number;
  readonly retryAfter: string | null;
  /** Redacted, bounded provider error body; empty when the provider returned no body. */
  readonly detail: string;

  constructor(status: number, detail: string, apiKey = "", retryAfter: string | null = null) {
    const safeDetail = redactSensitiveExcerpt(detail, apiKey);
    super(`Provider completion HTTP ${status}${safeDetail ? `: ${safeDetail}` : ""}`);
    this.status = status;
    this.retryAfter = retryAfter;
    this.detail = safeDetail;
  }
}

/** A provider redirect was refused rather than followed with scoped headers. */
export class ProviderRedirectError extends ProviderCompletionError {}

/** The caller's signal cancelled the completion. */
export class ProviderCallerAbortError extends ProviderCompletionError {}

/** The configured provider deadline expired. */
export class ProviderTimeoutError extends ProviderCompletionError {}

/** The request failed before an HTTP response was available. */
export class ProviderTransportError extends ProviderCompletionError {}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireName(value: string, label: string): string {
  if (!value.trim()) throw new ProviderConfigurationError(`${label} must not be empty`);
  return value;
}

/** OpenAI-compatible function names must match `^[a-zA-Z0-9_-]+$`; the RPG tool registry uses dots. */
interface ToolNameCodec {
  /** Original registry name to the provider-safe wire name. */
  encode(name: string): string;
  /** Provider-safe wire name back to the original registry name. */
  decode(name: string): string;
}

/**
 * Maps tool names to the provider's `^[a-zA-Z0-9_-]+$` alphabet and back. The mapping is per request so
 * two original names that sanitize to the same string stay distinct, and decoded names always match the
 * orchestrator's advertised set.
 */
function toolNameCodec(tools: readonly CompletionFunctionTool[] | undefined): ToolNameCodec {
  const encode = new Map<string, string>();
  const decode = new Map<string, string>();
  for (const tool of tools ?? []) {
    if (encode.has(tool.name)) continue;
    const base = tool.name.replace(/[^a-zA-Z0-9_-]/g, "_");
    let candidate = base,
      suffix = 1;
    while (decode.has(candidate) && decode.get(candidate) !== tool.name) candidate = `${base}_${suffix++}`;
    encode.set(tool.name, candidate);
    decode.set(candidate, tool.name);
  }
  return {
    encode: (name) => encode.get(name) ?? name.replace(/[^a-zA-Z0-9_-]/g, "_"),
    decode: (name) => decode.get(name) ?? name,
  };
}

interface WiredTranscript {
  messages: Array<Record<string, unknown>>;
  priorCallIds: Set<string>;
}

function wireMessages(messages: readonly CompletionMessage[], codec: ToolNameCodec): WiredTranscript {
  if (messages.length === 0) throw new ProviderConfigurationError("messages must not be empty");
  const callIds = new Set<string>();
  const resolvedCallIds = new Set<string>();
  const pendingCallIds: string[] = [];
  const wired = messages.map((message, index) => {
    if (typeof message.content !== "string" && !(message.role === "assistant" && message.content === null)) {
      throw new ProviderConfigurationError(`messages[${index}].content is invalid`);
    }
    if (message.role === "tool") {
      const toolCallId = requireName(message.toolCallId, `messages[${index}].toolCallId`);
      if (resolvedCallIds.has(toolCallId))
        throw new ProviderConfigurationError(`duplicate tool result for call id: ${toolCallId}`);
      if (pendingCallIds.length === 0)
        throw new ProviderConfigurationError(`orphan tool result for call id: ${toolCallId}`);
      if (pendingCallIds[0] !== toolCallId) {
        throw new ProviderConfigurationError(
          `out-of-order tool result for call id: ${toolCallId}; expected ${pendingCallIds[0]}`,
        );
      }
      pendingCallIds.shift();
      resolvedCallIds.add(toolCallId);
      return { role: "tool", tool_call_id: toolCallId, content: message.content };
    }
    if (pendingCallIds.length > 0) {
      throw new ProviderConfigurationError(
        `unresolved tool call ${pendingCallIds[0]} before messages[${index}] ${message.role} message`,
      );
    }
    if (message.role === "system" || message.role === "user") return { role: message.role, content: message.content };
    if (message.role !== "assistant") throw new ProviderConfigurationError(`messages[${index}].role is invalid`);
    const toolCalls = message.toolCalls?.map((call, callIndex) => {
      requireName(call.id, `messages[${index}].toolCalls[${callIndex}].id`);
      requireName(call.name, `messages[${index}].toolCalls[${callIndex}].name`);
      if (callIds.has(call.id)) throw new ProviderConfigurationError(`duplicate message tool call id: ${call.id}`);
      callIds.add(call.id);
      pendingCallIds.push(call.id);
      if (typeof call.arguments !== "string")
        throw new ProviderConfigurationError(`messages[${index}].toolCalls[${callIndex}].arguments is invalid`);
      return { id: call.id, type: "function", function: { name: codec.encode(call.name), arguments: call.arguments } };
    });
    if (message.content === null && (!toolCalls || toolCalls.length === 0)) {
      throw new ProviderConfigurationError(`messages[${index}] has neither content nor tool calls`);
    }
    return {
      role: "assistant",
      content: message.content,
      ...(toolCalls && toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
    };
  });
  if (pendingCallIds.length > 0)
    throw new ProviderConfigurationError(`unresolved tool call at end of transcript: ${pendingCallIds[0]}`);
  return { messages: wired, priorCallIds: callIds };
}

function applyTools(body: Record<string, unknown>, input: ProviderCompletionInput, codec: ToolNameCodec): Set<string> {
  const tools = input.tools;
  const names = new Set<string>();
  if (tools && tools.length > 0) {
    body.tools = tools.map((tool, index) => {
      requireName(tool.name, `tools[${index}].name`);
      if (names.has(codec.encode(tool.name))) throw new ProviderConfigurationError(`duplicate tool name: ${tool.name}`);
      names.add(codec.encode(tool.name));
      if (!isObject(tool.parameters))
        throw new ProviderConfigurationError(`tools[${index}].parameters must be an object`);
      return {
        type: "function",
        function: {
          name: codec.encode(tool.name),
          ...(tool.description !== undefined ? { description: tool.description } : {}),
          parameters: tool.parameters,
        },
      };
    });
  }
  if (input.toolChoice !== undefined) {
    if (typeof input.toolChoice === "object") {
      const name = requireName(input.toolChoice.name, "toolChoice.name");
      if (!tools?.some((tool) => tool.name === name))
        throw new ProviderConfigurationError(`toolChoice references unknown tool: ${name}`);
      body.tool_choice = { type: "function", function: { name: codec.encode(name) } };
    } else {
      if (input.toolChoice !== "none" && (!tools || tools.length === 0)) {
        throw new ProviderConfigurationError(`toolChoice ${input.toolChoice} requires at least one tool`);
      }
      body.tool_choice = input.toolChoice;
    }
  }
  return names;
}

function applyJsonSchema(body: Record<string, unknown>, format: CompletionJsonSchemaFormat | undefined): void {
  if (!format) return;
  requireName(format.name, "jsonSchema.name");
  if (!isObject(format.schema)) throw new ProviderConfigurationError("jsonSchema.schema must be an object");
  body.response_format = {
    type: "json_schema",
    json_schema: {
      name: format.name,
      ...(format.description !== undefined ? { description: format.description } : {}),
      schema: format.schema,
      strict: true,
    },
  };
}

const RESERVED_BODY_KEYS = new Set(["model", "messages", "tools", "tool_choice", "stream", "response_format"]);

function applyBodyOverrides(body: Record<string, unknown>, overrides: ProviderCompletionInput["bodyOverrides"]): void {
  if (!overrides) return;
  for (const key of Object.keys(overrides)) {
    if (RESERVED_BODY_KEYS.has(key)) throw new ProviderConfigurationError(`bodyOverrides may not replace ${key}`);
  }
  Object.assign(body, overrides);
}

/** The AgentRouter thinking-mode model family reachable through the authorized live-validation router. */
const THINKING_ROUTER_REASONING_MODEL = /^deepseek-v4-/;

/**
 * Adapts a request body to the exact authorized live-validation router's known capabilities and
 * returns the effective tool choice the response must be validated against.
 *
 * The router's thinking-mode `deepseek-v4-*` upstream rejects a forced named or `required`
 * `tool_choice` outright (`Thinking mode does not support this tool_choice`) and also rejects the
 * next tool-result round because a provider's private thinking cannot be replayed from an
 * OpenAI-compatible transcript. Measured on the live endpoint, `auto` is accepted and yields the
 * exact tool call far more often than a forced choice. A caller that asks for reasoning off
 * (`reasoning_effort: "none"`, the RPG tool-call signal) already relies on local argument validation,
 * so the provider sends `auto` on its behalf and reports the response faithfully instead of paying a
 * rejected round-trip. Only this endpoint and model family are adapted; every other provider keeps
 * standard forced tool-choice semantics, and the capability preflight (which does not request
 * reasoning off) is untouched.
 *
 * Exported for focused unit coverage; it is applied automatically inside {@link completeWithProvider}.
 */
export function adaptCompletionBodyForKnownEndpoint(
  body: Record<string, unknown>,
  baseUrl: string,
): CompletionToolChoice | undefined {
  if (!isAuthorizedHttpProviderBaseUrl(baseUrl)) return undefined;
  if (typeof body.model !== "string" || !THINKING_ROUTER_REASONING_MODEL.test(body.model.trim())) return undefined;
  if (body.reasoning_effort !== "none") return undefined;
  const choice = body.tool_choice;
  const forced = choice === "required" || (typeof choice === "object" && choice !== null);
  if (!forced) return undefined;
  body.tool_choice = "auto";
  return "auto";
}

/**
 * Whether this endpoint/model pair refuses a standard OpenAI tool-result transcript. The
 * thinking-mode `deepseek-v4-*` upstream reachable through the authorized live-validation router
 * requires its private `content[].thinking` block on every assistant tool-call turn, which an
 * OpenAI-compatible transcript cannot reconstruct, so a caller that would replay tool results must
 * instead fold the read-only observations into a non-tool turn. False everywhere else: ordinary
 * OpenAI-compatible providers accept a standard function/tool transcript, and the canonical
 * tool-result messages must be preserved there.
 */
export function rejectsToolResultReplay(baseUrl: string, model: string): boolean {
  return isAuthorizedHttpProviderBaseUrl(baseUrl) && THINKING_ROUTER_REASONING_MODEL.test(model.trim());
}

interface ResponseToolPolicy {
  advertisedNames: ReadonlySet<string>;
  decodeName: (name: string) => string;
  toolChoice: CompletionToolChoice | undefined;
  priorCallIds: ReadonlySet<string>;
}

function parseToolCalls(value: unknown, policy: ResponseToolPolicy): CompletionToolCall[] {
  if (!Array.isArray(value)) throw new ProviderProtocolError("Provider message tool_calls must be an array");
  const ids = new Set<string>();
  return value.map((candidate, index) => {
    if (
      !isObject(candidate) ||
      typeof candidate.id !== "string" ||
      !candidate.id.trim() ||
      candidate.type !== "function" ||
      !isObject(candidate.function)
    ) {
      throw new ProviderProtocolError(`Provider tool_calls[${index}] is malformed`);
    }
    if (ids.has(candidate.id)) throw new ProviderProtocolError("Provider returned a duplicate tool call id");
    if (policy.priorCallIds.has(candidate.id)) throw new ProviderProtocolError("Provider reused a prior tool call id");
    ids.add(candidate.id);
    const fn = candidate.function;
    if (typeof fn.name !== "string" || !fn.name.trim() || typeof fn.arguments !== "string") {
      throw new ProviderProtocolError(`Provider tool_calls[${index}].function is malformed`);
    }
    if (policy.advertisedNames.size === 0 || policy.toolChoice === "none") {
      throw new ProviderProtocolError("Provider returned tool calls when tools were not enabled");
    }
    if (!policy.advertisedNames.has(fn.name)) throw new ProviderProtocolError("Provider returned an undeclared tool");
    // A named choice is a strong hint, not a hard protocol fact: models sometimes call a different
    // advertised tool. The owning orchestrator enforces exact selection semantics and can degrade
    // a drifted forced round to a deterministic hold instead of an ambiguous paid failure.
    return { id: candidate.id, name: policy.decodeName(fn.name), arguments: fn.arguments };
  });
}

function parseUsage(value: unknown): ProviderCompletionUsage | null {
  if (!isObject(value)) return null;
  const prompt = value.prompt_tokens;
  const completion = value.completion_tokens;
  const total = value.total_tokens;
  const valid = (candidate: unknown): candidate is number =>
    typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate >= 0;
  if (!valid(prompt) || !valid(completion) || !valid(total) || total < prompt + completion) return null;
  return { promptTokens: prompt, completionTokens: completion, totalTokens: total };
}

function providerErrorMessage(error: unknown): string {
  if (isObject(error) && typeof error.message === "string" && error.message.trim()) return error.message;
  return "Provider returned an unspecified error";
}

function redactSensitiveExcerpt(value: string, apiKey: string): string {
  let redacted = value
    .slice(0, HTTP_ERROR_READ_LIMIT)
    .replace(
      /\bauthorization\s*["']?\s*[:=]\s*["']?\s*(?:(?:bearer|basic)\s+)?[A-Za-z0-9._~+/=-]+/gi,
      "Authorization: [REDACTED]",
    )
    .replace(/\bbearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]");
  const key = apiKey.trim();
  if (key) redacted = redacted.replaceAll(key, "[REDACTED]");
  return redacted.slice(0, HTTP_ERROR_DETAIL_LIMIT);
}

async function readBoundedErrorDetail(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let detail = "";
  try {
    while (detail.length < HTTP_ERROR_READ_LIMIT) {
      const { done, value } = await reader.read();
      if (done) {
        detail += decoder.decode();
        break;
      }
      const remaining = HTTP_ERROR_READ_LIMIT - detail.length;
      const bounded = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      detail += decoder.decode(bounded, { stream: value.byteLength <= remaining });
      if (value.byteLength > remaining) break;
    }
    return detail.slice(0, HTTP_ERROR_READ_LIMIT);
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

async function readBoundedSuccessPayload(response: Response): Promise<unknown> {
  const declared = response.headers.get("content-length");
  if (declared !== null && (/^\d+$/.test(declared) === false || Number(declared) > PROVIDER_SUCCESS_BODY_BYTE_LIMIT))
    throw new ProviderProtocolError("Provider completion response exceeded the byte limit");
  if (!response.body) throw new ProviderProtocolError("Provider completion response had no body");
  const reader = response.body.getReader(),
    chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      bytes += value.byteLength;
      if (bytes > PROVIDER_SUCCESS_BODY_BYTE_LIMIT)
        throw new ProviderProtocolError("Provider completion response exceeded the byte limit");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const joined = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(joined));
  } catch (error) {
    throw new ProviderProtocolError("Provider completion response was not valid JSON", { cause: error });
  }
}

function parseResponse(
  payload: unknown,
  requestedModel: string,
  policy: ResponseToolPolicy,
  apiKey: string,
  response: Response,
  latencyMs: number,
  promptVersion: string,
  schemaVersion: string,
): ProviderCompletionResult {
  if (!isObject(payload)) throw new ProviderProtocolError("Provider completion response must be an object");
  if (Object.prototype.hasOwnProperty.call(payload, "error") && payload.error !== null) {
    throw new ProviderResponseError(providerErrorMessage(payload.error), apiKey);
  }
  if (!Array.isArray(payload.choices) || payload.choices.length === 0 || !isObject(payload.choices[0])) {
    throw new ProviderProtocolError("Provider completion response has no choice");
  }
  const choice = payload.choices[0];
  if (Object.prototype.hasOwnProperty.call(choice, "error") && choice.error !== null) {
    throw new ProviderResponseError(providerErrorMessage(choice.error), apiKey);
  }
  const finishReason = ["stop", "length", "tool_calls", "content_filter", "error"].includes(
    String(choice.finish_reason),
  )
    ? (choice.finish_reason as "stop" | "length" | "tool_calls" | "content_filter" | "error")
    : "unknown";
  const requiresToolCall = policy.toolChoice === "required" || typeof policy.toolChoice === "object";
  const hasResponseToolCalls =
    isObject(choice.message) &&
    Object.prototype.hasOwnProperty.call(choice.message, "tool_calls") &&
    choice.message.tool_calls !== null;
  if (
    (requiresToolCall || hasResponseToolCalls) &&
    (finishReason === "error" || finishReason === "length" || finishReason === "content_filter")
  ) {
    throw new ProviderProtocolError(`Provider did not complete the tool call (finish_reason: ${finishReason})`);
  }
  if (!isObject(choice.message) || (choice.message.role !== undefined && choice.message.role !== "assistant")) {
    throw new ProviderProtocolError("Provider completion choice has no assistant message");
  }
  const message = choice.message;
  const hasContent = Object.prototype.hasOwnProperty.call(message, "content");
  if (hasContent && typeof message.content !== "string" && message.content !== null) {
    throw new ProviderProtocolError("Provider assistant content must be a string or null");
  }
  const parsedToolCalls =
    Object.prototype.hasOwnProperty.call(message, "tool_calls") && message.tool_calls !== null
      ? parseToolCalls(message.tool_calls, policy)
      : [];
  const toolCalls = parsedToolCalls.length > 0 ? parsedToolCalls : undefined;
  if ((!hasContent || message.content === null) && !toolCalls) {
    throw new ProviderProtocolError("Provider assistant message has neither content nor tool calls");
  }
  if (requiresToolCall && !toolCalls) {
    throw new ProviderProtocolError("Provider did not return a required tool call");
  }
  return {
    message: {
      role: "assistant",
      content: hasContent ? (message.content as string | null) : null,
      ...(toolCalls ? { toolCalls } : {}),
    },
    usage: parseUsage(payload.usage),
    model: {
      requestedModel,
      responseModel: typeof payload.model === "string" && payload.model.trim() ? payload.model : null,
    },
    provenance: {
      requestId:
        response.headers.get("x-request-id") ??
        (typeof payload.id === "string" && payload.id.trim() ? payload.id : null),
      systemFingerprint:
        typeof payload.system_fingerprint === "string" && payload.system_fingerprint.trim()
          ? payload.system_fingerprint
          : null,
      finishReason,
      latencyMs,
      promptVersion,
      schemaVersion,
    },
  };
}

function isRedirectFailure(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 3 && isObject(current); depth += 1) {
    if (typeof current.message === "string" && current.message.toLowerCase().includes("unexpected redirect"))
      return true;
    current = current.cause;
  }
  return false;
}

/** Validates the input and builds the one request body shared by the plain and streaming paths. */
function prepareCompletion(input: ProviderCompletionInput) {
  const baseUrl = input.provider.baseUrl.trim().replace(/\/+$/, "");
  const validation = validateProviderBaseUrl(baseUrl);
  if (!baseUrl || !validation.ok || !canUseProvider({ ...input.provider, baseUrl })) {
    throw new ProviderConfigurationError(!validation.ok ? validation.reason : "Provider is not fully configured");
  }
  const timeoutMs = input.provider.requestTimeoutSeconds * 1_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
    throw new ProviderConfigurationError("requestTimeoutSeconds must be positive");
  if (input.signal?.aborted) throw new ProviderCallerAbortError("Provider completion aborted by caller");

  const body = buildRequestBody(input.provider, input.harness, input.preset, [], false);
  const codec = toolNameCodec(input.tools);
  const transcript = wireMessages(input.messages, codec);
  body.messages = transcript.messages;
  body.stream = false;
  if (input.parallelToolCalls !== undefined) body.parallel_tool_calls = input.parallelToolCalls;
  const advertisedNames = applyTools(body, input, codec);
  applyJsonSchema(body, input.jsonSchema);
  applyBodyOverrides(body, input.bodyOverrides);
  const effectiveToolChoice = adaptCompletionBodyForKnownEndpoint(body, baseUrl) ?? input.toolChoice;
  const policy: ResponseToolPolicy = {
    advertisedNames,
    decodeName: codec.decode,
    toolChoice: effectiveToolChoice,
    priorCallIds: transcript.priorCallIds,
  };
  return { baseUrl, timeoutMs, body, requestedModel: String(body.model), policy };
}

type PreparedCompletion = ReturnType<typeof prepareCompletion>;

/** One bounded POST with redirect refusal, deadline, and classified failures; `read` consumes the body. */
async function sendCompletion(
  input: ProviderCompletionInput,
  prepared: PreparedCompletion,
  read: (response: Response) => Promise<unknown>,
): Promise<ProviderCompletionResult> {
  const { baseUrl, timeoutMs, body, requestedModel, policy } = prepared;
  const timeout = new AbortController();
  const startedAt = performance.now();
  const timer = setTimeout(() => timeout.abort(), timeoutMs);
  const signals = input.signal ? [input.signal, timeout.signal] : [timeout.signal];
  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: buildProviderHeaders(baseUrl, input.provider),
      signal: AbortSignal.any(signals),
      redirect: "error",
      body: JSON.stringify(body),
    });
    if (response.status >= 300 && response.status < 400)
      throw new ProviderRedirectError("Provider completion redirect refused");
    if (!response.ok) {
      throw new ProviderHttpError(
        response.status,
        await readBoundedErrorDetail(response),
        input.provider.apiKey,
        response.headers.get("retry-after"),
      );
    }
    const payload = await read(response);
    return parseResponse(
      payload,
      requestedModel,
      policy,
      input.provider.apiKey,
      response,
      Math.max(0, Math.round(performance.now() - startedAt)),
      input.promptVersion ?? "unversioned",
      input.schemaVersion ?? "unversioned",
    );
  } catch (error) {
    if (error instanceof ProviderCompletionError) throw error;
    if (input.signal?.aborted)
      throw new ProviderCallerAbortError("Provider completion aborted by caller", { cause: error });
    if (timeout.signal.aborted) throw new ProviderTimeoutError("Provider completion timed out", { cause: error });
    if (isRedirectFailure(error)) throw new ProviderRedirectError("Provider completion redirect refused");
    throw new ProviderTransportError("Provider completion transport failed", { cause: error });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Executes one real, non-stream OpenAI-compatible completion request.
 *
 * Function tools and strict JSON Schema constraints are sent exactly as
 * requested. Function declarations omit provider-specific strict mode so
 * compatible routers may select fallback models. The owning orchestrator must
 * still parse and locally validate tool arguments and schema content.
 * Redirects are refused so scoped credentials cannot be forwarded.
 *
 * @throws {ProviderConfigurationError} For invalid settings, capabilities, or transcripts.
 * @throws {ProviderCallerAbortError} When the caller aborts the request.
 * @throws {ProviderTimeoutError} When the configured deadline expires.
 * @throws {ProviderRedirectError} When the provider attempts a redirect.
 * @throws {ProviderHttpError} For non-success HTTP responses.
 * @throws {ProviderResponseError} For provider-declared errors.
 * @throws {ProviderProtocolError} For malformed or capability-incompatible responses.
 * @throws {ProviderTransportError} For other transport failures.
 */
export async function completeWithProvider(input: ProviderCompletionInput): Promise<ProviderCompletionResult> {
  return sendCompletion(input, prepareCompletion(input), readBoundedSuccessPayload);
}

/** Fragments observed while a completion streams. Display hints only; the returned result is authoritative. */
export interface CompletionStreamHandlers {
  onContentDelta?: (delta: string) => void;
  onToolArgumentsDelta?: (delta: string, call: { index: number; name: string }) => void;
}

/** Upper bound on raw event-stream bytes; framing costs far more than the text it carries. */
export const PROVIDER_STREAM_WIRE_BYTE_LIMIT = 8_388_608;
const STREAM_TOOL_CALL_LIMIT = 16;
/** Endpoints that rejected a streaming request in this process; they are asked without it afterwards. */
const nonStreamingEndpoints = new Set<string>();

interface StreamedToolCall {
  id: string;
  name: string;
  arguments: string;
}

/** Folds `chat.completion.chunk` events into the shape of one ordinary completion response. */
function createChunkAssembler(prepared: PreparedCompletion, handlers: CompletionStreamHandlers, apiKey: string) {
  const calls: StreamedToolCall[] = [];
  let content: string | null = null;
  let finishReason: string | null = null;
  let usage: unknown = null;
  let id: unknown;
  let model: unknown;
  let fingerprint: unknown;
  let size = 0;
  let done = false;
  const malformed = (what: string) => new ProviderProtocolError(`Provider stream ${what}`);
  const grow = (text: string) => {
    size += Buffer.byteLength(text);
    if (size > PROVIDER_SUCCESS_BODY_BYTE_LIMIT) throw malformed("exceeded the byte limit");
  };
  /** A handler failure must never turn a paid completion into a failed one. */
  const notify = (deliver: () => void) => {
    try {
      deliver();
    } catch {
      /* preview only */
    }
  };
  const setOnce = (current: string, next: unknown, what: string): string => {
    if (next === undefined || next === null || next === "") return current;
    if (typeof next !== "string" || (current !== "" && current !== next)) throw malformed(`had an invalid ${what}`);
    grow(current === "" ? next : "");
    return next;
  };
  const toolCall = (raw: unknown, position: number) => {
    if (!isObject(raw)) throw malformed("tool call was malformed");
    const index = raw.index ?? position;
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= STREAM_TOOL_CALL_LIMIT)
      throw malformed("tool call index was invalid");
    if (index > calls.length) throw malformed("tool calls were out of order");
    const call = (calls[index] ??= { id: "", name: "", arguments: "" });
    if (raw.type !== undefined && raw.type !== null && raw.type !== "function") throw malformed("tool call type");
    call.id = setOnce(call.id, raw.id, "tool call id");
    if (raw.function === undefined || raw.function === null) return;
    if (!isObject(raw.function)) throw malformed("tool call function was malformed");
    call.name = setOnce(call.name, raw.function.name, "tool name");
    const fragment = raw.function.arguments;
    if (fragment === undefined || fragment === null || fragment === "") return;
    if (typeof fragment !== "string") throw malformed("tool arguments were not text");
    grow(fragment);
    call.arguments += fragment;
    notify(() => handlers.onToolArgumentsDelta?.(fragment, { index, name: prepared.policy.decodeName(call.name) }));
  };
  return {
    get done() {
      return done;
    },
    event(data: string) {
      if (data.trim() === "[DONE]") {
        done = true;
        return;
      }
      let chunk: unknown;
      try {
        chunk = JSON.parse(data);
      } catch (error) {
        throw new ProviderProtocolError("Provider stream chunk was not valid JSON", { cause: error });
      }
      if (!isObject(chunk)) throw malformed("chunk was not an object");
      if (chunk.error !== undefined && chunk.error !== null)
        throw new ProviderResponseError(providerErrorMessage(chunk.error), apiKey);
      id ??= chunk.id;
      model ??= chunk.model;
      fingerprint ??= chunk.system_fingerprint;
      if (isObject(chunk.usage)) usage = chunk.usage;
      if (chunk.choices === undefined && isObject(chunk.usage)) return;
      if (!Array.isArray(chunk.choices)) throw malformed("chunk had no choices");
      const choice: unknown = chunk.choices[0];
      if (choice === undefined) return;
      if (!isObject(choice)) throw malformed("choice was malformed");
      if (choice.error !== undefined && choice.error !== null)
        throw new ProviderResponseError(providerErrorMessage(choice.error), apiKey);
      if (choice.index !== undefined && choice.index !== 0) throw malformed("choice index was unexpected");
      if (typeof choice.finish_reason === "string") finishReason = choice.finish_reason;
      const delta = choice.delta;
      if (delta === undefined || delta === null) return;
      if (!isObject(delta)) throw malformed("delta was malformed");
      if (delta.role !== undefined && delta.role !== null && delta.role !== "assistant")
        throw malformed("delta role was unexpected");
      if (delta.content !== undefined && delta.content !== null) {
        const fragment = delta.content;
        if (typeof fragment !== "string") throw malformed("content was not text");
        grow(fragment);
        content = (content ?? "") + fragment;
        if (fragment) notify(() => handlers.onContentDelta?.(fragment));
      }
      if (delta.tool_calls !== undefined && delta.tool_calls !== null) {
        if (!Array.isArray(delta.tool_calls)) throw malformed("tool_calls was not an array");
        delta.tool_calls.forEach(toolCall);
      }
    },
    payload(): unknown {
      if (!done && finishReason === null)
        throw new ProviderTransportError("Provider stream ended before the completion finished");
      return {
        id,
        model,
        system_fingerprint: fingerprint,
        usage,
        choices: [
          {
            finish_reason: finishReason,
            message: {
              role: "assistant",
              content: content === "" && calls.length > 0 ? null : content,
              ...(calls.length > 0
                ? {
                    tool_calls: calls.map((call) => ({
                      id: call.id,
                      type: "function",
                      function: { name: call.name, arguments: call.arguments },
                    })),
                  }
                : {}),
            },
          },
        ],
      };
    },
  };
}

/**
 * Reads an event stream. A server that ignored `stream` and answered with one JSON object is read
 * as that ordinary response, so the request is never sent a second time.
 */
async function readStreamedPayload(
  response: Response,
  assembler: ReturnType<typeof createChunkAssembler>,
): Promise<unknown> {
  if (!response.body) throw new ProviderProtocolError("Provider completion response had no body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const decode = (value?: Uint8Array) => {
    try {
      return value ? decoder.decode(value, { stream: true }) : decoder.decode();
    } catch (error) {
      throw new ProviderProtocolError("Provider completion response was not valid UTF-8", { cause: error });
    }
  };
  let buffer = "";
  let data: string[] = [];
  let mode: "unknown" | "events" | "json" = "unknown";
  let bytes = 0;
  const flush = () => {
    if (data.length === 0) return;
    const event = data.join("\n");
    data = [];
    assembler.event(event);
  };
  const line = (raw: string) => {
    const text = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (text === "") return flush();
    if (text.startsWith("data:")) data.push(text.slice(5).replace(/^ /, ""));
    else if (!/^(?::|event:|id:|retry:)/.test(text))
      throw new ProviderProtocolError("Provider stream contained a malformed line");
  };
  try {
    while (!assembler.done) {
      const { done, value } = await reader.read();
      const text = decode(done ? undefined : value);
      bytes += value?.byteLength ?? 0;
      buffer += text;
      if (mode === "unknown" && buffer.trim()) mode = buffer.trimStart().startsWith("{") ? "json" : "events";
      if (bytes > (mode === "json" ? PROVIDER_SUCCESS_BODY_BYTE_LIMIT : PROVIDER_STREAM_WIRE_BYTE_LIMIT))
        throw new ProviderProtocolError("Provider completion response exceeded the byte limit");
      if (mode === "events") {
        let newline = buffer.indexOf("\n");
        while (newline !== -1 && !assembler.done) {
          line(buffer.slice(0, newline));
          buffer = buffer.slice(newline + 1);
          newline = buffer.indexOf("\n");
        }
        if (buffer.length > PROVIDER_SUCCESS_BODY_BYTE_LIMIT)
          throw new ProviderProtocolError("Provider stream line exceeded the byte limit");
      }
      if (done) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  if (mode === "json") {
    try {
      return JSON.parse(buffer);
    } catch (error) {
      throw new ProviderProtocolError("Provider completion response was not valid JSON", { cause: error });
    }
  }
  // A final line without its newline is only trusted if it is a whole chunk; a cut one raises.
  if (!assembler.done && buffer) line(buffer);
  if (!assembler.done) flush();
  return assembler.payload();
}

/**
 * {@link completeWithProvider} with `stream: true`: same request rules, limits, redirect refusal,
 * deadline, error classes and result shape, plus fragment callbacks. An endpoint that rejects the
 * streaming request itself (400/422 naming it, so nothing was generated or billed) is retried once
 * without streaming and remembered. No other failure is ever retried here.
 */
export async function completeWithProviderStreaming(
  input: ProviderCompletionInput,
  handlers: CompletionStreamHandlers = {},
): Promise<ProviderCompletionResult> {
  const prepared = prepareCompletion(input);
  const endpoint = `${prepared.baseUrl}\n${prepared.requestedModel}`;
  if (nonStreamingEndpoints.has(endpoint)) return completeWithProvider(input);
  const assembler = createChunkAssembler(prepared, handlers, input.provider.apiKey);
  const streamed: PreparedCompletion = {
    ...prepared,
    body: { stream_options: { include_usage: true }, ...prepared.body, stream: true },
  };
  try {
    return await sendCompletion(input, streamed, (response) => readStreamedPayload(response, assembler));
  } catch (error) {
    if (
      !(error instanceof ProviderHttpError) ||
      (error.status !== 400 && error.status !== 422) ||
      !/stream/i.test(error.detail)
    )
      throw error;
    nonStreamingEndpoints.add(endpoint);
    return completeWithProvider(input);
  }
}
