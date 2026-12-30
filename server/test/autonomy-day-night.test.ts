/** Day and night: the hour is worked out from the minutes played, and the server acts on it. */
import { randomUUID } from "node:crypto";
import DatabaseDriver from "better-sqlite3";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WorldEffect } from "@velvet/contracts";
import { requiresConfirmationFor } from "../src/agent/confirmationPolicy.js";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { keepsNightHours, nightCheck, phaseLine, timeOfDay, waitMinutes } from "../src/repo/worldState/dayNight.js";
import { LongrunGame, OWNER, execute, query, type RulingSpec } from "./fixtures/longrunCampaign.js";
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

/** Minutes from the start (day 1, 08:00) to the given hour of day 1. */
const at = (hour: number, minute = 0) => (hour - 8) * 60 + minute;

describe("the clock", () => {
  it("starts at eight in the morning and turns through four parts of the day", () => {
    expect(timeOfDay(0)).toEqual({ day: 1, clock: "08:00", words: "early morning", phase: "day" });
    expect(timeOfDay(at(17, 59)).phase).toBe("day");
    expect(timeOfDay(at(18))).toMatchObject({ words: "early evening", phase: "evening" });
    expect(timeOfDay(at(20, 59))).toMatchObject({ clock: "20:45", words: "late evening", phase: "evening" });
    expect(timeOfDay(at(21))).toMatchObject({ words: "night", phase: "night" });
    expect(timeOfDay(at(24))).toMatchObject({ day: 2, clock: "00:00", phase: "night" });
    expect(timeOfDay(at(29))).toMatchObject({ day: 2, words: "dawn", phase: "dawn" });
    expect(timeOfDay(at(31)).phase).toBe("day");
    expect(phaseLine(at(20), at(22))).toBe("Night falls");
    expect(phaseLine(at(9), at(16))).toBeNull();
  });

  it("works out how long a declared wait lasts, and only for the player's own waiting", () => {
    expect(waitMinutes("I wait until evening", 0)).toBe(600);
    expect(waitMinutes("I wait until morning.", 0)).toBe(23 * 60);
    expect(waitMinutes("I sleep till dawn", at(22))).toBe(7 * 60);
    expect(waitMinutes("I'll wait for nightfall", 0)).toBe(13 * 60);
    expect(waitMinutes("I go to the inn and sleep through the night", at(22))).toBe(9 * 60);
    expect(waitMinutes("Then I sit by the fire until midnight", at(22))).toBe(120);
    expect(waitMinutes("I wait until night", at(21))).toBe(24 * 60);
    for (const other of [
      "I tell the guard to wait until dawn",
      "Should I wait until morning?",
      "I won't wait until morning",
      'I say "we wait until dark"',
      "I wait for Mara",
      "I look for the night watch",
    ])
      expect(waitMinutes(other, 0), other).toBeNull();
  });

  it("helps hiding and hampers looking in the dark, never doubled and never indoors", () => {
    const check = (skill: string, mode: "normal" | "advantage" | "disadvantage" = "normal") => ({
      ability: "dexterity" as const,
      skill,
      difficulty: "medium" as const,
      mode,
    });
    const lane = ["Cooper's Lane"];
    expect(nightCheck(check("stealth"), "I creep past", lane)?.mode).toBe("advantage");
    expect(nightCheck(check("Stealth", "advantage"), "I creep past", lane)?.mode).toBe("advantage");
    expect(nightCheck(check("stealth", "disadvantage"), "I creep past", lane)?.mode).toBe("normal");
    expect(nightCheck(check("perception"), "I scan the roofs", lane)?.mode).toBe("disadvantage");
    expect(nightCheck(check("perception"), "I listen at the shutters", lane)).toBeNull();
    expect(nightCheck(check("athletics"), "I climb", lane)).toBeNull();
    expect(nightCheck(check("stealth"), "I creep past", ["The Gilded Eel", "A crowded tavern"])).toBeNull();
    expect(nightCheck(check("stealth"), "I creep past", ["Inn yard"])?.mode).toBe("advantage");
    expect(nightCheck(check("stealth"), "I creep past", ["Warehouse"])?.mode).toBe("advantage");
  });

  it("knows who is up all night", () => {
    for (const words of ["Tavernkeeper", "Town guard", "A travelling healer", "The Lantern Inn"])
      expect(keepsNightHours(words), words).toBe(true);
    for (const words of ["Cooper", "Mara's Goods", "Keeper of secrets who guards them well"])
      expect(keepsNightHours(words), words).toBe(false);
    expect(requiresConfirmationFor("purchase", { autonomyLevel: "autopilot" })).toBe(false);
    expect(requiresConfirmationFor("purchase", { autonomyLevel: "full", afterHours: true })).toBe(true);
  });
});

async function start() {
  const game = new LongrunGame();
  await game.start();
  const { campaignId, sessionId, actorId } = game;
  const act = (text: string, ruling: Partial<RulingSpec> = {}) =>
    game.play(text, { tag: "x", ruling: { kind: "automatic", summary: "Done.", ...ruling } });
  const elapsed = () =>
    query<{ n: number }>("SELECT elapsed_minutes n FROM world_expeditions_v60 WHERE session_id=?", sessionId)[0]?.n ??
    0;
  const apply = (effects: WorldEffect[]) =>
    createRepository().applyWorldEffects(OWNER, {
      campaignId,
      sessionId,
      actorId,
      origin: "gm",
      sourceId: "test",
      idempotencyKey: randomUUID(),
      effects,
    });
  /** Moves the room's clock to an hour of day 1. */
  const goTo = (hour: number, minute = 0) => apply([{ kind: "time.advance", minutes: at(hour, minute) - elapsed() }]);
  const turnId = () => query<{ id: string }>("SELECT id FROM adventure_turns ORDER BY rowid DESC LIMIT 1")[0]!.id;
  const context = () => createRepository().getAttemptContext(OWNER, turnId())!;
  const receipt = () => {
    const { commandId } = query<{ commandId: string }>(
      "SELECT command_id commandId FROM turn_attempt_executions WHERE state='committed' ORDER BY rowid DESC LIMIT 1",
    )[0]!;
    return createRepository().getAttemptPublicReceipt(OWNER, campaignId, commandId)!;
  };
  const world = async () =>
    (await game.http("GET", `/api/rpg/v1/campaigns/${campaignId}/rooms/${sessionId}/world-state`)).json();
  const changes = async () => {
    const url = `/api/rpg/v1/adventure-turns/transcript?campaignId=${campaignId}&sessionId=${sessionId}`;
    return ((await game.http("GET", url)).json().turns.at(-1).changes ?? []) as string[];
  };
  return { game, act, elapsed, apply, goTo, context, receipt, world, changes };
}

/** Somebody prepared, placed beside the hero. */
function bringNpc(f: Awaited<ReturnType<typeof start>>, archetype: string) {
  const npc = query<{ id: string; persona: string }>(
    `SELECT npc_id id,persona_id persona FROM campaign_npcs_v28 WHERE campaign_id=?
    AND npc_id NOT IN (SELECT npc_id FROM campaign_npc_shop_bindings_v57) ORDER BY rowid LIMIT 1`,
    f.game.campaignId,
  )[0]!;
  execute("UPDATE characters SET archetype=? WHERE id=?", archetype, npc.persona);
  const here = query<{ id: string }>(
    "SELECT location_id id FROM campaign_actor_locations_v28 WHERE actor_id=?",
    f.game.actorId,
  )[0]!.id;
  f.apply([{ kind: "npc.move", npcId: npc.id, locationId: here }]);
  return npc.id;
}

describe("day and night in play", () => {
  it("passes exactly the time a wait asks for, says when the light changes, and shows the hour", async () => {
    const f = await start();
    await f.act("I wait until evening", { onSuccess: () => [{ kind: "time.advance", minutes: 5 }] });
    expect(f.elapsed()).toBe(at(18));
    expect(f.receipt().effects).toEqual(["600 minutes pass", "Evening falls"]);
    expect(await f.changes()).toContain("Evening falls");
    expect((await f.world()).time).toEqual({ day: 1, clock: "18:00", words: "early evening", phase: "evening" });

    // The ruling forgot to pass any time at all.
    await f.act("I sleep till dawn");
    expect(f.elapsed()).toBe(at(29));
    expect((await f.world()).time).toMatchObject({ day: 2, phase: "dawn" });
    const planner = f.game.lastPrompt("adventure-planning-v1")!.text;
    expect(planner).toContain("keep to this time of day");
    expect(planner).toContain("early evening");
    await f.game.app.close();
  }, 120_000);

  it("leaves a fight and a failed attempt to their own time", async () => {
    const f = await start();
    const npcId = bringNpc(f, "Cooper");
    await f.act("I wait until morning", {
      kind: "check",
      check: { ability: "wisdom", skill: null, difficulty: "nearly-impossible", mode: "disadvantage" },
      onFailure: () => [{ kind: "time.advance", minutes: 20 }],
    });
    expect(f.receipt().check!.outcome).toBe("failure");
    expect(f.elapsed()).toBe(20);
    const before = f.elapsed();
    f.apply([{ kind: "encounter.start", npcId }]);
    await f.act("I wait until morning", { onSuccess: () => [{ kind: "time.advance", minutes: 1 }] });
    // The companion may win before the hero's own turn comes; then there is no fight left to wait in.
    const on = query("SELECT 1 FROM encounter WHERE encounter_kind='improvised' AND status='active'").length > 0;
    if (on) expect(f.elapsed() - before).toBeLessThanOrEqual(5);
    await f.game.app.close();
  }, 120_000);

  it("finds people asleep at night, but not guards, and only then", async () => {
    const f = await start();
    const npcId = bringNpc(f, "Cooper");
    const asleep = () => f.context().presentNpcs.find((npc) => npc.id === npcId)?.asleep;
    await f.act("I whistle");
    expect(asleep()).toBeUndefined();
    f.goTo(23);
    expect(asleep()).toBe(true);
    await f.act("I whistle again");
    const planner = f.game.lastPrompt("adventure-planning-v1")!.text;
    expect(planner).toContain("asleep");
    expect(planner).toContain("Ordinary shops are shut");
    execute("UPDATE characters SET archetype='Night guard'");
    expect(asleep()).toBeUndefined();
    await f.game.app.close();
  }, 120_000);

  it("tells the player when the dark bears on a roll", async () => {
    const f = await start();
    const sneak: Partial<RulingSpec> = {
      kind: "check",
      check: { ability: "dexterity", skill: "stealth", difficulty: "very-easy", mode: "normal" },
    };
    execute("UPDATE campaign_locations_v28 SET public_name='Back alley'");
    await f.act("I creep along the wall", sneak);
    expect(f.receipt().effects).not.toContain("The darkness helps you hide");
    f.goTo(23);
    await f.act("I creep along the wall again", sneak);
    expect(f.receipt().effects).toContain("The darkness helps you hide");
    await f.game.app.close();
  }, 120_000);

  it("says night has fallen on the turn whose journey passed the time", async () => {
    const f = await start();
    f.goTo(20, 30);
    await f.act("I whistle");
    const [place] = f.context().reachableLocations;
    await f.game.play(`I go to ${place!.name}`, { tag: "go" });
    expect(f.elapsed()).toBeGreaterThanOrEqual(at(21));
    expect(await f.changes()).toContain("Night falls");
    await f.game.app.close();
  }, 120_000);

  it("turns the sky back with a rewind", async () => {
    const f = await start();
    const { game } = f;
    await f.act("I whistle");
    const timeline = query<{ id: string; revision: number }>(
      `SELECT timeline.id,timeline.revision FROM campaigns campaign JOIN campaign_timelines timeline
        ON timeline.id=campaign.active_timeline_id`,
    )[0]!;
    const made = await game.http("POST", `/api/rpg/v1/campaigns/${game.campaignId}/checkpoints`, {
      timelineId: timeline.id,
      timelineRevision: timeline.revision,
      label: "before",
      expectedRevision: game.revision(),
      idempotencyKey: randomUUID(),
    });
    expect(made.statusCode, made.body).toBe(201);
    await f.act("I wait until nightfall");
    expect((await f.world()).time.phase).toBe("night");
    const back = await game.http("POST", `/api/rpg/v1/campaigns/${game.campaignId}/checkpoint-restores`, {
      checkpointId: made.json().checkpoint.id,
      expectedRevision: game.revision(),
      idempotencyKey: randomUUID(),
    });
    expect(back.statusCode, back.body).toBeLessThan(300);
    expect((await f.world()).time).toMatchObject({ day: 1, phase: "day" });
    await game.app.close();
  }, 120_000);

  it("leaves an assisted campaign without a time of day", async () => {
    const f = await start();
    const npcId = bringNpc(f, "Cooper");
    await f.act("I whistle");
    execute("UPDATE campaign_autonomy SET level='assisted'");
    const { applied } = f.goTo(23);
    expect(applied.map((entry) => entry.summary)).toEqual(["900 minutes pass"]);
    expect((await f.world()).time).toBeUndefined();
    expect(f.context().presentNpcs.find((npc) => npc.id === npcId)?.asleep).toBeUndefined();
    await f.game.app.close();
  }, 60_000);
});

/** One shop, kept by somebody standing beside the hero, that sells one ordinary item for 10. */
function openShop(f: Awaited<ReturnType<typeof start>>, shopName: string) {
  const npcId = bringNpc(f, "Trader");
  const { campaignId, actorId } = f.game;
  const item = query<{ packId: string; packVersion: string; id: string }>(
    `SELECT pin.pack_id packId,pin.pack_version packVersion,seen.definition_id id FROM campaign_catalog_current_pins pin
    JOIN rpg_catalog_definition_visibility seen ON seen.pack_id=pin.pack_id AND seen.pack_version=pin.pack_version
      AND seen.kind='item' AND seen.publicly_reachable=1 WHERE pin.campaign_id=? ORDER BY seen.definition_id LIMIT 1`,
    campaignId,
  )[0]!;
  const coin = query<{ code: string }>(
    "SELECT currency_code code FROM rpg_wallets_v25 WHERE campaign_id=? AND actor_id=?",
    campaignId,
    actorId,
  )[0]!.code;
  const db = new DatabaseDriver(path.join(process.env.VELVET_DATA_DIR!, "velvet.sqlite"));
  db.prepare("UPDATE rpg_wallets_v25 SET balance_minor=1000 WHERE campaign_id=?").run(campaignId);
  db.prepare("INSERT OR IGNORE INTO rpg_campaign_catalog_definitions_v25 VALUES(?,?,?,'item',?)").run(
    campaignId,
    item.packId,
    item.packVersion,
    item.id,
  );
  db.prepare("INSERT INTO rpg_shop_definitions_v25 VALUES('shop:test',?,?,?)").run(
    campaignId,
    shopName,
    new Date().toISOString(),
  );
  db.prepare("INSERT INTO rpg_shop_stock_v25 VALUES('stock:test',?,'shop:test',?,?,'item',?,3,10,?)").run(
    campaignId,
    item.packId,
    item.packVersion,
    item.id,
    coin,
  );
  db.close();
  createRepository().associateNpcShop(OWNER, campaignId, npcId, "shop:test");
}

describe("shops at night", () => {
  it("asks half as much again at a shut shop and waits for the player's yes", async () => {
    const f = await start();
    openShop(f, "Mara's Goods");
    f.goTo(23);
    const turn = await f.game.play("I knock and buy from the shop", {
      tag: "buy",
      candidate: { toolName: "exact_vendor_commerce.select", keyword: "buy" },
    });
    expect(turn.confirmations).toBe(1);
    const review = JSON.stringify(query("SELECT * FROM confirmation_policy_attestations_v40"));
    expect(review).toContain("half as much again");
    expect(review).toContain("for 15 ");
    await f.game.app.close();
  }, 120_000);

  it.each([
    ["The Lantern Inn", 23],
    ["Mara's Goods", 12],
  ])(
    "charges %s the ordinary price at %i without asking",
    async (name, hour) => {
      const f = await start();
      openShop(f, name);
      f.goTo(hour);
      const turn = await f.game.play("I buy from the shop", {
        tag: "buy",
        candidate: { toolName: "exact_vendor_commerce.select", keyword: "buy" },
      });
      expect(turn.confirmations).toBe(0);
      expect(query("SELECT DISTINCT unit_price_minor price FROM rpg_shop_quotes_v25")).toEqual([{ price: 10 }]);
      await f.game.app.close();
    },
    120_000,
  );
});
