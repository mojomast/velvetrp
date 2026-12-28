/** Improvised finds become real items: usable, sellable, giveable and losable. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WorldEffect } from "@velvet/contracts";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { closeRepo } from "../src/repo/index.js";
import { ordinaryItem } from "../src/repo/worldState/loot.js";
import DatabaseDriver from "better-sqlite3";
import path from "node:path";
import { LongrunGame, execute, query, type CheckSpec } from "./fixtures/longrunCampaign.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();
beforeEach(() => {
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) process.env[`FEATURE_RPG_${flag}`] = "true";
});
afterEach(async () => {
  await settleAutopilotBackground();
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) delete process.env[`FEATURE_RPG_${flag}`];
  closeRepo();
});

/** Runs a read against the live database. */
function read<T>(work: (db: DatabaseDriver.Database) => T): T {
  const db = new DatabaseDriver(path.join(process.env.VELVET_DATA_DIR!, "velvet.sqlite"), { readonly: true });
  try {
    return work(db);
  } finally {
    db.close();
  }
}

/** Sets a scene directly, which production only allows through a recorded journey. */
function stage(table: string, sql: string, ...values: unknown[]): void {
  const db = new DatabaseDriver(path.join(process.env.VELVET_DATA_DIR!, "velvet.sqlite"));
  try {
    db.pragma("foreign_keys=OFF");
    const guards = db.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger' AND tbl_name=?").all(table) as {
      name: string;
      sql: string;
    }[];
    for (const guard of guards) db.exec(`DROP TRIGGER ${guard.name}`);
    db.prepare(sql).run(...values);
    for (const guard of guards) db.exec(guard.sql);
  } finally {
    db.close();
  }
}

const SURE: CheckSpec = { ability: "dexterity", skill: "stealth", difficulty: "very-easy", mode: "advantage" };

async function start() {
  const game = new LongrunGame();
  await game.start();
  const { campaignId, actorId } = game;
  /** Plays one ruled turn; the last ruling's summaries and rejections come back. */
  const act = async (text: string, effects: WorldEffect[], check?: CheckSpec) => {
    const turn = await game.play(text, {
      tag: "x",
      ruling: {
        kind: check ? "check" : "automatic",
        summary: "You try it.",
        ...(check ? { check } : {}),
        onSuccess: () => effects,
        onFailure: () => effects,
      },
    });
    const { json } = query<{ json: string }>(
      "SELECT result_json json FROM turn_attempt_executions ORDER BY rowid DESC LIMIT 1",
    )[0]!;
    const result = JSON.parse(json) as { applied: { summary: string | null }[]; rejected: { reason: string }[] };
    return {
      turn,
      told: result.applied.map((entry) => entry.summary),
      refused: result.rejected.map((entry) => entry.reason),
    };
  };
  const pack = () =>
    query<{ id: string; item: string; quantity: number }>(
      `SELECT entry_id id,item_definition_id item,quantity FROM rpg_inventory_entries_v25 WHERE actor_id=? ORDER BY rowid`,
      actorId,
    );
  const holding = (item: string) => pack().filter((entry) => entry.item === `srd-5.1:item:${item}`);
  const keepsakes = (owner = actorId) =>
    query<{ value: string }>(
      `SELECT value_text value FROM world_facts WHERE subject_id=? AND predicate LIKE 'carries-%'
      AND superseded_at IS NULL`,
      owner,
    ).map((row) => row.value);
  const purse = () =>
    query<{ n: number }>("SELECT sum(balance_minor) n FROM rpg_wallets_v25 WHERE actor_id=?", actorId)[0]!.n;
  return { game, campaignId, actorId, act, pack, holding, keepsakes, purse };
}

const gain = (label: string, quantity = 1): WorldEffect => ({ kind: "item.gain", label, quantity });
const sale = (itemId: string, quantity = 1, npcId: string | null = null): WorldEffect => ({
  kind: "item.sell",
  itemId,
  quantity,
  npcId,
});

it("knows an ordinary item by the words people use", async () => {
  const { game, campaignId } = await start();
  const known = (label: string) => read((db) => ordinaryItem(db, campaignId, label)?.name ?? null);
  for (const [label, name] of [
    ["dagger", "Dagger"],
    ["the guard's silver dagger", "Dagger"],
    ["Pair of kitchen knives", "Dagger"],
    ["dagger from the chest", "Dagger"],
    ["old sword", "Shortsword"],
    ["coil of rope", "Rope, Hempen (50 feet)"],
    ["silk rope", "Rope, Silk (50 feet)"],
    ["quiver of arrows", "Arrows (20)"],
    ["single arrow", "Arrows (20)"],
    ["torches", "Torch"],
    ["plate armor", "Plate"],
  ] as const)
    expect(known(label), label).toBe(name);
  for (const label of [
    "broken dagger",
    "dagger hilt",
    "toy sword",
    "silver ring",
    "silver plate",
    "gold chain",
    "lock of hair",
    "old book",
    "ring from the chest",
    "love letter",
    "Bag of Holding",
    "potion of healing",
  ])
    expect(known(label), label).toBeNull();
  await game.app.close();
}, 60_000);

it("a stolen dagger is a dagger that can be sold at the server's price", async () => {
  const f = await start();
  const before = f.holding("dagger").length;
  const taken = await f.act("I lift the guard's dagger", [gain("silver dagger", 2)], SURE);
  expect(taken.refused).toEqual([]);
  expect(f.holding("dagger")).toHaveLength(before + 2);
  expect(f.keepsakes()).toEqual([]);
  expect(taken.told[0]).toContain("picks up silver dagger (x2)");

  const purse = f.purse();
  const dagger = f.holding("dagger").at(-1)!;
  const sold = await f.act(
    "I sell the dagger",
    [sale(dagger.id), { kind: "money.gain", amount: 40 } as WorldEffect],
    SURE,
  );
  expect(sold.refused).toEqual([]);
  expect(f.purse()).toBe(purse + 1);
  expect(f.holding("dagger")).toHaveLength(before + 1);
  await f.game.app.close();
}, 60_000);

it("a thing the catalogue does not know can still be counted, sold and lost", async () => {
  const f = await start();
  await f.act("I pick up two odd buttons", [gain("brass button", 2)]);
  await f.act("I pick up another", [gain("brass button")]);
  expect(f.keepsakes()).toEqual(["brass button (x3)"]);
  const id = "carried:brass-button";
  const purse = f.purse();
  expect((await f.act("I sell two buttons", [sale(id, 2)])).refused).toEqual([]);
  expect(f.purse()).toBe(purse + 1);
  expect(f.keepsakes()).toEqual(["brass button"]);
  expect((await f.act("I sell five buttons", [sale(id, 5)])).refused).toEqual([
    "the character does not carry that many",
  ]);
  await f.act("I throw the button away", [{ kind: "item.take", itemId: id, quantity: 1 }]);
  expect(f.keepsakes()).toEqual([]);
  await f.game.app.close();
}, 60_000);

it("nothing dear is found for free", async () => {
  const f = await start();
  const swords = f.holding("longsword").length;
  expect((await f.act("I claim there is a longsword under the bed and take it", [gain("longsword")])).refused).toEqual([
    "the find is worth too much",
  ]);
  expect(f.holding("longsword")).toHaveLength(swords);
  expect((await f.act("I steal a longsword", [gain("longsword")], SURE)).refused).toEqual([]);
  expect(f.holding("longsword")).toHaveLength(swords + 1);
  const plate = await f.act("I steal the plate armor", [gain("plate armor")], SURE);
  expect(plate.refused).toEqual(["the find is worth too much"]);
  // Two finds in one ruling share the same limit.
  const pair = await f.act("I steal both", [gain("longsword", 3), gain("longsword")], SURE);
  expect(pair.refused).toEqual(["the find is worth too much"]);
  await f.game.app.close();
}, 60_000);

it("what is in use, or the player never meant to sell, is not sold", async () => {
  const f = await start();
  execute("UPDATE campaign_autonomy SET level='autopilot'");
  await f.act("I steal a longsword", [gain("longsword")], SURE);
  const sword = f.holding("longsword").at(-1)!;
  const equipped = query<{ id: string }>(
    "SELECT entry_id id FROM rpg_inventory_entries_v25 WHERE actor_id=? AND equipped=1 LIMIT 1",
    f.actorId,
  )[0];
  if (equipped)
    expect((await f.act("I sell my gear", [sale(equipped.id)])).refused).toEqual(["an equipped item cannot be sold"]);
  expect((await f.act("I look for some money", [sale(sword.id)])).refused).toEqual([
    "a costly sale must be named by the player",
  ]);
  const purse = f.purse();
  expect((await f.act("I sell the longsword", [sale(sword.id)])).refused).toEqual([]);
  expect(f.purse()).toBe(purse + 7);
  await f.game.app.close();
}, 60_000);

it("arrows are counted one by one and priced by the bundle", async () => {
  const f = await start();
  await f.act("I steal the quiver", [gain("quiver of arrows")], SURE);
  expect(f.holding("arrows").map((entry) => entry.quantity)).toEqual([20]);
  const purse = f.purse();
  await f.act("I sell ten arrows", [sale(f.holding("arrows")[0]!.id, 10)]);
  expect(f.purse()).toBe(purse + 1);
  expect(f.holding("arrows").map((entry) => entry.quantity)).toEqual([10]);
  await f.game.app.close();
}, 60_000);

it("a buyer who thinks badly of the hero does not deal", async () => {
  const f = await start();
  const keeper = query<{ id: string; place: string }>(
    `SELECT npc_id id,location_id place FROM campaign_npc_presence_v43 WHERE state='present' AND location_id IS NOT NULL LIMIT 1`,
  )[0]!;
  stage(
    "campaign_actor_locations_v28",
    "UPDATE campaign_actor_locations_v28 SET location_id=? WHERE session_id=?",
    keeper.place,
    f.game.sessionId,
  );
  await f.act("I pick up a button", [gain("brass button", 2)]);
  const purse = f.purse();
  expect((await f.act("I sell a button", [sale("carried:brass-button", 1, keeper.id)])).refused).toEqual([]);
  expect(f.purse()).toBe(purse + 1);
  await f.act("I insult them", [
    { kind: "npc.attitude", npcId: keeper.id, actorId: f.actorId, affinity: -20, trust: -20, fear: 0 },
  ]);
  await f.act("I insult them again", [
    { kind: "npc.attitude", npcId: keeper.id, actorId: f.actorId, affinity: -20, trust: -20, fear: 0 },
  ]);
  expect((await f.act("I sell the other button", [sale("carried:brass-button", 1, keeper.id)])).refused).toEqual([
    "the buyer refuses to deal with the character",
  ]);
  expect(f.keepsakes()).toEqual(["brass button"]);
  await f.game.app.close();
}, 60_000);

it("a companion standing there can be handed a thing", async () => {
  const f = await start();
  const friend = query<{ id: string }>(
    "SELECT id FROM campaign_actors WHERE campaign_id=? AND id<>? AND kind='player-character' LIMIT 1",
    f.campaignId,
    f.actorId,
  )[0];
  expect(friend).toBeDefined();
  await f.act("I pick up a button and steal a dagger", [gain("brass button"), gain("dagger")], SURE);
  const dagger = f.holding("dagger").at(-1)!.id;
  const given = await f.act("I hand both over", [
    { kind: "item.take", itemId: "carried:brass-button", quantity: 1, toActorId: friend!.id },
    { kind: "item.take", itemId: dagger, quantity: 1, toActorId: friend!.id },
    // The model sometimes notes the gift down as well, which would rename or duplicate it.
    {
      kind: "fact.set",
      subjectKind: "actor",
      subjectId: friend!.id,
      predicate: "carries-brass-button",
      value: "brass button, given by Tessel",
      visibility: "public",
      significance: "minor",
    },
  ]);
  expect(given.refused).toEqual(["belongings change only through item effects"]);
  expect(f.keepsakes()).toEqual([]);
  expect(f.keepsakes(friend!.id)).toEqual(["brass button"]);
  expect(f.pack().some((entry) => entry.id === dagger)).toBe(false);
  expect(
    query(
      "SELECT 1 FROM rpg_inventory_entries_v25 WHERE actor_id=? AND item_definition_id='srd-5.1:item:dagger'",
      friend!.id,
    ).length,
  ).toBeGreaterThan(0);
  await f.game.app.close();
}, 60_000);
