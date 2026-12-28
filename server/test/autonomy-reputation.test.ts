/** What people make of a hero's deeds: who saw, who thinks less of them, and how far the news gets. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WorldEffect } from "@velvet/contracts";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { attackerOf, reactionTo, regardFor } from "../src/repo/worldState/deeds.js";
import { shopClosedReason } from "../src/repo/worldState/worldEntityStatus.js";
import DatabaseDriver from "better-sqlite3";
import path from "node:path";
import { LongrunGame, OWNER, execute, query, type CheckSpec } from "./fixtures/longrunCampaign.js";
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

async function start() {
  const game = new LongrunGame();
  await game.start();
  const { campaignId, sessionId, actorId } = game;
  const person = (name: string) =>
    query<{ id: string }>("SELECT npc_id id FROM campaign_npcs_v28 WHERE public_name LIKE ?", `%${name}%`)[0]!.id;
  const place = (name: string) =>
    query<{ id: string }>("SELECT location_id id FROM campaign_locations_v28 WHERE public_name=?", name)[0]!.id;
  const goTo = (name: string) =>
    stage(
      "campaign_actor_locations_v28",
      "UPDATE campaign_actor_locations_v28 SET location_id=? WHERE session_id=?",
      place(name),
      sessionId,
    );
  const act = (
    text: string,
    deed: { kind: string; npcId: string | null } | null,
    effects: WorldEffect[] = [],
    check?: CheckSpec,
  ) =>
    game.play(text, {
      tag: "x",
      ruling: {
        kind: check ? "check" : "automatic",
        summary: "You try it.",
        ...(check ? { check } : {}),
        onSuccess: () => effects,
        onFailure: () => effects,
        deed,
      },
    });
  const trust = (npcId: string) =>
    query<{ trust: number }>("SELECT trust FROM campaign_npc_relationships_v32 WHERE npc_id=?", npcId)[0]?.trust ?? 0;
  const reputation = (faction: string) =>
    query<{ n: number }>(
      `SELECT coalesce(sum(delta),0) n FROM campaign_faction_reputation_v32 entry
      JOIN campaign_factions_v28 faction USING(faction_id) WHERE faction.public_name=?`,
      faction,
    )[0]!.n;
  const known = (npcId: string) =>
    query<{ text: string; channel: string }>(
      "SELECT text,channel FROM agent_observations WHERE agent_kind='npc' AND agent_id=? ORDER BY rowid",
      npcId,
    );
  const summaries = () =>
    (
      JSON.parse(
        query<{ json: string }>("SELECT result_json json FROM turn_attempt_executions ORDER BY rowid DESC LIMIT 1")[0]!
          .json,
      ) as { applied: { summary: string | null }[] }
    ).applied.flatMap((entry) => entry.summary ?? []);
  const where = (npcId: string) =>
    query<{ place: string | null; state: string }>(
      "SELECT location_id place,state FROM campaign_npc_presence_v43 WHERE npc_id=?",
      npcId,
    )[0]!;
  const later = (minutes: number) => {
    const from = query<{ n: number }>("SELECT elapsed_minutes n FROM world_expeditions_v60")[0]?.n ?? 0;
    return createRepository().tickWorldTime(OWNER, campaignId, sessionId, from, from + minutes, `later-${minutes}`);
  };
  return {
    game,
    campaignId,
    sessionId,
    actorId,
    person,
    place,
    goTo,
    act,
    trust,
    reputation,
    known,
    summaries,
    where,
    later,
  };
}
const SURE: CheckSpec = { ability: "dexterity", skill: "stealth", difficulty: "very-easy", mode: "advantage" };

it("a saved world remembers which people belong to which faction", async () => {
  const { game } = await start();
  const members = query<{ npc: string; faction: string }>(
    `SELECT npc.public_name npc,faction.public_name faction FROM campaign_npc_faction_memberships_v28 membership
    JOIN campaign_npcs_v28 npc USING(npc_id) JOIN campaign_factions_v28 faction USING(faction_id)`,
  );
  expect(members).toContainEqual({ npc: "Guildmaster Sera Fenn", faction: "The Frit Concord" });
  expect(members).toContainEqual({ npc: "Rennick Voss", faction: "The Frit Concord" });
  expect(members.some((row) => row.npc === "Factor Aldis Crane")).toBe(false);
  await game.app.close();
}, 60_000);

describe("a deed done in front of people", () => {
  it("costs their trust, twice over for the victim, and their faction hears of it", async () => {
    const g = await start();
    const [sera, crane] = [g.person("Sera Fenn"), g.person("Aldis Crane")];
    g.goTo("Concord Hall");
    await g.act("I grab the silver inkwell off her desk", { kind: "theft", npcId: sera }, [
      { kind: "item.gain", label: "silver inkwell", quantity: 1 },
    ]);
    expect(g.trust(crane)).toBe(reactionTo("theft", "witness").trust);
    expect(g.trust(sera)).toBe(2 * g.trust(crane));
    expect(g.reputation("The Frit Concord")).toBe(g.trust(sera));
    expect(g.known(crane)[0]).toMatchObject({ channel: "witnessed" });
    expect(g.known(crane)[0]!.text).toMatch(/^\S.* stole silver inkwell from Guildmaster Sera Fenn at Concord Hall$/u);
    expect(g.summaries().join(" ")).toMatch(
      /Crane.* saw it and think less of .+; The Frit Concord will think less of/u,
    );
    // The next scene and its narrator know how these two now feel.
    await g.act("I ask for a chair", null);
    const prompt = g.game.lastPrompt("adventure-planning-v1")!.text;
    expect(prompt).toContain("towardCharacter");
    expect(prompt).toContain("stole silver inkwell");
    expect(g.trust(crane)).toBe(reactionTo("theft", "witness").trust);
    await g.game.app.close();
  }, 60_000);

  it("goes unseen when nobody noticed, and is remembered when it failed", async () => {
    const g = await start();
    const crane = g.person("Aldis Crane");
    g.goTo("Concord Hall");
    let unseen = 0;
    let caught = 0;
    for (let index = 0; index < 30 && (!unseen || !caught); index += 1) {
      const before = g.trust(crane);
      await g.act(`I slip coin number ${index} into my sleeve`, { kind: "theft", npcId: null }, [], {
        ...SURE,
        difficulty: unseen ? "hard" : "easy",
      });
      const outcome = query<{ outcome: string }>(
        "SELECT json_extract(result_json,'$.result.check.outcome') outcome FROM turn_attempt_executions ORDER BY rowid DESC LIMIT 1",
      )[0]!.outcome;
      if (outcome !== "failure") {
        unseen += 1;
        expect(g.trust(crane)).toBe(before);
      } else {
        caught += 1;
        expect(g.trust(crane)).toBeLessThan(before);
      }
    }
    expect(unseen).toBeGreaterThan(0);
    expect(caught).toBeGreaterThan(0);
    await g.game.app.close();
  }, 120_000);

  it("leaves no mark where there is nobody to see it", async () => {
    const g = await start();
    g.goTo("Pipeworks");
    await g.act("I smash the gauges", { kind: "destruction", npcId: null });
    expect(query("SELECT 1 FROM campaign_npc_relationships_v32")).toEqual([]);
    expect(query("SELECT 1 FROM agent_observations")).toEqual([]);
    await g.game.app.close();
  }, 60_000);

  it("is remembered but not judged when it is only an odd thing to try", async () => {
    const g = await start();
    const crane = g.person("Aldis Crane");
    g.goTo("Concord Hall");
    await g.act("I juggle three candlesticks", null, [], { ...SURE, skill: "acrobatics" });
    expect(g.known(crane)[0]!.text).toMatch(/tried something in plain sight, and it (?:worked|failed)/u);
    expect(g.trust(crane)).toBe(0);
    await g.game.app.close();
  }, 60_000);

  it("wins people over when it is kind, but only so far", async () => {
    const g = await start();
    const crane = g.person("Aldis Crane");
    g.goTo("Concord Hall");
    for (let index = 0; index < 12; index += 1)
      await g.act(`I carry crate ${index} for the porter`, { kind: "kindness", npcId: null });
    expect(g.trust(crane)).toBeGreaterThanOrEqual(30);
    expect(g.trust(crane)).toBeLessThan(35);
    await g.game.app.close();
  }, 120_000);
});

describe("ruining a place", () => {
  it("empties it, closes its shop, and turns those who fled against the hero", async () => {
    const g = await start();
    const [sera, crane] = [g.person("Sera Fenn"), g.person("Aldis Crane")];
    const hall = g.place("Concord Hall");
    g.goTo("Concord Hall");
    // The ruling forgot to call it anything: burning the hall down speaks for itself.
    await g.act("I set fire to the hall in front of everyone", null, [
      { kind: "entity.status", entityKind: "location", entityId: hall, status: "destroyed" },
    ]);
    for (const npc of [sera, crane]) {
      expect(g.where(npc).place).not.toBe(hall);
      expect(g.trust(npc)).toBe(reactionTo("destruction", "witness").trust);
      expect(g.known(npc)[0]!.text).toMatch(/ wrecked Concord Hall$/u);
    }
    expect(
      query(
        `SELECT status FROM world_entity_status status JOIN campaign_npc_shop_bindings_v57 shop ON shop.shop_id=status.entity_id
        WHERE shop.npc_id=?`,
        sera,
      ),
    ).toEqual([{ status: "closed" }]);
    await g.game.app.close();
  }, 60_000);
});

describe("news", () => {
  it("travels with time, reaches only some people, and counts half", async () => {
    const g = await start();
    g.goTo("Concord Hall");
    await g.act("I threaten them all", { kind: "threat", npcId: null });
    const others = query<{ id: string }>(
      "SELECT npc_id id FROM campaign_npc_presence_v43 WHERE location_id<>?",
      g.place("Concord Hall"),
    ).map((row) => row.id);
    expect(others.every((npc) => g.known(npc).length === 0)).toBe(true);
    // Everybody else happens to be where the hero goes next.
    const repo = createRepository();
    for (const npcId of others)
      repo.mutateNpcPresence(OWNER, {
        campaignId: g.campaignId,
        sessionId: g.sessionId,
        npcId,
        expectedRevision: query<{ n: number }>("SELECT revision n FROM npc_presence_session_revisions_v43")[0]!.n,
        idempotencyKey: `gather-${npcId}`,
        mutation: { kind: "move", locationId: g.place("Slake Market") },
      });
    g.goTo("Slake Market");
    const heard = g.later(60);
    const told = others.filter((npc) => g.known(npc).length > 0);
    expect(told.length).toBeGreaterThan(0);
    expect(told.length).toBeLessThan(others.length);
    for (const npc of told) {
      expect(g.known(npc)[0]!.channel).toBe("told");
      expect(g.trust(npc)).toBe(reactionTo("threat", "hearsay").trust);
    }
    expect(heard.applied.map((entry) => entry.summary).join(" ")).toMatch(/has heard that .+ threatened people/u);
    // Hearing it again changes nothing.
    const before = told.map(g.trust);
    stage("world_expeditions_v60", "UPDATE world_expeditions_v60 SET elapsed_minutes=elapsed_minutes+60");
    g.later(120);
    expect(told.map(g.trust)).toEqual(before);
    await g.game.app.close();
  }, 60_000);
});

describe("a bad name", () => {
  it("shuts shops to the hero and follows them through a faction", async () => {
    const g = await start();
    const [sera, voss] = [g.person("Sera Fenn"), g.person("Rennick Voss")];
    const { shop } = query<{ shop: string }>(
      "SELECT shop_id shop FROM campaign_npc_shop_bindings_v57 WHERE npc_id=?",
      sera,
    )[0]!;
    const closed = () => read((db) => shopClosedReason(db, g.campaignId, shop, g.actorId));
    g.goTo("Concord Hall");
    expect(closed()).toBeNull();
    await g.act("I snatch her purse", { kind: "theft", npcId: sera });
    await g.act("I snatch her ring", { kind: "theft", npcId: sera });
    expect(closed()).toMatch(/refuses to deal/u);
    // Voss was not there and has heard nothing himself, but the Concord speaks for its own.
    expect(g.trust(voss)).toBe(0);
    expect(read((db) => regardFor(db, g.campaignId, voss, g.actorId))).toBe(-20);
    execute("UPDATE campaign_autonomy SET level='assisted'");
    expect(closed()).toBeNull();
    await g.game.app.close();
  }, 60_000);

  it("is earned by striking first, and by the death that follows", async () => {
    const g = await start();
    const [neris, borin] = [g.person("Neris Rusk"), g.person("Borin Slake")];
    g.goTo("Kiln College");
    await g.game.play("I attack Master Borin Slake", { tag: "fight" });
    expect(read((db) => attackerOf(db, g.campaignId, g.sessionId, borin))).toBe(g.actorId);
    const blow = reactionTo("violence", "witness").trust;
    // Honest dice may have settled the fight in its first round already.
    if (createRepository().isNpcAvailable(g.campaignId, borin)) {
      expect(g.trust(neris)).toBe(blow);
      createRepository().applyWorldEffects(OWNER, {
        campaignId: g.campaignId,
        sessionId: g.sessionId,
        actorId: null,
        origin: "combat",
        sourceId: "test",
        idempotencyKey: "the-death",
        effects: [{ kind: "entity.status", entityKind: "npc", entityId: borin, status: "dead" }],
        deed: { actorId: g.actorId, kind: "killing", npcId: borin },
      });
    }
    expect(g.trust(neris)).toBe(blow + reactionTo("killing", "witness").trust);
    expect(g.known(neris).at(-1)!.text).toMatch(/ killed Master Borin Slake at Kiln College$/u);
    expect(g.known(borin).some((entry) => entry.text.includes("killed"))).toBe(false);
    await g.game.app.close();
  }, 60_000);

  it("is not earned from people at war with the victim", async () => {
    const g = await start();
    const [neris, borin] = [g.person("Neris Rusk"), g.person("Borin Slake")];
    const [concord, slack] = ["The Frit Concord", "The Slack & Slake"].map(
      (name) =>
        query<{ id: string }>("SELECT faction_id id FROM campaign_factions_v28 WHERE public_name=?", name)[0]!.id,
    );
    const repo = createRepository();
    const at = new Date().toISOString();
    for (const [npc, faction] of [
      [neris, slack],
      [borin, concord],
    ])
      execute(
        "INSERT INTO campaign_npc_faction_memberships_v28 VALUES(?,?,?,'member',?)",
        g.campaignId,
        faction,
        npc,
        at,
      );
    const revision =
      query<{ revision: number }>("SELECT revision FROM world_narrative_revisions_v32")[0]?.revision ?? 0;
    repo.setFactionRelation(OWNER, slack!, {
      toFactionId: concord!,
      disposition: "hostile",
      expectedRevision: revision,
      idempotencyKey: "war",
    });
    g.goTo("Kiln College");
    await g.game.play("I attack Master Borin Slake", { tag: "fight" });
    expect(g.trust(neris)).toBe(0);
    expect(g.reputation("The Slack & Slake")).toBe(0);
    expect(g.reputation("The Frit Concord")).toBeLessThanOrEqual(reactionTo("violence", "victim").trust);
    await g.game.app.close();
  }, 60_000);
});
