import DatabaseDriver from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CHARACTER_BUILDER_STANDARD_ARRAY,
  characterDraftPresetsHttpResponseSchema,
  characterDraftPreviewHttpResponseSchema,
} from "@velvet/contracts";
import { openRepositoryDatabase } from "../src/repo/db/connection.js";
import { SCHEMA_VERSION } from "../src/repo/db/migrations/index.js";
import {
  createRepository,
  MECHANICS_STARTER_CATALOG,
  SRD_5_1_STARTER_CATALOG,
  type Repository,
} from "../src/repo/index.js";
import { downgradeToSchemaV3, useTmpDataDir } from "./helpers.js";

useTmpDataDir();
const OWNER = "local-owner";
const dataDir = () => process.env.VELVET_DATA_DIR as string;
const dbPath = () => path.join(dataDir(), "velvet.sqlite");
const SRD_IDS = ["strength", "dexterity", "constitution", "intelligence", "wisdom", "charisma"] as const;
const VELVET_IDS = ["might", "agility", "resolve", "insight", "presence", "craft"] as const;
const array = (ids: readonly string[]) =>
  Object.fromEntries(ids.map((id, index) => [id, CHARACTER_BUILDER_STANDARD_ARRAY[index]])) as never;

function clock() {
  let tick = 0;
  return { now: () => new Date(Date.UTC(2031, 0, 1, 0, 0, tick++)) };
}

function persona(repo: Repository, name: string) {
  return repo.createCharacter({ name, age: 30, archetype: "Explorer", boundaries: "", fictionalConfirmed: true });
}

function srdSetup() {
  const repo = createRepository({ dataDir: dataDir(), clock: clock() });
  const campaign = repo.createCampaign(OWNER, { name: "Studio" });
  repo.installSrdStarterCatalog(OWNER);
  repo.configureSrdStarterCatalog(OWNER, campaign.id, { expectedRevision: 0, idempotencyKey: "catalog" });
  return { repo, campaign };
}

function velvetSetup() {
  const repo = createRepository({ dataDir: dataDir(), clock: clock() });
  const campaign = repo.createCampaign(OWNER, { name: "Velvet studio" });
  repo.installMechanicsStarterCatalog(OWNER);
  repo.configureMechanicsStarterCatalog(OWNER, campaign.id, { expectedRevision: 0, idempotencyKey: "catalog" });
  return { repo, campaign };
}

function addMembers(campaignId: string, members: Array<[string, string]>) {
  const db = new DatabaseDriver(dbPath());
  for (const [id, role] of members) {
    db.prepare("INSERT INTO principals (id,display_name,is_local) VALUES (?,?,0)").run(id, id);
    db.prepare("INSERT INTO campaign_memberships (campaign_id,principal_id,role,created_at) VALUES (?,?,?,?)").run(
      campaignId,
      id,
      role,
      "2031-01-01T00:00:00.000Z",
    );
  }
  db.close();
}

const srd = <K extends "race" | "background" | "class">(kind: K, slug: string) => ({
  ...SRD_5_1_STARTER_CATALOG.definitions.find(
    (value) => value.reference.kind === kind && value.reference.definitionId === `srd-5.1:${kind}:${slug}`,
  )!.reference,
  kind,
});

function createSrdDraft(
  repo: Repository,
  campaignId: string,
  key: string,
  options: { controller?: string; actor?: string; allocation?: unknown } = {},
) {
  const hero = persona(repo, `Hero ${key}`);
  return repo.createCharacterDraft(options.actor ?? OWNER, campaignId, {
    personaId: hero.id,
    controllerPrincipalId: options.controller ?? OWNER,
    durability: "durable",
    allocation: (options.allocation ?? { method: "standard-array", scores: array(SRD_IDS) }) as never,
    idempotencyKey: `create-${key}`,
  }).draft;
}

function count(sql: string, ...values: unknown[]): number {
  const db = new DatabaseDriver(dbPath(), { readonly: true });
  try {
    return (db.prepare(sql).get(...values) as { count: number }).count;
  } finally {
    db.close();
  }
}

describe("character draft allocation changes", () => {
  it("switches method, records each revision, replays exactly, and finalizes with the newest scores", () => {
    const { repo, campaign } = srdSetup();
    const draft = createSrdDraft(repo, campaign.id, "alloc");
    const pointBuy = {
      method: "point-buy" as const,
      scores: { strength: 8, dexterity: 15, constitution: 15, intelligence: 8, wisdom: 15, charisma: 8 },
    };
    const first = repo.updateCharacterDraft(OWNER, draft.id, {
      expectedRevision: 0,
      idempotencyKey: "to-point-buy",
      allocation: pointBuy,
    });
    expect(first.draft.revision).toBe(1);
    expect(first.draft.allocation).toEqual(pointBuy);
    expect(first.receipt.type).toBe("update");
    expect(
      repo.updateCharacterDraft(OWNER, draft.id, {
        expectedRevision: 0,
        idempotencyKey: "to-point-buy",
        allocation: pointBuy,
      }),
    ).toEqual(first);
    expect(() =>
      repo.updateCharacterDraft(OWNER, draft.id, {
        expectedRevision: 0,
        idempotencyKey: "to-point-buy",
        allocation: { method: "manual", scores: array(SRD_IDS) },
      }),
    ).toThrow("idempotency");
    expect(() =>
      repo.updateCharacterDraft(OWNER, draft.id, {
        expectedRevision: 0,
        idempotencyKey: "stale-allocation",
        allocation: { method: "manual", scores: array(SRD_IDS) },
      }),
    ).toThrow("stale");
    expect(() =>
      repo.updateCharacterDraft(OWNER, draft.id, {
        expectedRevision: 1,
        idempotencyKey: "wrong-abilities",
        allocation: { method: "manual", scores: array(VELVET_IDS) },
      }),
    ).toThrow("six abilities");
    expect(() =>
      repo.updateCharacterDraft(OWNER, draft.id, {
        expectedRevision: 1,
        idempotencyKey: "over-budget",
        allocation: {
          method: "point-buy",
          scores: { strength: 15, dexterity: 15, constitution: 15, intelligence: 8, wisdom: 15, charisma: 8 },
        },
      }),
    ).toThrow();
    expect(() =>
      repo.updateCharacterDraft(OWNER, draft.id, {
        expectedRevision: 1,
        idempotencyKey: "not-a-permutation",
        allocation: {
          method: "standard-array",
          scores: { strength: 15, dexterity: 15, constitution: 13, intelligence: 12, wisdom: 10, charisma: 8 },
        },
      }),
    ).toThrow();
    const manual = {
      method: "manual" as const,
      scores: { strength: 18, dexterity: 12, constitution: 16, intelligence: 3, wisdom: 20, charisma: 9 },
    };
    const both = repo.updateCharacterDraft(OWNER, draft.id, {
      expectedRevision: 1,
      idempotencyKey: "manual-and-picks",
      allocation: manual,
      selections: {
        race: srd("race", "dwarf"),
        background: srd("background", "acolyte"),
        class: srd("class", "fighter"),
        starterGrant: "kit",
      },
    });
    expect(both.draft.revision).toBe(2);
    expect(both.draft.allocation).toEqual(manual);
    expect(both.draft.completion.complete).toBe(true);
    expect(repo.getCharacterDraft(OWNER, draft.id)?.allocation).toEqual(manual);
    expect(count("SELECT count(*) count FROM character_draft_allocations_v1 WHERE draft_id=?", draft.id)).toBe(2);
    const finalized = repo.finalizeCharacterDraft(OWNER, draft.id, { expectedRevision: 2, idempotencyKey: "fin" });
    const db = new DatabaseDriver(dbPath(), { readonly: true });
    const attributes = db
      .prepare("SELECT attribute_id id,value FROM rpg_character_attributes WHERE sheet_id=? ORDER BY position")
      .all(finalized.receipt.sheetId);
    db.close();
    // Dwarf adds +2 Constitution.
    expect(attributes).toEqual([
      { id: "strength", value: 18 },
      { id: "dexterity", value: 12 },
      { id: "constitution", value: 18 },
      { id: "intelligence", value: 3 },
      { id: "wisdom", value: 20 },
      { id: "charisma", value: 9 },
    ]);
    expect(() =>
      repo.updateCharacterDraft(OWNER, draft.id, {
        expectedRevision: 3,
        idempotencyKey: "after-finalize",
        allocation: manual,
      }),
    ).toThrow("only active drafts can be updated");
    expect(() =>
      new DatabaseDriver(dbPath())
        .prepare("UPDATE character_draft_allocations_v1 SET created_at=created_at WHERE draft_id=?")
        .run(draft.id),
    ).toThrow("immutable");
    repo.close();
  });

  it("keeps reroll for rolled heroes and uses whichever of reroll and reallocation is newest", () => {
    const repo = createRepository({ dataDir: dataDir(), clock: clock(), rng: { integer: () => 4 } });
    const campaign = repo.createCampaign(OWNER, { name: "Rolls" });
    repo.installSrdStarterCatalog(OWNER);
    repo.configureSrdStarterCatalog(OWNER, campaign.id, { expectedRevision: 0, idempotencyKey: "catalog" });
    const draft = createSrdDraft(repo, campaign.id, "roll", { allocation: { method: "server-roll" } });
    expect(draft.allocation.method).toBe("server-roll");
    const rerolled = repo.rerollCharacterDraft(OWNER, draft.id, { expectedRevision: 0, idempotencyKey: "roll-1" });
    expect(rerolled.draft.allocation.method).toBe("server-roll");
    const chosen = repo.updateCharacterDraft(OWNER, draft.id, {
      expectedRevision: 1,
      idempotencyKey: "choose-array",
      allocation: { method: "standard-array", scores: array(SRD_IDS) },
    });
    expect(chosen.draft.allocation.method).toBe("standard-array");
    expect(() => repo.rerollCharacterDraft(OWNER, draft.id, { expectedRevision: 2, idempotencyKey: "roll-2" })).toThrow(
      "server-roll",
    );
    expect(repo.getCharacterDraft(OWNER, draft.id)?.allocation.method).toBe("standard-array");
    repo.close();
  });
});

describe("character draft preview", () => {
  it("applies candidates in memory, writes nothing, fills prepared spells and flags bad changes", () => {
    const { repo, campaign } = srdSetup();
    const draft = createSrdDraft(repo, campaign.id, "preview");
    const commandsBefore = count("SELECT count(*) count FROM character_draft_commands_v19");
    const preview = repo.previewCharacterDraft(OWNER, draft.id, {
      basedOnRevision: 0,
      candidates: [
        { key: "race-only", change: { selections: { race: srd("race", "hill-dwarf") } } },
        { key: "cleric", change: { selections: { race: srd("race", "human"), class: srd("class", "cleric") } } },
        {
          key: "forged",
          change: { selections: { race: { ...srd("race", "human"), definitionId: "srd-5.1:race:dragon" } } },
        },
        { key: "wrong-kind", change: { selections: { race: { ...srd("class", "fighter"), kind: "race" } } } },
        { key: "velvet-scores", change: { allocation: { method: "manual", scores: array(VELVET_IDS) } } },
        { key: "roll", change: { allocation: { method: "server-roll" } } },
        { key: "empty", change: {} },
      ],
    });
    expect(characterDraftPreviewHttpResponseSchema.parse(preview)).toEqual(preview);
    expect(preview.basedOnRevision).toBe(0);
    expect(preview.current).toMatchObject({ valid: true, issues: [], normalizedChange: null, derived: null });
    expect(preview.current.finalScores).toEqual(array(SRD_IDS));
    const byKey = new Map(preview.candidates.map((entry) => [entry.key, entry]));
    expect(byKey.get("race-only")).toMatchObject({ valid: true, derived: null });
    expect(byKey.get("race-only")?.finalScores).toMatchObject({ constitution: 15, wisdom: 11 });
    const cleric = byKey.get("cleric")!;
    expect(cleric.valid).toBe(true);
    expect(cleric.derived?.maxHp).toBeGreaterThan(0);
    expect(cleric.normalizedChange?.selections?.preparedSpells?.length).toBeGreaterThan(0);
    expect(cleric.finalScores).toMatchObject({ strength: 16, charisma: 9 });
    expect(byKey.get("forged")).toMatchObject({
      valid: false,
      normalizedChange: null,
      issues: [expect.objectContaining({ code: "option-unavailable", path: "selections.race" })],
    });
    expect(byKey.get("wrong-kind")?.issues[0]?.code).toBe("option-unavailable");
    expect(byKey.get("velvet-scores")?.issues[0]?.code).toBe("allocation-invalid");
    expect(byKey.get("roll")?.issues[0]?.code).toBe("invalid-change");
    expect(byKey.get("empty")?.issues[0]?.code).toBe("invalid-change");
    expect(repo.getCharacterDraft(OWNER, draft.id)?.revision).toBe(0);
    expect(count("SELECT count(*) count FROM character_draft_commands_v19")).toBe(commandsBefore);

    // Applying the normalized change as an ordinary update leaves the cleric complete.
    const applied = repo.updateCharacterDraft(OWNER, draft.id, {
      expectedRevision: 0,
      idempotencyKey: "apply-cleric",
      selections: {
        ...cleric.normalizedChange!.selections!,
        background: srd("background", "acolyte"),
        starterGrant: "kit",
      },
    });
    expect(applied.draft.completion.complete).toBe(true);
    expect(applied.draft.derivedPreview?.maxHp).toBe(cleric.derived?.maxHp);
    // Switching to a class without spells clears them.
    const fighter = repo.previewCharacterDraft(OWNER, draft.id, {
      basedOnRevision: 1,
      candidates: [{ key: "fighter", change: { selections: { class: srd("class", "fighter") } } }],
    });
    expect(fighter.candidates[0]?.normalizedChange?.selections?.preparedSpells).toEqual([]);
    expect(fighter.candidates[0]?.completion.complete).toBe(true);

    expect(() => repo.previewCharacterDraft(OWNER, draft.id, { basedOnRevision: 0, candidates: [] })).toThrow("stale");
    repo.finalizeCharacterDraft(OWNER, draft.id, { expectedRevision: 1, idempotencyKey: "fin" });
    const locked = repo.previewCharacterDraft(OWNER, draft.id, {
      basedOnRevision: 2,
      candidates: [{ key: "late", change: { selections: { starterGrant: "currency" } } }],
    });
    expect(locked.current.issues[0]?.code).toBe("draft-locked");
    expect(locked.candidates[0]).toMatchObject({
      valid: false,
      issues: [expect.objectContaining({ code: "draft-locked" })],
    });
    repo.close();
  });

  it("lets a player preview and list only their own drafts, while owner and GM see all", () => {
    const { repo, campaign } = srdSetup();
    addMembers(campaign.id, [
      ["player-a", "player"],
      ["player-b", "player"],
      ["table-gm", "gm"],
      ["watcher", "observer"],
    ]);
    const mine = createSrdDraft(repo, campaign.id, "a", { controller: "player-a", actor: "player-a" });
    const theirs = createSrdDraft(repo, campaign.id, "b", { controller: "player-b", actor: "player-b" });
    const owners = createSrdDraft(repo, campaign.id, "owner");
    const empty = { basedOnRevision: 0, candidates: [] };
    expect(repo.previewCharacterDraft("player-a", mine.id, empty).current.valid).toBe(true);
    expect(() => repo.previewCharacterDraft("player-a", theirs.id, empty)).toThrow("unavailable");
    expect(() => repo.getCharacterDraftPresets("player-a", theirs.id)).toThrow("unavailable");
    expect(() => repo.previewCharacterDraft("watcher", mine.id, empty)).toThrow("unavailable");
    expect(() => repo.previewCharacterDraft("stranger", mine.id, empty)).toThrow("unavailable");
    expect(repo.previewCharacterDraft("table-gm", theirs.id, empty).basedOnRevision).toBe(0);

    expect(repo.listCharacterDrafts("player-a", campaign.id).drafts.map((value) => value.id)).toEqual([mine.id]);
    expect(repo.listCharacterDrafts("watcher", campaign.id).drafts).toEqual([]);
    expect(() => repo.listCharacterDrafts("stranger", campaign.id)).toThrow("unavailable");
    // Newest first: touching the first draft moves it to the top.
    repo.updateCharacterDraft("player-a", mine.id, {
      expectedRevision: 0,
      idempotencyKey: "touch",
      selections: { race: srd("race", "elf"), class: srd("class", "rogue") },
    });
    const all = repo.listCharacterDrafts(OWNER, campaign.id).drafts;
    expect(all.map((value) => value.id)).toEqual([mine.id, owners.id, theirs.id]);
    expect(all[0]).toMatchObject({ raceName: "Elf", className: "Rogue", complete: false, revision: 1 });
    expect(all[1]).toMatchObject({ raceName: null, className: null });
    expect(JSON.stringify(all)).not.toMatch(/controller|player-a/);
    expect(repo.listCharacterDrafts("table-gm", campaign.id).drafts).toHaveLength(3);
    repo.abandonCharacterDraft(OWNER, owners.id, { expectedRevision: 0, idempotencyKey: "drop" });
    expect(repo.listCharacterDrafts(OWNER, campaign.id).drafts.map((value) => value.id)).toEqual([mine.id, theirs.id]);
    repo.close();
  });

  it("caps the list at twenty drafts", () => {
    const { repo, campaign } = srdSetup();
    for (let index = 0; index < 22; index += 1) createSrdDraft(repo, campaign.id, `many-${index}`);
    expect(repo.listCharacterDrafts(OWNER, campaign.id).drafts).toHaveLength(20);
    repo.close();
  });
});

describe("character draft presets", () => {
  it("offers one complete SRD build per class and every one finalizes", () => {
    const { repo, campaign } = srdSetup();
    const probe = createSrdDraft(repo, campaign.id, "probe");
    const { presets } = repo.getCharacterDraftPresets(OWNER, probe.id);
    expect(characterDraftPresetsHttpResponseSchema.parse({ presets })).toEqual({ presets });
    expect(presets).toHaveLength(12);
    expect(repo.getCharacterDraft(OWNER, probe.id)?.revision).toBe(0);
    const byClass = new Map(presets.map((preset) => [preset.change.selections?.class?.definitionId, preset]));
    expect(byClass.get("srd-5.1:class:wizard")?.change.allocation?.scores).toMatchObject({ intelligence: 15 });
    expect(byClass.get("srd-5.1:class:fighter")?.change.selections?.race?.definitionId).toBe("srd-5.1:race:half-orc");
    expect(byClass.get("srd-5.1:class:cleric")?.change.selections?.preparedSpells?.length).toBeGreaterThan(0);
    for (const [index, preset] of presets.entries()) {
      const draft = index === 0 ? probe : createSrdDraft(repo, campaign.id, `preset-${index}`);
      const updated = repo.updateCharacterDraft(OWNER, draft.id, {
        expectedRevision: 0,
        idempotencyKey: `apply-${index}`,
        ...preset.change,
      });
      expect(updated.draft.completion, preset.name).toEqual({ complete: true, issues: [] });
      expect(updated.draft.derivedPreview).toEqual(preset.derived);
      const finalized = repo.finalizeCharacterDraft(OWNER, draft.id, {
        expectedRevision: 1,
        idempotencyKey: `finalize-${index}`,
      });
      expect(finalized.receipt.derived).toEqual(preset.derived);
    }
    repo.close();
  });

  it("offers the original Velvet profile its own build with its own abilities", () => {
    const { repo, campaign } = velvetSetup();
    const hero = persona(repo, "Velvet hero");
    const draft = repo.createCharacterDraft(OWNER, campaign.id, {
      personaId: hero.id,
      controllerPrincipalId: OWNER,
      durability: "durable",
      allocation: { method: "standard-array", scores: array(VELVET_IDS) },
      idempotencyKey: "velvet",
    }).draft;
    const { presets } = repo.getCharacterDraftPresets(OWNER, draft.id);
    const classes = MECHANICS_STARTER_CATALOG.definitions.filter((value) => value.reference.kind === "class");
    expect(presets).toHaveLength(classes.length);
    expect(Object.keys(presets[0]!.change.allocation!.scores).sort()).toEqual([...VELVET_IDS].sort());
    expect(presets[0]!.change.allocation!.scores).toMatchObject({ resolve: 15 });
    repo.updateCharacterDraft(OWNER, draft.id, { expectedRevision: 0, idempotencyKey: "apply", ...presets[0]!.change });
    expect(
      repo.finalizeCharacterDraft(OWNER, draft.id, { expectedRevision: 1, idempotencyKey: "fin" }).receipt.derived,
    ).toEqual(presets[0]!.derived);
    repo.close();
  });
});

describe("schema v4 migration", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("upgrades a v3 store with drafts in it and lets those drafts change their scores", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "velvet-reallocation-"));
    dirs.push(dir);
    const time = clock();
    const before = createRepository({ dataDir: dir, clock: time, rng: { integer: () => 5 } });
    const campaign = before.createCampaign(OWNER, { name: "Old store" });
    before.installSrdStarterCatalog(OWNER);
    before.configureSrdStarterCatalog(OWNER, campaign.id, { expectedRevision: 0, idempotencyKey: "catalog" });
    const hero = persona(before, "Old hero");
    const draft = before.createCharacterDraft(OWNER, campaign.id, {
      personaId: hero.id,
      controllerPrincipalId: OWNER,
      durability: "durable",
      allocation: { method: "server-roll" },
      idempotencyKey: "old-create",
    }).draft;
    before.rerollCharacterDraft(OWNER, draft.id, { expectedRevision: 0, idempotencyKey: "old-roll" });
    before.close();
    const old = openRepositoryDatabase(dir);
    const current = old.prepare("SELECT name,sql FROM sqlite_master ORDER BY name").all();
    downgradeToSchemaV3(old);
    expect(
      old.prepare("SELECT 1 FROM sqlite_master WHERE name='character_draft_allocations_v1'").get(),
    ).toBeUndefined();
    old.close();

    const upgraded = openRepositoryDatabase(dir);
    try {
      expect(upgraded.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
      expect(SCHEMA_VERSION).toBe(4);
      expect(upgraded.prepare("SELECT name,sql FROM sqlite_master ORDER BY name").all()).toEqual(current);
      expect(upgraded.prepare("SELECT count(*) count FROM character_draft_allocations_v1").get()).toEqual({ count: 0 });
    } finally {
      upgraded.close();
    }
    const after = createRepository({ dataDir: dir, clock: time });
    expect(after.getCharacterDraft(OWNER, draft.id)?.allocation.method).toBe("server-roll");
    const changed = after.updateCharacterDraft(OWNER, draft.id, {
      expectedRevision: 1,
      idempotencyKey: "new-array",
      allocation: { method: "standard-array", scores: array(SRD_IDS) },
    });
    expect(changed.draft.allocation.method).toBe("standard-array");
    after.close();
  });
});
