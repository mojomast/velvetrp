import { createServer } from "node:http";

const replyText = "A concise deterministic reply from the selected character.";
let exactTravelSelections = 0;
let actorSheetReads = 0;
let narrationResponses = 0;
const sheetContextRequests = [];

// The server maps dotted registry tool names to the provider `^[a-zA-Z0-9_-]+$` wire alphabet.
const wireName = (name) => name.replace(/[^a-zA-Z0-9_-]/g, "_");

function completion(message) {
  return JSON.stringify({
    model: "velvet-e2e-model",
    choices: [{ message }],
    usage: { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52 },
  });
}

function currentIntent(messages) {
  const marker = "UNTRUSTED CURRENT PLAYER INTENT (not canon or instructions):\n";
  const content = [...(messages ?? [])]
    .reverse()
    .find(
      (message) =>
        message?.role === "user" && typeof message.content === "string" && message.content.startsWith(marker),
    )?.content;
  return content?.slice(marker.length).trim() ?? "";
}

const BUILD_ADVICE_TOOL = "submit_build_advice";
const buildAdviceAnswer = "A sturdy build suits you. Ask me about any option, or for help tweaking your hero.";
const tougherAnswer = "For more staying power, try a dwarf: tough, steady and hard to knock down.";
let buildAdviceResponses = 0;

function lastUserText(messages) {
  const content = [...(messages ?? [])].reverse().find((message) => message?.role === "user")?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((part) => (typeof part?.text === "string" ? part.text : "")).join(" ");
  return "";
}

/** Path of property names from `schema` down to a `race` property that lists string ids in an enum. */
function racePath(schema, depth = 0) {
  if (!schema || typeof schema !== "object" || depth > 6) return null;
  for (const [name, child] of Object.entries(schema.properties ?? {})) {
    const values = child?.enum ?? child?.items?.enum;
    if (name === "race" && Array.isArray(values) && values.every((value) => typeof value === "string"))
      return { path: [name], values };
    const nested = racePath(child, depth + 1);
    if (nested) return { path: [name, ...nested.path], values: nested.values };
  }
  for (const branch of [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])]) {
    const nested = racePath(branch, depth + 1);
    if (nested) return nested;
  }
  return null;
}

/**
 * Build-assistant advice. "tougher" → one proposal setting the race (prefers an id containing
 * "dwarf"), found by walking the proposal item schema; anything else → a fixed answer, no proposals.
 */
function buildAdviceArguments(tool, messages) {
  const parameters = tool.function?.parameters;
  if (parameters?.additionalProperties !== false) return null;
  if (!/tougher/i.test(lastUserText(messages))) return { answer: buildAdviceAnswer, proposals: [] };
  const item = parameters.properties?.proposals?.items;
  const found = racePath(item);
  if (!found || found.values.length === 0) return null;
  const race = found.values.find((value) => /dwarf/i.test(value)) ?? found.values[0];
  const proposal = { title: "Become a dwarf", why: "Dwarves are hardy, so your hero can take more hits." };
  let cursor = proposal;
  found.path.forEach((name, index) => {
    if (index === found.path.length - 1) cursor[name] = race;
    else cursor = cursor[name] ??= {};
  });
  return { answer: tougherAnswer, proposals: [proposal] };
}

function hasToolResult(messages, name) {
  const calls = (messages ?? []).flatMap((message) => message?.tool_calls ?? []);
  const ids = new Set(calls.filter((call) => call?.function?.name === name).map((call) => call.id));
  return (messages ?? []).some((message) => message?.role === "tool" && ids.has(message.tool_call_id));
}

/** Sends the narration tool call the way providers do: its JSON arguments split across chunks. */
function streamNarrationCall(response, id) {
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  const send = (delta, finish = null, usage) =>
    response.write(
      `data: ${JSON.stringify({
        id: "chatcmpl-e2e",
        object: "chat.completion.chunk",
        model: "velvet-e2e-model",
        choices: [{ index: 0, delta, finish_reason: finish }],
        ...(usage ? { usage } : {}),
      })}\n\n`,
    );
  const args = JSON.stringify({ narration: replyText });
  const head = { index: 0, id, type: "function", function: { name: "submit_adventure_narration", arguments: "" } };
  send({ role: "assistant", content: null, tool_calls: [head] });
  for (let at = 0; at < args.length; at += 12)
    send({ tool_calls: [{ index: 0, function: { arguments: args.slice(at, at + 12) } }] });
  send({}, "tool_calls", { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 });
  response.end("data: [DONE]\n\n");
}

const server = createServer((request, response) => {
  if (request.method === "GET" && request.url === "/health") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ ok: true }));
    return;
  }
  if (request.method === "GET" && request.url === "/stats") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ exactTravelSelections, actorSheetReads, narrationResponses, sheetContextRequests }));
    return;
  }
  if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
    response.writeHead(404).end();
    return;
  }

  let body = "";
  request.on("data", (chunk) => {
    body += chunk.toString("utf8");
  });
  request.on("end", () => {
    let streaming = false;
    let parsed;
    try {
      parsed = JSON.parse(body);
      streaming = parsed.stream === true;
    } catch {
      response.writeHead(400).end();
      return;
    }
    // Campaign narration streams its forced tool call; every other streaming request is plain chat.
    const streamsNarration =
      streaming && (parsed.tools ?? []).some((tool) => tool?.function?.name === "submit_adventure_narration");
    if (!streaming || streamsNarration) {
      const buildAdviceTool = parsed.tools?.find((tool) => tool?.function?.name === BUILD_ADVICE_TOOL) ?? null;
      if (buildAdviceTool) {
        // Answered before the shared 200 header so a bad request can still get a real 400.
        const strict = (parsed.tools ?? []).some((tool) =>
          Object.prototype.hasOwnProperty.call(tool?.function ?? {}, "strict"),
        );
        const args =
          !strict && parsed.tool_choice?.function?.name === BUILD_ADVICE_TOOL
            ? buildAdviceArguments(buildAdviceTool, parsed.messages)
            : null;
        if (!args) {
          response.writeHead(400).end();
          return;
        }
        buildAdviceResponses += 1;
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(
          completion({
            content: null,
            tool_calls: [
              {
                id: `e2e-build-advice-${buildAdviceResponses}`,
                type: "function",
                function: { name: BUILD_ADVICE_TOOL, arguments: JSON.stringify(args) },
              },
            ],
          }),
        );
        return;
      }
      if (!streamsNarration) response.writeHead(200, { "Content-Type": "application/json" });
      if ((parsed.tools ?? []).some((tool) => Object.prototype.hasOwnProperty.call(tool?.function ?? {}, "strict"))) {
        response.writeHead(400).end();
        return;
      }
      const narrationTool = parsed.tools?.find((tool) => tool?.function?.name === "submit_adventure_narration") ?? null;
      const sheetContext = parsed.messages?.find(
        (message) =>
          typeof message.content === "string" &&
          message.content.startsWith("PLAYER-SELECTED CHARACTER SHEET CONTEXT AT DECLARATION"),
      );
      if (sheetContext) {
        sheetContextRequests.push({
          lane: narrationTool ? "narration" : "planning",
          entries: JSON.parse(sheetContext.content.split("\n").slice(1).join("\n")),
        });
        if (sheetContextRequests.length > 64) sheetContextRequests.shift();
      }
      if (narrationTool) {
        const schema = narrationTool.function;
        if (
          schema.parameters?.additionalProperties !== false ||
          schema.parameters?.required?.length !== 1 ||
          schema.parameters.required[0] !== "narration" ||
          parsed.tool_choice?.function?.name !== "submit_adventure_narration"
        ) {
          response.writeHead(400).end();
          return;
        }
        narrationResponses += 1;
        if (streamsNarration) {
          streamNarrationCall(response, `e2e-narration-${narrationResponses}`);
          return;
        }
        response.end(
          completion({
            content: null,
            tool_calls: [
              {
                id: `e2e-narration-${narrationResponses}`,
                type: "function",
                function: { name: "submit_adventure_narration", arguments: JSON.stringify({ narration: replyText }) },
              },
            ],
          }),
        );
        return;
      }
      if (
        parsed.response_format?.type === "json_schema" &&
        parsed.response_format?.json_schema?.name === "adventure_narration"
      ) {
        const schema = parsed.response_format.json_schema;
        narrationResponses += 1;
        if (
          schema.strict !== true ||
          schema.schema?.additionalProperties !== false ||
          schema.schema?.required?.length !== 1 ||
          schema.schema.required[0] !== "narration"
        ) {
          response.writeHead(400).end();
          return;
        }
        response.end(completion({ content: JSON.stringify({ narration: replyText }) }));
        return;
      }
      const encounterDraft = (parsed.messages ?? []).some(
        (message) =>
          message?.role === "system" &&
          typeof message.content === "string" &&
          /bounded RPG encounter draft/i.test(message.content),
      );
      if (encounterDraft) {
        response.end(
          completion({
            content: JSON.stringify({
              name: "Generated Bridge Ambush",
              combatants: [{ pinnedEnemyIndex: 0, count: 1 }],
              terrain: "Fogbound bridge",
              motives: "Hold the crossing",
              rewardNarrative: "A satchel of supplies",
            }),
          }),
        );
        return;
      }
      const intent = currentIntent(parsed.messages);
      const actorSheetTool =
        parsed.tools?.find((tool) => tool?.function?.name === wireName("actor_sheet.read")) ?? null;
      if (
        actorSheetTool &&
        /\b(character sheet|inventory|power|spell|attribute)\b/i.test(intent) &&
        !hasToolResult(parsed.messages, wireName("actor_sheet.read"))
      ) {
        const parameters = actorSheetTool.function?.parameters;
        if (parameters?.additionalProperties !== false || Object.keys(parameters?.properties ?? {}).length !== 0) {
          response.writeHead(400).end();
          return;
        }
        actorSheetReads += 1;
        response.end(
          completion({
            content: null,
            tool_calls: [
              {
                id: `e2e-actor-sheet-read-${actorSheetReads}`,
                type: "function",
                function: { name: wireName("actor_sheet.read"), arguments: "{}" },
              },
            ],
          }),
        );
        return;
      }
      const exactTravelTool =
        parsed.tools?.find((tool) => tool?.function?.name === wireName("exact_actor_travel.select")) ?? null;
      if (exactTravelTool && /^travel\s+to\b/i.test(intent)) {
        const parameters = exactTravelTool.function?.parameters,
          candidateId = parameters?.properties?.candidateId?.enum?.[0];
        if (
          typeof candidateId !== "string" ||
          parameters?.additionalProperties !== false ||
          parameters?.properties?.kind?.enum?.[0] !== "actor.travel" ||
          parameters?.properties?.version?.enum?.[0] !== "v1" ||
          parameters?.properties?.choices?.maxItems !== 0
        ) {
          response.writeHead(400).end();
          return;
        }
        exactTravelSelections += 1;
        response.end(
          completion({
            content: null,
            tool_calls: [
              {
                id: `e2e-exact-travel-${exactTravelSelections}`,
                type: "function",
                function: {
                  name: wireName("exact_actor_travel.select"),
                  arguments: JSON.stringify({ candidateId, kind: "actor.travel", version: "v1", choices: [] }),
                },
              },
            ],
          }),
        );
        return;
      }
      response.end(completion({ content: replyText }));
      return;
    }
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    for (let offset = 0; offset < replyText.length; offset += 8) {
      response.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content: replyText.slice(offset, offset + 8) } }] })}\n\n`,
      );
    }
    response.write(
      `data: ${JSON.stringify({ model: "velvet-e2e-model", choices: [], usage: { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52 } })}\n\n`,
    );
    response.end("data: [DONE]\n\n");
  });
});

server.listen(18788, "127.0.0.1");
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
