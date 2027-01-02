import DatabaseDriver from "better-sqlite3";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach } from "vitest";
import { closeRepo } from "../src/repo/index.js";
import {
  createRepositoryForCorruptionTests,
  type CreateRepositoryOptions,
} from "../src/repo/campaignRepositoryOrchestration.js";
import type { Repository } from "../src/repo/campaign/index.js";

const tmpDirs: string[] = [];

/**
 * Temp data directories end with `-<owning pid>-<mkdtemp suffix>`. Each test file installs a
 * full starter catalog (~10 MB), so a crashed or killed run would otherwise leak its data
 * directory into `TMPDIR` forever and slowly fill a small temp filesystem.
 */
const OWNED_TEMP_DIRECTORY = /^.+-(?<pid>\d+)-[A-Za-z0-9]{6}$/;

function ownerAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to someone else; treat it as alive.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Removes temp directories whose owning process is gone. A directory is deleted only when its
 * name carries a PID that is no longer alive, so a concurrently running forked test can never
 * lose its live data directory, and PID reuse can only leave a stale directory behind, never
 * delete a live one. Safe to call from every test process.
 */
export function reapStaleTestDirectories(root = tmpdir()): number {
  let removed = 0;
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return 0;
  }
  for (const name of entries) {
    const pid = Number(OWNED_TEMP_DIRECTORY.exec(name)?.groups?.pid);
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid || ownerAlive(pid)) continue;
    const target = path.join(root, name);
    try {
      if (!statSync(target).isDirectory()) continue;
      rmSync(target, { recursive: true, force: true });
      removed += 1;
    } catch {
      // The owner or another reaper removed it first; nothing left to do.
    }
  }
  return removed;
}

export function makeTmpDir(prefix = "velvet-test-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), `${prefix}${process.pid}-`));
  tmpDirs.push(dir);
  return dir;
}

let reapedStaleDirectories = false;

export function makeTmpDataDir(): string {
  if (!reapedStaleDirectories) {
    reapedStaleDirectories = true;
    reapStaleTestDirectories();
  }
  const dir = makeTmpDir();
  process.env.VELVET_DATA_DIR = dir;
  closeRepo();
  return dir;
}

export function cleanupTmpDataDirs(): void {
  closeRepo();
  delete process.env.VELVET_DATA_DIR;
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}

export function useTmpDataDir(): void {
  beforeEach(() => {
    makeTmpDataDir();
  });
  afterEach(() => {
    cleanupTmpDataDirs();
  });
}

/** Opens a repository only after a test has deliberately malformed its persisted fixture. */
export function createCorruptionTestRepository(options: CreateRepositoryOptions = {}): Repository {
  return createRepositoryForCorruptionTests(options);
}

/** Registers the hostile function only for deliberate campaign-deletion corruption fixtures. */
export function authorizeCampaignDeletionForTest(db: import("better-sqlite3").Database, campaignId: string): void {
  db.function("velvet_campaign_delete_authorized", (candidate: unknown) => (candidate === campaignId ? 1 : 0));
}

/** Removes a campaign inside a deliberate corruption fixture, then restores the current trigger DDL. */
export function deleteCampaignForCorruptionTest(db: import("better-sqlite3").Database, campaignId: string): void {
  authorizeCampaignDeletionForTest(db, campaignId);
  const names = [
    "campaigns_prevent_physical_delete_v22",
    "character_draft_campaign_deletions_v22_inert_insert",
    "character_draft_campaign_deletions_v22_inert_update",
    "character_draft_campaign_deletions_v22_inert_delete",
    "dm_control_delete",
  ];
  const rows = db
    .prepare(`SELECT name,sql FROM sqlite_master WHERE type='trigger' AND name IN (${names.map(() => "?").join(",")})`)
    .all(...names) as Array<{ name: string; sql: string }>;
  if (rows.length !== 0 && rows.length !== names.length)
    throw new Error("campaign deletion guards are incomplete in the corruption fixture");
  try {
    for (const row of rows) db.exec(`DROP TRIGGER ${row.name}`);
    db.prepare("DELETE FROM dm_control WHERE campaign_id=?").run(campaignId);
    db.prepare("DELETE FROM campaigns WHERE id=?").run(campaignId);
  } finally {
    for (const row of rows) db.exec(row.sql);
  }
}

export interface FakeProvider {
  baseUrl: string;
  requests: Array<{
    model: string;
    messageCount: number;
    lastUserContent: string | null;
    systemContent: string;
    authorization: string | null;
  }>;
  sceneRequests: Array<{
    model: string;
    messageCount: number;
    lastUserContent: string | null;
    systemContent: string;
    authorization: string | null;
  }>;
  close: () => Promise<void>;
}

export interface FakeProviderOptions {
  replyText?: string;
  replyTexts?: string[];
  delayMs?: number;
  chunkSize?: number;
}

export async function startFakeProvider(
  replyTextOrOptions: string | FakeProviderOptions = "A warm, fictional reply between consenting adults.",
): Promise<FakeProvider> {
  const options: FakeProviderOptions =
    typeof replyTextOrOptions === "string" ? { replyText: replyTextOrOptions } : replyTextOrOptions;
  const replyText = options.replyText ?? "A warm, fictional reply between consenting adults.";
  let replyIndex = 0;
  const delayMs = options.delayMs ?? 0;
  const chunkSize = options.chunkSize ?? 7;
  const requests: FakeProvider["requests"] = [];
  const sceneRequests: FakeProvider["sceneRequests"] = [];
  const server: Server = createServer((req, res) => {
    if (req.method === "POST" && req.url === "/v1/chat/completions") {
      let body = "";
      req.on("data", (chunk: Buffer) => {
        body += chunk.toString("utf8");
      });
      req.on("end", () => {
        let stream = false;
        let sceneRequest = false;
        try {
          const parsed = JSON.parse(body) as {
            model?: string;
            stream?: boolean;
            messages?: Array<{ role: string; content: string }>;
          };
          const messages = parsed.messages ?? [];
          const lastUser = [...messages].reverse().find((message) => message.role === "user");
          stream = parsed.stream === true;
          const captured = {
            model: parsed.model ?? "",
            messageCount: messages.length,
            lastUserContent: lastUser?.content ?? null,
            systemContent: messages
              .filter((message) => message.role === "system")
              .map((message) => message.content)
              .join("\n"),
            authorization: typeof req.headers.authorization === "string" ? req.headers.authorization : null,
          };
          sceneRequest = captured.systemContent.includes("SCENE STATE SYNTHESIZER");
          if (sceneRequest) sceneRequests.push(captured);
          else requests.push(captured);
        } catch {
          // Ignore malformed bodies in the fake provider.
        }
        const respond = () => {
          const currentReply = sceneRequest
            ? "Location & time:\n- Observatory at night\nParticipants:\n- Everyone is alert\nObjects & environment:\n- A brass key is present\nRelationships & knowledge:\n- none established\nActive goals & tensions:\n- Determine what the key opens"
            : (options.replyTexts?.[replyIndex++] ?? replyText);
          if (!stream) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ choices: [{ message: { content: currentReply } }] }));
            return;
          }
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          for (let i = 0; i < currentReply.length; i += chunkSize) {
            const delta = currentReply.slice(i, i + chunkSize);
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: delta } }] })}\n\n`);
          }
          res.write(
            `data: ${JSON.stringify({ model: "fake-model", choices: [], usage: { prompt_tokens: 120, completion_tokens: 24, total_tokens: 144 } })}\n\n`,
          );
          res.write("data: [DONE]\n\n");
          res.end();
        };
        if (delayMs > 0) setTimeout(respond, delayMs);
        else respond();
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    sceneRequests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

/**
 * Turns a freshly created store back into the pre-versioning shape that legacy upgrade fixtures
 * describe: no objects from registered migrations and no version stamp.
 */
export function downgradeToPreVersionedSchema(db: import("better-sqlite3").Database): void {
  downgradeToSchemaV2(db);
  for (const table of [
    "turn_attempt_executions",
    "campaign_scene_summaries",
    "world_scheduled_events",
    "world_clocks",
    "world_entity_status",
    "world_facts",
    "world_effect_commands",
    "campaign_autonomy",
  ])
    db.exec(`DROP TABLE IF EXISTS ${table}`);
  db.pragma("user_version = 0");
}

/** Removes the v4 character draft reallocation table (its triggers drop with it). */
export function downgradeToSchemaV3(db: import("better-sqlite3").Database): void {
  db.exec("DROP TABLE IF EXISTS character_draft_allocations_v1");
  db.pragma("user_version = 3");
}

/** Removes the v3 rewind objects and puts the baseline guards it replaced back. */
export function downgradeToSchemaV2(db: import("better-sqlite3").Database): void {
  downgradeToSchemaV3(db);
  const sql = (name: string) => readFileSync(new URL(`../src/repo/db/${name}`, import.meta.url), "utf8");
  const baseline = new DatabaseDriver(":memory:");
  baseline.exec(sql("currentSchema.sql"));
  for (const [, trigger] of sql("rewindSchema.sql").matchAll(/^DROP TRIGGER (\w+);$/gm)) {
    const original = baseline.prepare("SELECT sql FROM sqlite_master WHERE name=?").get(trigger) as { sql: string };
    db.exec(`DROP TRIGGER IF EXISTS ${trigger}`);
    db.exec(original.sql);
  }
  baseline.close();
  for (const table of ["campaign_checkpoint_state_snapshots", "campaign_rewound_records", "campaign_restore_windows"])
    db.exec(`DROP TABLE IF EXISTS ${table}`);
  db.pragma("user_version = 2");
}
