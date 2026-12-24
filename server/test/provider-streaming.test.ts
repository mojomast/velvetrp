import { afterEach, describe, expect, it } from "vitest";
import { createNarrationArgumentDecoder, createNarrationPreviewer } from "../src/agent/narrationPreview.js";
import { defaultHarnessSettings, defaultProviderSettings } from "../src/defaults.js";
import { getPromptPreset } from "../src/presets.js";
import {
  completeWithProviderStreaming,
  ProviderHttpError,
  ProviderProtocolError,
  ProviderRedirectError,
  ProviderTimeoutError,
  ProviderTransportError,
  type ProviderCompletionInput,
} from "../src/provider/index.js";
import { providerNarrationMatchesReceipts } from "../src/routes/rpg/v1/adventureTurns.js";
import {
  finish,
  pause,
  sendJson,
  sseEvent,
  startSseProvider,
  streamToolCall,
  toolArguments,
  toolCompletion,
  toolStart,
  type SseHandler,
} from "./fixtures/sseProvider.js";

let close: (() => Promise<void>) | null = null;
afterEach(async () => {
  await close?.();
  close = null;
});

async function run(handler: SseHandler, override: Partial<ProviderCompletionInput["provider"]> = {}) {
  const server = await startSseProvider(handler);
  close = server.close;
  const fragments: string[] = [];
  const input: ProviderCompletionInput = {
    provider: { ...defaultProviderSettings(), baseUrl: server.baseUrl, model: "m", ...override },
    harness: defaultHarnessSettings(),
    preset: getPromptPreset("default"),
    messages: [{ role: "user", content: "go" }],
    tools: [{ name: "say", parameters: { type: "object" } }],
    toolChoice: { name: "say" },
  };
  const call = () =>
    completeWithProviderStreaming(input, { onToolArgumentsDelta: (fragment) => fragments.push(fragment) });
  return { server, fragments, call };
}

const ARGS = JSON.stringify({ narration: 'She says "wait".\nThe café 🦊 sign creaks.' });

describe("streaming completion", () => {
  it("assembles a tool call split at arbitrary byte boundaries, with usage", async () => {
    const { server, fragments, call } = await run(async (_body, response) => {
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      const wire = Buffer.from(
        `: keepalive\r\n\r\n${toolStart("say")}${toolArguments(ARGS.slice(0, 20))}${toolArguments(ARGS.slice(20))}${finish(
          { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
        )}`,
      );
      for (let at = 0; at < wire.length; at += 9) {
        response.write(wire.subarray(at, at + 9));
        if (at % 90 === 0) await pause();
      }
      response.end();
    });
    const result = await call();
    expect(result.message.toolCalls).toEqual([{ id: "call-1", name: "say", arguments: ARGS }]);
    expect(result.message.content).toBeNull();
    expect(fragments.join("")).toBe(ARGS);
    expect(result.usage).toEqual({ promptTokens: 3, completionTokens: 4, totalTokens: 7 });
    expect(result.model.responseModel).toBe("m-served");
    expect(result.provenance?.finishReason).toBe("tool_calls");
    expect(server.requests[0]).toMatchObject({ stream: true, stream_options: { include_usage: true } });
  });

  it("tolerates missing usage", async () => {
    const { call } = await run((_body, response) => {
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.end(toolStart("say") + toolArguments(ARGS) + finish());
    });
    expect((await call()).usage).toBeNull();
  });

  it.each([
    ["malformed chunk", "data: {not json\n\n", ProviderProtocolError],
    ["stray line", "<html>oops</html>\n\n", ProviderProtocolError],
    [
      "non-text arguments",
      sseEvent({ choices: [{ delta: { tool_calls: [{ function: { arguments: 4 } }] } }] }),
      ProviderProtocolError,
    ],
  ])("raises on a %s instead of dropping it", async (_name, bad, error) => {
    const { server, call } = await run((_body, response) => {
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.end(toolStart("say") + bad + finish());
    });
    await expect(call()).rejects.toBeInstanceOf(error);
    expect(server.requests).toHaveLength(1);
  });

  it("fails a mid-stream disconnect or an unfinished stream, without a second request", async () => {
    for (const cut of [true, false]) {
      const { server, call } = await run(async (_body, response) => {
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        response.write(toolStart("say") + toolArguments('{"narration":"Half'));
        await pause();
        if (cut) response.destroy();
        else response.end();
      });
      await expect(call()).rejects.toBeInstanceOf(ProviderTransportError);
      expect(server.requests).toHaveLength(1);
      await close?.();
    }
  });

  it("reads a server that ignores stream as an ordinary response, dispatching once", async () => {
    const { server, fragments, call } = await run((_body, response) => sendJson(response, toolCompletion("say", ARGS)));
    expect((await call()).message.toolCalls?.[0]?.arguments).toBe(ARGS);
    expect(fragments).toEqual([]);
    expect(server.requests).toHaveLength(1);
  });

  it("retries without streaming only when the endpoint rejects the streaming request, and remembers it", async () => {
    const { server, call } = await run((body, response) =>
      body.stream
        ? sendJson(response, { error: { message: "stream_options is not supported" } }, 400)
        : sendJson(response, toolCompletion("say", ARGS)),
    );
    await call();
    await call();
    expect(server.requests.map((body) => body.stream)).toEqual([true, false, false]);
  });

  it("does not retry other failures, follows no redirect, and keeps the deadline", async () => {
    const limited = await run((_body, response) => sendJson(response, { error: "slow down" }, 429));
    await expect(limited.call()).rejects.toBeInstanceOf(ProviderHttpError);
    expect(limited.server.requests).toHaveLength(1);
    await close?.();
    const moved = await run((_body, response) => {
      response.writeHead(307, { Location: "http://127.0.0.1:1/elsewhere" });
      response.end();
    });
    await expect(moved.call()).rejects.toBeInstanceOf(ProviderRedirectError);
    await close?.();
    const stalled = await run(
      (_body, response) => {
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        response.write(toolStart("say"));
      },
      { requestTimeoutSeconds: 0.2 },
    );
    await expect(stalled.call()).rejects.toBeInstanceOf(ProviderTimeoutError);
  });
});

describe("narration preview decoding", () => {
  it("decodes escapes and surrogate pairs split at every position, whatever the key order", () => {
    const value = 'A "quote" \\ tab\t line\n 🦊 é / end.';
    const json = JSON.stringify({ newDetails: [{ narration: "no", value: "}" }], narration: value })
      .replace("🦊", "\\ud83e\\udd8a")
      .replace("é", "\\u00e9");
    for (let at = 0; at <= json.length; at += 1) {
      const decoder = createNarrationArgumentDecoder();
      decoder.push(json.slice(0, at));
      expect(decoder.push(json.slice(at))).toEqual({ text: value, closed: true });
    }
  });

  it("releases whole sentences only and stops for good at the first refused prefix", () => {
    const sent: string[] = [];
    const previewer = createNarrationPreviewer(
      (prefix) => !prefix.includes("gold"),
      (text) => sent.push(text),
    );
    for (const char of '{"narration":"Rain falls at 3.5 bells. A lamp gutters! You find gold. Night comes. "}')
      previewer.push(char);
    expect(sent).toEqual(["Rain falls at 3.5 bells.", "Rain falls at 3.5 bells. A lamp gutters!"]);
  });
});

describe("preview gate", () => {
  const travel = [{ kind: "travel", destination: "Keeper House" }] as never;
  const passes = (text: string, preview: boolean) =>
    providerNarrationMatchesReceipts(text, travel, null, null, [], preview);

  it("defers required mentions to the finished text but keeps every prohibition", () => {
    expect(passes("The road is wet.", true)).toBe(true);
    expect(passes("The road is wet.", false)).toBe(false);
    expect(passes("You arrive at Lantern Quay.", true)).toBe(false);
    expect(passes("You receive 50 gold coins.", true)).toBe(false);
  });
});
