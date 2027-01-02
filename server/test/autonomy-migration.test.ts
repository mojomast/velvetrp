import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openRepositoryDatabase } from "../src/repo/db/connection.js";
import { SCHEMA_VERSION } from "../src/repo/db/migrations/index.js";
import { downgradeToPreVersionedSchema, downgradeToSchemaV2 } from "./helpers.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const V2_TABLES = [
  "turn_attempt_executions",
  "campaign_scene_summaries",
  "world_scheduled_events",
  "world_clocks",
  "world_entity_status",
  "world_facts",
  "world_effect_commands",
  "campaign_autonomy",
];

/** A v1 store is the current store without the v2 tables (their triggers and indexes drop with them). */
function v1Store(version: number): string {
  const dir = mkdtempSync(path.join(tmpdir(), "velvet-autonomy-"));
  dirs.push(dir);
  const db = openRepositoryDatabase(dir);
  downgradeToPreVersionedSchema(db);
  db.pragma(`user_version = ${version}`);
  db.prepare("INSERT INTO principals(id,display_name,is_local) VALUES('kept','Kept',0)").run();
  db.close();
  return dir;
}

describe("schema v2 migration", () => {
  it.each([0, 1])("upgrades a v1 store stamped %i with a backup and keeps its data", (version) => {
    const dir = v1Store(version);
    const db = openRepositoryDatabase(dir);
    try {
      expect(db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
      for (const table of V2_TABLES)
        expect(db.prepare(`SELECT count(*) count FROM ${table}`).get()).toEqual({ count: 0 });
      expect(db.prepare("SELECT display_name name FROM principals WHERE id='kept'").get()).toEqual({ name: "Kept" });
      expect(readdirSync(dir).some((name) => name.includes(".pre-v2-"))).toBe(true);
    } finally {
      db.close();
    }
    openRepositoryDatabase(dir).close();
  });

  it("refuses a v1 store that carries an unrecognized object", () => {
    const dir = v1Store(1);
    const db = openRepositoryDatabase(dir);
    downgradeToPreVersionedSchema(db);
    db.exec("CREATE TABLE stray(x)");
    db.pragma("user_version = 1");
    db.close();
    expect(() => openRepositoryDatabase(dir)).toThrow(/does not match the current development schema/);
  });
});

const V3_TABLES = ["campaign_checkpoint_state_snapshots", "campaign_rewound_records", "campaign_restore_windows"];

describe("schema v3 migration", () => {
  it.each([0, 1, 2])("upgrades a store stamped %i to the rewind schema and keeps its data", (version) => {
    const dir = mkdtempSync(path.join(tmpdir(), "velvet-rewind-"));
    dirs.push(dir);
    const old = openRepositoryDatabase(dir);
    const current = old.prepare("SELECT name,sql FROM sqlite_master ORDER BY name").all();
    if (version === 2) downgradeToSchemaV2(old);
    else downgradeToPreVersionedSchema(old);
    old.pragma(`user_version = ${version}`);
    old.prepare("INSERT INTO principals(id,display_name,is_local) VALUES('kept','Kept',0)").run();
    old.close();
    const db = openRepositoryDatabase(dir);
    try {
      expect(db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
      for (const table of V3_TABLES)
        expect(db.prepare(`SELECT count(*) count FROM ${table}`).get()).toEqual({ count: 0 });
      expect(db.prepare("SELECT name,sql FROM sqlite_master ORDER BY name").all()).toEqual(current);
      expect(db.prepare("SELECT display_name name FROM principals WHERE id='kept'").get()).toEqual({ name: "Kept" });
      expect(readdirSync(dir).some((name) => name.includes(".pre-v3-"))).toBe(true);
    } finally {
      db.close();
    }
  });
});
