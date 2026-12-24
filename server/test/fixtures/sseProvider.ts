// A local OpenAI-compatible endpoint for streaming tests. Every write is flushed separately so the client
// sees the split points the test chose.
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export type SseHandler = (body: Record<string, unknown>, response: ServerResponse) => void | Promise<void>;

export async function startSseProvider(handler: SseHandler) {
  const requests: Record<string, unknown>[] = [];
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => (raw += chunk));
    req.on("end", () => {
      const body = JSON.parse(raw) as Record<string, unknown>;
      requests.push(body);
      void handler(body, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

export const sseEvent = (chunk: unknown) => `data: ${JSON.stringify(chunk)}\n\n`;

export const toolStart = (name: string, id = "call-1") =>
  sseEvent({
    id: "resp-1",
    model: "m-served",
    choices: [
      {
        index: 0,
        delta: { role: "assistant", tool_calls: [{ index: 0, id, type: "function", function: { name } }] },
      },
    ],
  });

export const toolArguments = (fragment: string) =>
  sseEvent({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: fragment } }] } }] });

export const finish = (usage?: unknown) =>
  sseEvent({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }) +
  (usage ? sseEvent({ choices: [], usage }) : "") +
  "data: [DONE]\n\n";

/** Streams one forced tool call, the arguments cut into `size`-character fragments. */
export async function streamToolCall(response: ServerResponse, name: string, args: string, size = 7) {
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.write(toolStart(name));
  for (let at = 0; at < args.length; at += size) response.write(toolArguments(args.slice(at, at + size)));
  await pause();
  response.end(finish({ prompt_tokens: 11, completion_tokens: 5, total_tokens: 16 }));
}

export function sendJson(response: ServerResponse, body: unknown, status = 200) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}

export const toolCompletion = (name: string, args: string) => ({
  choices: [
    {
      finish_reason: "tool_calls",
      message: {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "call-json", type: "function", function: { name, arguments: args } }],
      },
    },
  ],
});
