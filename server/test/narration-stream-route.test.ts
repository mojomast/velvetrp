// Route-level narration streaming (a real provider on a local socket) and the merged newDetails form.
import DatabaseDriver from "better-sqlite3";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { adventureTurnStreamEventSchema, type AdventureTurnStreamEvent } from "@velvet/contracts";
import type { AdventureAgentDependencies } from "../src/agent/adventureOrchestrator.js";
import { buildApp } from "../src/app.js";
import { defaultHarnessSettings, defaultProviderSettings } from "../src/defaults.js";
import type { ProviderCompletionInput, ProviderCompletionResult } from "../src/provider/index.js";
import { createRepository } from "../src/repo/index.js";
import {
  pause,
  sendJson,
  startSseProvider,
  streamToolCall,
  toolArguments,
  toolStart,
  type SseHandler,
} from "./fixtures/sseProvider.js";
import { useTmpDataDir } from "./helpers.js";
import { clearR8Flags, enableR8Flags, startQuickAdventure, type R8App, type R8Ids } from "./r8-http-harness.js";

useTmpDataDir();
let close: (() => Promise<void>) | null = null;
afterEach(async () => {
  clearR8Flags();
  await close?.();
  close = null;
});

const NARRATION = "submit_adventure_narration";
const FIRST = "The lamp gutters softly over the quiet room.";
const GOOD = `${FIRST} Rain keeps tapping at the shutters.`;
const BAD = `${FIRST} You receive 50 gold coins from the keeper. The rain stops.`;

const database = () => new DatabaseDriver(path.join(process.env.VELVET_DATA_DIR!, "velvet.sqlite"));
const rows = (sql: string) => {
  const db = database();
  try {
    return db.prepare(sql).all() as Record<string, unknown>[];
  } finally {
    db.close();
  }
};

async function turn(app: R8App, ids: R8Ids, idempotencyKey = "stream-turn", expectedRevision?: number) {
  const boot = await app.inject({
    method: "GET",
    url: `/api/rpg/v1/campaigns/${ids.campaignId}/rooms/${encodeURIComponent(ids.sessionId)}/play-bootstrap`,
  });
  const revision = expectedRevision ?? (boot.json().expectedRevision as number);
  const response = await app.inject({
    method: "POST",
    url: "/api/rpg/v1/adventure-turns/stream",
    headers: { "content-type": "application/json" },
    payload: {
      campaignId: ids.campaignId,
      sessionId: ids.sessionId,
      actorId: ids.actorId,
      declaration: "I look around.",
      expectedRevision: revision,
      idempotencyKey,
    },
  });
  expect(response.statusCode, response.body).toBe(200);
  const events: AdventureTurnStreamEvent[] = response.body
    .split("\n\n")
    .filter((frame) => frame.startsWith("event: "))
    .map((frame) => adventureTurnStreamEventSchema.parse(JSON.parse(frame.split("\ndata: ")[1]!)));
  const texts = (type: "narration_preview" | "narration_delta") =>
    events.flatMap((event) => (event.type === type ? [event.payload.text] : []));
  return { revision, previews: texts("narration_preview"), finals: texts("narration_delta") };
}

/** The production path: no injected completion, so the route talks to the local endpoint itself. */
async function liveApp(narrate: SseHandler) {
  enableR8Flags();
  const server = await startSseProvider((body, response) => {
    if (JSON.stringify(body.tools ?? []).includes(NARRATION)) return narrate(body, response);
    sendJson(response, { choices: [{ finish_reason: "stop", message: { role: "assistant", content: "done" } }] });
  });
  const app = buildApp({ campaignRepositoryFactory: () => createRepository() });
  close = async () => {
    await app.close();
    await server.close();
  };
  const saved = await app.inject({
    method: "PUT",
    url: "/api/provider",
    payload: { baseUrl: server.baseUrl, model: "stream-test" },
  });
  expect(saved.statusCode, saved.body).toBe(200);
  const ids = await startQuickAdventure(app, "assisted");
  const narrationRequests = () =>
    server.requests.filter((body) => JSON.stringify(body.tools ?? []).includes(NARRATION));
  return { app, ids, narrationRequests };
}
const args = (narration: string) => JSON.stringify({ narration });

describe("narration preview over the turn stream", () => {
  it("previews whole sentences, keeps the final delta authoritative and never replays previews", async () => {
    const { app, ids, narrationRequests } = await liveApp((_body, response) =>
      streamToolCall(response, NARRATION, args(GOOD), 5),
    );
    const first = await turn(app, ids);
    expect(narrationRequests()).toHaveLength(1);
    expect(narrationRequests()[0]!.stream).toBe(true);
    expect(first.previews).toEqual([FIRST, GOOD]);
    expect(first.finals).toEqual([GOOD]);
    const replay = await turn(app, ids, "stream-turn", first.revision);
    expect(replay.previews).toEqual([]);
    expect(replay.finals).toEqual([GOOD]);
    expect(narrationRequests()).toHaveLength(1);
    expect(rows("SELECT prompt_tokens p,completion_tokens c FROM adventure_narration_dispatches_v60")).toEqual([
      { p: 11, c: 5 },
    ]);
  });

  it("stops the preview at a sentence the gate refuses and lets the repair replace it", async () => {
    let attempt = 0;
    const { app, ids } = await liveApp((_body, response) =>
      streamToolCall(response, NARRATION, args(attempt++ === 0 ? BAD : GOOD)),
    );
    const played = await turn(app, ids);
    expect(attempt).toBe(2);
    expect(played.previews.join("\n")).not.toContain("gold");
    expect(played.previews[0]).toBe(FIRST);
    expect(played.previews.at(-1)).toBe(GOOD);
    expect(played.finals).toEqual([GOOD]);
  });

  it("falls back after a mid-stream disconnect with one dispatch", async () => {
    const { app, ids, narrationRequests } = await liveApp(async (_body, response) => {
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write(toolStart(NARRATION) + toolArguments(`{"narration":"${FIRST} Then`));
      await pause();
      response.destroy();
    });
    const played = await turn(app, ids);
    expect(played.previews).toEqual([FIRST]);
    expect(played.finals).toHaveLength(1);
    expect(played.finals[0]).not.toContain("lamp gutters");
    expect(narrationRequests()).toHaveLength(1);
  });

  it("uses a non-streaming server's ordinary answer without previews", async () => {
    const { app, ids, narrationRequests } = await liveApp((_body, response) =>
      sendJson(response, {
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              content: null,
              tool_calls: [{ id: "c", type: "function", function: { name: NARRATION, arguments: args(GOOD) } }],
            },
          },
        ],
      }),
    );
    const played = await turn(app, ids);
    expect(played.previews).toEqual([]);
    expect(played.finals).toEqual([GOOD]);
    expect(narrationRequests()).toHaveLength(1);
  });
});

const detail = { subjectKind: "location", predicate: "person-marta", value: "Marta tends the lamp." };

async function detailApp(level: "assisted" | "autopilot", narrate: (call: number) => Record<string, unknown>) {
  enableR8Flags();
  const calls: ProviderCompletionInput[] = [];
  const narrations: ProviderCompletionInput[] = [];
  const dependencies: AdventureAgentDependencies = {
    complete: async (input): Promise<ProviderCompletionResult> => {
      calls.push(input);
      const reply = (name: string | null, value?: unknown): ProviderCompletionResult => ({
        message: {
          role: "assistant",
          content: name ? null : "done",
          toolCalls: name ? [{ id: `call-${calls.length}`, name, arguments: JSON.stringify(value) }] : [],
        },
        usage: null,
        model: { requestedModel: "test", responseModel: "test" },
      });
      if (!input.tools?.some((tool) => tool.name === NARRATION)) return reply(null);
      narrations.push(input);
      const location = JSON.stringify(input.messages).match(/currentLocation\\":\{\\"id\\":\\"([^"\\]+)/)?.[1];
      const value = narrate(narrations.length);
      if (Array.isArray(value.newDetails))
        value.newDetails = value.newDetails.map((entry) =>
          entry && typeof entry === "object" ? { subjectId: location ?? "unknown", ...entry } : entry,
        );
      return reply(NARRATION, value);
    },
    getProvider: async () => ({ ...defaultProviderSettings(), model: "test" }),
    getHarness: async () => defaultHarnessSettings(),
    now: () => new Date(),
  };
  const app = buildApp({
    campaignRepositoryFactory: () => createRepository(),
    adventureAgentDependencies: dependencies,
  });
  close = () => app.close();
  const ids = await startQuickAdventure(app, level);
  return { app, ids, calls, narrations };
}
const facts = () => rows("SELECT value_text value,significance FROM world_facts WHERE predicate='person-marta'");
const separateReconcile = (calls: ProviderCompletionInput[]) =>
  calls.filter((input) => input.tools?.some((tool) => tool.name === "submit_narration_details"));

describe("details merged into narration", () => {
  it("stores the accepted response's valid details, drops malformed ones and makes no extra call", async () => {
    const played = await detailApp("autopilot", () => ({
      narration: GOOD,
      newDetails: [{ subjectKind: "nonsense" }, 7, detail],
    }));
    expect((await turn(played.app, played.ids)).finals).toEqual([GOOD]);
    expect(Object.keys(played.narrations[0]!.tools![0]!.parameters.properties as object)).toEqual([
      "narration",
      "newDetails",
    ]);
    expect(facts()).toEqual([{ value: detail.value, significance: "minor" }]);
    expect(separateReconcile(played.calls)).toEqual([]);
  });

  it("never fails narration over a newDetails that is not a list", async () => {
    const played = await detailApp("autopilot", () => ({ narration: GOOD, newDetails: "nope" }));
    expect((await turn(played.app, played.ids)).finals).toEqual([GOOD]);
    expect(facts()).toEqual([]);
  });

  it("keeps only the repair's details, and none from a rejected response or a fallback", async () => {
    const repaired = await detailApp("autopilot", (call) =>
      call === 1 ? { narration: BAD, newDetails: [detail] } : { narration: GOOD },
    );
    expect((await turn(repaired.app, repaired.ids)).finals).toEqual([GOOD]);
    expect(repaired.narrations).toHaveLength(2);
    expect(facts()).toEqual([]);
    await close?.();
    const fallen = await detailApp("autopilot", () => ({ narration: BAD, newDetails: [detail] }));
    expect((await turn(fallen.app, fallen.ids, "fallback-turn")).finals[0]).not.toContain("gold");
    expect(facts()).toEqual([]);
    expect(separateReconcile(fallen.calls)).toEqual([]);
  });

  it("leaves the assisted narration schema and messages without the detail form", async () => {
    const played = await detailApp("assisted", () => ({ narration: GOOD }));
    await turn(played.app, played.ids);
    const request = played.narrations[0]!;
    expect(request.tools![0]!.parameters).toEqual({
      type: "object",
      properties: { narration: { type: "string", minLength: 1, maxLength: 8_000 } },
      required: ["narration"],
      additionalProperties: false,
    });
    expect(JSON.stringify(request.messages)).not.toContain("NEW DETAIL");
  });
});
