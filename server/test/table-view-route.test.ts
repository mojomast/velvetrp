/** The one read behind the play screen: whole, fast to ask again, and without anything players were not told. */
import { randomUUID } from "node:crypto";
import path from "node:path";
import DatabaseDriver from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tableViewSchema, type TableView, type WorldEffect } from "@velvet/contracts";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { createSessionCookie } from "../src/http/requestPrincipal.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { LongrunGame, OWNER, query, tableCounts } from "./fixtures/longrunCampaign.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();
beforeEach(() => {
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) process.env[`FEATURE_RPG_${flag}`] = "true";
  process.env.VELVET_SESSION_SECRET = "table-view-secret";
});
afterEach(async () => {
  await settleAutopilotBackground();
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) delete process.env[`FEATURE_RPG_${flag}`];
  delete process.env.VELVET_SESSION_SECRET;
  closeRepo();
});

/** Rewrites rows that production never changes this way. */
function stage(sql: string, ...values: unknown[]): void {
  const db = new DatabaseDriver(path.join(process.env.VELVET_DATA_DIR!, "velvet.sqlite"));
  try {
    db.pragma("foreign_keys=OFF");
    const table = /(?:UPDATE|INTO)\s+(\w+)/i.exec(sql)![1];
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

async function start() {
  const game = new LongrunGame();
  await game.start();
  const repo = createRepository();
  const { campaignId, sessionId, actorId } = game;
  const id = (sql: string, ...values: unknown[]) => query<{ id: string }>(sql, ...values)[0]!.id;
  const other = id(
    `SELECT actor.id id FROM session_characters seat
    JOIN campaign_characters hero ON hero.character_id=seat.character_id AND hero.campaign_id=?
    JOIN campaign_actors actor ON actor.campaign_character_id=hero.id WHERE actor.id<>? ORDER BY seat.position LIMIT 1`,
    campaignId,
    actorId,
  );
  const here = id("SELECT location_id id FROM campaign_actor_locations_v28 WHERE actor_id=?", actorId);
  const npc = (name: string) => id("SELECT npc_id id FROM campaign_npcs_v28 WHERE public_name=?", name);
  const apply = (effects: WorldEffect[], extra: Record<string, unknown> = {}) => {
    const result = repo.applyWorldEffects(OWNER, {
      campaignId,
      sessionId,
      actorId,
      origin: "gm",
      sourceId: "test",
      idempotencyKey: randomUUID(),
      effects,
      ...extra,
    });
    expect(result.rejected).toEqual([]);
    return result;
  };
  const bring = (...names: string[]) =>
    apply(names.map((name) => ({ kind: "npc.move", npcId: npc(name), locationId: here })));
  const url = (hero = actorId, campaign = campaignId) =>
    `/api/rpg/v1/campaigns/${campaign}/rooms/${sessionId}/actors/${hero}/table-view`;
  const get = (hero = actorId, principal?: string) =>
    game.app.inject({
      method: "GET",
      url: url(hero),
      ...(principal ? { headers: { cookie: createSessionCookie(principal).split(";")[0]! } } : {}),
    });
  const view = async (hero = actorId, principal?: string): Promise<TableView> => {
    const response = await get(hero, principal);
    expect(response.statusCode, response.body).toBe(200);
    return tableViewSchema.parse(response.json());
  };
  const join = (principal: string, name: string, hero: string | null) => {
    stage("INSERT INTO principals(id,display_name,is_local) VALUES(?,?,0)", principal, name);
    stage(
      "INSERT INTO campaign_memberships(campaign_id,principal_id,role,created_at) VALUES(?,?,'player',?)",
      campaignId,
      principal,
      new Date().toISOString(),
    );
    if (hero)
      stage("UPDATE campaign_actor_private_state SET controller_principal_id=? WHERE actor_id=?", principal, hero);
  };
  return { game, repo, campaignId, sessionId, actorId, other, here, npc, apply, bring, url, get, view, join };
}

describe("table view", () => {
  it("tells the owner the place, the people, the party and what to try, writing nothing and quickly", async () => {
    const g = await start();
    g.bring("Rennick Voss");
    const before = tableCounts();
    const seen = await g.view();
    expect(tableCounts()).toEqual(before);
    expect(seen.scene).toMatchObject({ place: "Slake-Head" });
    expect(seen.time).toMatchObject({ day: 1 });
    expect(seen.here).toEqual([
      { name: "Rennick Voss", about: expect.any(String), attitude: "neutral", afraid: false, state: [] },
    ]);
    expect(seen.party.map(({ you, playedBy, place }) => [you, playedBy, place])).toEqual([
      [true, "Local owner", "Slake-Head"],
      [false, null, "Slake-Head"],
    ]);
    expect(seen.party[0]!.health).toEqual({ current: 15, max: 15 });
    expect(seen.ideas).toHaveLength(3);
    expect(seen.fight).toBeNull();

    const times = Array.from({ length: 40 }, () => {
      const from = performance.now();
      g.repo.getTableView(OWNER, g.campaignId, g.sessionId, g.actorId);
      return performance.now() - from;
    }).sort((a, b) => a - b);
    process.stdout.write(`table view median ${times[20]!.toFixed(1)} ms\n`);
    // Generous, so a loaded machine does not fail it; the aim is under 15 ms.
    expect(times[20]).toBeLessThan(60);
  }, 120_000);

  it("shows each signed-in player their own side, and strangers nothing", async () => {
    const g = await start();
    g.join("player-orra", "Sam", g.other);
    g.join("player-idle", "Kit", null);
    const own = await g.view(g.other, "player-orra");
    expect(own.party.map(({ you, playedBy }) => [you, playedBy])).toEqual([
      [false, null],
      [true, "Sam"],
    ]);
    expect((await g.view(g.other)).party.map(({ playedBy }) => playedBy)).toContain("Sam");
    for (const refused of [
      await g.get(g.actorId, "player-orra"),
      await g.get(g.actorId, "player-idle"),
      await g.get(g.actorId, "nobody-at-all"),
      await g.get("no-such-hero"),
      await g.game.app.inject({ method: "GET", url: g.url(g.actorId, "nope") }),
    ])
      expect([refused.statusCode, refused.json().code]).toEqual([404, "RPG_CAMPAIGN_NOT_FOUND"]);
    expect((await g.game.app.inject({ method: "GET", url: `${g.url()}?as=gm` })).statusCode).toBe(400);
  }, 120_000);

  it("names no hidden person or place, and follows a hero who has split off", async () => {
    const g = await start();
    g.bring("Rennick Voss", "Physician Cael");
    stage(
      "UPDATE campaign_generation_accepted_artifacts_v52 SET visibility='gm' WHERE server_resource_id=?",
      g.npc("Physician Cael"),
    );
    const roads = query<{ id: string; name: string }>(
      `SELECT place.location_id id,place.public_name name FROM campaign_location_connections_v28 road
      JOIN campaign_locations_v28 place ON place.location_id=road.to_location_id WHERE road.from_location_id=?`,
      g.here,
    );
    stage("UPDATE campaign_locations_v28 SET visibility='gm' WHERE location_id=?", roads[0]!.id);
    const seen = await g.view();
    expect(seen.here.map(({ name }) => name)).toEqual(["Rennick Voss"]);
    expect(JSON.stringify(seen)).not.toContain("Cael");
    expect(JSON.stringify(seen)).not.toContain(roads[0]!.name);

    stage("UPDATE campaign_actor_locations_v28 SET location_id=? WHERE actor_id=?", roads[0]!.id, g.other);
    const split = await g.view();
    expect(split.party.map(({ place }) => place)).toEqual(["Slake-Head", null]);
    expect(JSON.stringify(split)).not.toContain(roads[0]!.name);
  }, 120_000);

  it("shows who is wanted, who is held captive and what a fight is about", async () => {
    const g = await start();
    g.bring("Rennick Voss", "Physician Cael", "Factor Aldis Crane");
    g.apply([], { deed: { actorId: g.actorId, kind: "theft", npcId: g.npc("Physician Cael") } });
    g.apply([{ kind: "time.advance", minutes: 30 }]);
    const captive = g.npc("Factor Aldis Crane");
    g.apply([
      { kind: "npc.fate", npcId: captive, does: "lay-low", byActorId: g.actorId },
      { kind: "npc.fate", npcId: captive, does: "bind" },
    ]);
    const quiet = await g.view();
    expect(quiet.wanted).toEqual([{ around: "Slake-Head", fine: 10, crimes: "theft", currency: "gp" }]);
    expect(quiet.here.find(({ name }) => name === "Factor Aldis Crane")!.state).toEqual(["out cold", "held captive"]);
    expect(quiet.ideas.map(({ label }) => label)).toContain("Question Factor Aldis Crane");

    g.apply([{ kind: "encounter.start", npcId: g.npc("Rennick Voss") }]);
    g.apply([
      { kind: "fight.goal", does: "set", goal: { kind: "reach", text: "Ring the bell", rounds: 4, npcId: null } },
    ]);
    const fight = await g.view();
    expect(fight.fight).toMatchObject({
      round: 1,
      goal: { text: "Ring the bell", progress: "0 of 3 done", done: 0, of: 3 },
    });
    expect(fight.here[0]).toMatchObject({ name: "Rennick Voss", attitude: "hostile" });
    expect(fight.ideas).toHaveLength(3);
    expect(fight.ideas.map(({ text }) => text).join()).toMatch(/Rennick Voss|Ring the bell/);
  }, 120_000);

  it("answers an assisted campaign with only what a game master's table tracks", async () => {
    const g = await start();
    g.bring("Rennick Voss");
    const autonomy = g.repo.getCampaignAutonomy(OWNER, g.campaignId);
    g.repo.setCampaignAutonomy(OWNER, g.campaignId, {
      level: "assisted",
      maxBeatsPerTurn: 1,
      expectedRevision: autonomy.revision,
    });
    const seen = await g.view();
    expect(seen.scene).toMatchObject({ place: "Slake-Head" });
    expect(seen.here).toMatchObject([{ name: "Rennick Voss", attitude: "neutral", state: [] }]);
    expect(seen.party).toHaveLength(2);
    expect([seen.time, seen.followers, seen.aims, seen.wanted, seen.ideas]).toEqual([null, [], [], [], []]);
  }, 120_000);

  it("gives each turn of the transcript its roll and the kind of each change", async () => {
    const g = await start();
    // Whether the viewing hero has played here, however long the story: the play screen's welcome depends on it.
    expect((await g.view()).played).toBe(false);
    await g.game.play("I slip the ring into my sleeve", {
      tag: "roll",
      ruling: {
        kind: "check",
        summary: "You try it",
        check: {
          ability: "dexterity",
          skill: "sleight-of-hand",
          difficulty: "very-easy",
          mode: "normal",
        },
        onSuccess: () => [
          { kind: "item.gain", label: "silver ring", quantity: 1 },
          { kind: "time.advance", minutes: 1 },
        ],
        onFailure: () => [{ kind: "time.advance", minutes: 1 }],
      },
    });
    const response = await g.game.app.inject({
      method: "GET",
      url: `/api/rpg/v1/adventure-turns/transcript?campaignId=${g.campaignId}&sessionId=${g.sessionId}`,
    });
    expect(response.statusCode, response.body).toBe(200);
    const [turn] = response.json().turns;
    expect(turn.roll).toEqual({
      skill: "Sleight of Hand",
      total: expect.any(Number),
      needed: expect.any(Number),
      outcome: expect.stringMatching(/^(success|partial|failure)$/),
    });
    expect(turn.changes.length).toBeGreaterThan(0);
    expect(turn.changeKinds).toHaveLength(turn.changes.length);
    expect(turn.changeKinds).toContain("time");
    expect(turn.changes).toContain("1 minute passes");
    expect((await g.view()).played).toBe(true);
    expect((await g.view(g.other)).played).toBe(false);
  }, 120_000);
});
