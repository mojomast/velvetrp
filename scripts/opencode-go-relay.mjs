#!/usr/bin/env node
/**
 * Loopback relay for the live playtest. VelvetRP sends credentials only to known hosts or loopback, so the
 * key stays here: the relay adds it, plus the app name and session ID that OpenCode Go asks clients to send.
 * It forwards one route to one fixed upstream and never logs headers or prompts.
 */
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

const UPSTREAM = "https://opencode.ai/inference/go/openai/v1/chat/completions";
const key = (process.env.OPENCODE_GO_API_KEY ?? "").trim();
if (!key) throw new Error("OPENCODE_GO_API_KEY is required");
const session = randomUUID();
/** One upstream request at a time, with a pause between them, so a playtest never crowds the account. */
const GAP_MS = 1_000;
let queue = Promise.resolve();
const takeTurn = async () => {
  const previous = queue;
  let release;
  queue = new Promise((resolve) => (release = resolve));
  await previous;
  return () => setTimeout(release, GAP_MS);
};

createServer(async (request, response) => {
  if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
    response.writeHead(404).end();
    return;
  }
  const abort = new AbortController();
  response.on("close", () => abort.abort());
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const release = await takeTurn();
  const started = Date.now();
  try {
    const upstream = await fetch(UPSTREAM, {
      method: "POST",
      redirect: "error",
      signal: abort.signal,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${key}`,
        "user-agent": "velvetrp-playtest/1.0",
        "x-opencode-session": session,
      },
      body: Buffer.concat(chunks),
    });
    console.log(`upstream ${upstream.status} after ${Date.now() - started} ms`);
    response.writeHead(upstream.status, {
      "content-type": upstream.headers.get("content-type") ?? "application/json",
    });
    if (!upstream.ok) {
      const text = await upstream.text();
      console.log(text.replaceAll(key, "[REDACTED]").slice(0, 400));
      response.end(text);
    } else response.end(Buffer.from(await upstream.arrayBuffer()));
  } catch (error) {
    console.log(`relay failed: ${error instanceof Error ? error.name : "unknown"}`);
    if (!response.headersSent) response.writeHead(502);
    response.end();
  } finally {
    release();
  }
}).listen(8899, "127.0.0.1", () => console.log("relay ready"));
