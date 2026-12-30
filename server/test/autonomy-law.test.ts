/** Crimes that were seen reach the law, which comes for its due and can be paid, served, argued with or resisted. */
import { randomUUID } from "node:crypto";
import path from "node:path";
import DatabaseDriver from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WorldEffect } from "@velvet/contracts";
import { orchestrateAdventureTurn, type AdventureAgentDependencies } from "../src/agent/adventureOrchestrator.js";
import { parseAttemptRuling } from "../src/autonomy/attemptResolver.js";
import { advanceCombat } from "../src/autonomy/autopilot.js";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { defaultHarnessSettings, defaultProviderSettings } from "../src/defaults.js";
import type { ProviderCompletionInput } from "../src/provider/index.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { fatesDuringTurn, fatesOf } from "../src/repo/worldState/fates.js";
import { lawScene } from "../src/repo/worldState/law.js";
import { dmFixture } from "./fixtures/dmCampaign.js";
import { LongrunGame, call } from "./fixtures/longrunCampaign.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();
const OWNER = "local-owner";
const AT = "2036-01-01T00:00:00.000Z";
beforeEach(() => {
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) process.env[`FEATURE_RPG_${flag}`] = "true";
});
afterEach(async () => {
  await settleAutopilotBackground();
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) delete process.env[`FEATURE_RPG_${flag}`];
  closeRepo();
});

function open<T>(work: (db: DatabaseDriver.Database) => T): T {
  const db = new DatabaseDriver(path.join(process.env.VELVET_DATA_DIR!, "velvet.sqlite"));
  try {
    return work(db);
  } finally {
    db.close();
  }
}
const query = <T = any>(sql: string, ...values: unknown[]): T[] =>
  open((db) => {
    const statement = db.prepare(sql);
    if (statement.reader) return statement.all(...values) as T[];
    statement.run(...values);
    return [];
  });
/** Rewrites rows that production never changes. */
function stage(table: string, sql: string, ...values: unknown[]): void {
  open((db) => {
    db.pragma("foreign_keys=OFF");
    const guards = db.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger' AND tbl_name=?").all(table) as {
      name: string;
      sql: string;
    }[];
    for (const guard of guards) db.exec(`DROP TRIGGER ${guard.name}`);
    db.prepare(sql).run(...values);
    for (const guard of guards) db.exec(guard.sql);
  });
}
const facts = (pattern: string) =>
  query<{ id: string; value: string }>(
    "SELECT subject_id id,value_text value FROM world_facts WHERE predicate LIKE ? AND superseded_at IS NULL ORDER BY rowid",
    pattern,
  );
const wanted = () => facts("wanted-%").map((fact) => fact.value);
const fighting = () => query("SELECT 1 FROM encounter WHERE status='active'").length > 0;
const opponentsTurn = () =>
  query(
    `SELECT 1 FROM encounter JOIN combatant ON combatant.combatant_id=encounter.current_turn_combatant_id
    WHERE encounter.status='active' AND combatant.combatant_kind='enemy'`,
  ).length > 0;

const SURE = { ability: "charisma", skill: "persuasion", difficulty: "very-easy", mode: "normal" };
const HOPELESS = { ...SURE, difficulty: "nearly-impossible" };

/** The ford, with Garvin and Mara; roads lead on to the mill, the hill, the wood and the coast, one after another. */
async function start(level: "autopilot" | "assisted" = "autopilot", guard = false) {
  const dice = { high: true, foesHigh: false };
  const f = await dmFixture(true, {
    rng: { integer: (min, max) => ((opponentsTurn() ? dice.foesHigh : dice.high) ? max - 1 : min) },
  });
  let revision = 0;
  const person = (name: string, archetype = "Commoner") => {
    const persona = f.repo.createCharacter({ name, age: 40, archetype, boundaries: "", fictionalConfirmed: true });
    return f.repo.createCampaignNpc(OWNER, f.campaign.id, {
      personaId: persona.id,
      publicState: { name, description: "Tends the crossing." },
      privateState: { goals: "", gmNotes: "", merchantState: null },
      expectedRevision: revision++,
      idempotencyKey: `npc-${name}`,
    }).npc.npcId;
  };
  const [garvin, mara] = [person("Garvin"), person("Mara")];
  const holt = guard ? person("Holt", "Town guard") : "";
  if (level === "autopilot")
    f.repo.setCampaignAutonomy(OWNER, f.campaign.id, { level, maxBeatsPerTurn: 0, expectedRevision: 0 });
  const places = ["ford", "mill", "hill", "wood", "coast"];
  for (const place of places)
    query(
      "INSERT INTO campaign_locations_v28 VALUES(?,?,NULL,?,'','public',?)",
      place,
      f.campaign.id,
      `The ${place[0]!.toUpperCase()}${place.slice(1)}`,
      AT,
    );
  // Somebody new can only be brought to a place the story made.
  for (const place of places)
    stage(
      "campaign_generation_accepted_artifacts_v52",
      "INSERT INTO campaign_generation_accepted_artifacts_v52 VALUES(?,?,'location','public',?,?,'none',?,?)",
      f.campaign.id,
      place,
      JSON.stringify({ key: place, name: place }),
      "0".repeat(64),
      place,
      AT,
    );
  places.slice(1).forEach((place, index) => {
    for (const [from, to] of [
      [places[index]!, place],
      [place, places[index]!],
    ])
      query(
        `INSERT INTO campaign_location_connections_v28(connection_id,campaign_id,from_location_id,to_location_id,
          requirement_kind,visibility,route_state,created_at) VALUES(?,?,?,?,'none','public','open',?)`,
        `${from}-${to}`,
        f.campaign.id,
        from,
        to,
        AT,
      );
  });
  query(
    "INSERT INTO campaign_actor_locations_v28 VALUES(?,?,'ford',?,0,?)",
    f.campaign.id,
    f.actorId,
    f.session.id,
    AT,
  );
  stage(
    "rpg_currency_references_v25",
    `INSERT INTO rpg_currency_references_v25 SELECT ?,'GP',pack_id,pack_version,kind,definition_id
    FROM rpg_catalog_definitions WHERE kind='currency' AND definition_id='srd-5.1:currency:gp' LIMIT 1`,
    f.campaign.id,
  );
  const apply = (effects: WorldEffect[], origin: "gm" | "director" | "player-attempt" = "gm") =>
    f.repo.applyWorldEffects(OWNER, {
      campaignId: f.campaign.id,
      sessionId: f.session.id,
      actorId: f.actorId,
      origin,
      sourceId: "test",
      idempotencyKey: randomUUID(),
      effects,
    });
  for (const npcId of [garvin, mara]) apply([{ kind: "npc.move", npcId, locationId: "ford" }]);
  if (holt) apply([{ kind: "npc.move", npcId: holt, locationId: "mill" }]);

  const calls: ProviderCompletionInput[] = [];
  let turns = 0;
  const dependencies = (patch: Record<string, unknown>): AdventureAgentDependencies => ({
    complete: async (input) => {
      calls.push(input);
      const strike = (input.tools ?? []).find((tool) => tool.name === "combat_action.execute");
      const attack =
        /"legalActionId":\{[^}]*?"const":"(attack[^"]*)"[^}]*\},"legalActionDigest":\{[^}]*?"const":"([0-9a-f]{64})"/.exec(
          JSON.stringify(strike?.parameters ?? {}),
        );
      if (attack && !Object.keys(patch).length)
        return call("combat_action.execute", { legalActionId: attack[1], legalActionDigest: attack[2] });
      return call("submit_attempt_ruling", {
        kind: "automatic",
        summary: "You act",
        reason: "",
        check: null,
        effectsOnSuccess: [],
        effectsOnFailure: [],
        ...patch,
      });
    },
    getProvider: async () => ({ ...defaultProviderSettings(), model: "fake" }),
    getHarness: async () => defaultHarnessSettings(),
    now: f.options.clock.now,
  });
  let last = "";
  const act = async (declaration: string, patch: Record<string, unknown> = {}) => {
    f.advance();
    const created = f.repo.createAdventureTurn(OWNER, {
      campaignId: f.campaign.id,
      timelineId: f.campaign.activeTimelineId,
      sessionId: f.session.id,
      actorId: f.actorId,
      declaration,
      expectedCampaignRevision: f.repo.getCampaignAdministration(OWNER, f.campaign.id)!.revision,
      idempotencyKey: `turn-${++turns}`,
    });
    last = created.turnId;
    const result = await orchestrateAdventureTurn(f.repo, last, dependencies(patch));
    advanceCombat(f.repo, f.campaign.id, f.session.id, f.actorId);
    // The route closes the turn once its story is told.
    stage(
      "adventure_turns",
      "UPDATE adventure_turns SET state='completed',narration_status='completed',updated_at=? WHERE id=?",
      now(),
      last,
    );
    return result;
  };
  const now = () => f.options.clock.now().toISOString();
  /** Everything the latest turn told the player. */
  const told = (): string[] => {
    const [row] = query<{ json: string | null }>(
      "SELECT result_json json FROM turn_attempt_executions WHERE turn_id=?",
      last,
    );
    const own = row?.json
      ? (JSON.parse(row.json) as { applied: { summary: string | null }[]; rejected: { playerNotice?: string }[] })
      : { applied: [], rejected: [] };
    return [
      ...own.applied.flatMap((entry) => entry.summary ?? []),
      ...own.rejected.flatMap((entry) => entry.playerNotice ?? []),
      ...open((db) => fatesDuringTurn(db, last)),
    ];
  };
  const idle = async (count: number) => {
    for (let turn = 0; turn < count; turn += 1) await act(`I kick a stone ${turn}`);
  };
  const steal = (patch: Record<string, unknown> = {}) =>
    act("I pocket the silver ring", { deed: { kind: "theft", npcId: garvin }, ...patch });
  const scene = () => open((db) => lawScene(db, f.campaign.id, f.session.id, f.actorId));
  const purse = () => f.repo.getAttemptContext(OWNER, last)?.actor.money?.amount;
  const earn = (amount: number) => expect(apply([{ kind: "money.gain", amount }]).rejected).toEqual([]);
  const minutes = () => query<{ n: number }>("SELECT elapsed_minutes n FROM world_expeditions_v60")[0]?.n ?? 0;
  const present = () =>
    query<{ name: string }>(
      `SELECT npc.public_name name FROM campaign_npc_presence_v43 presence JOIN campaign_npcs_v28 npc USING(npc_id)
      WHERE presence.state='present' AND presence.location_id=(SELECT location_id FROM campaign_actor_locations_v28)
      ORDER BY name`,
    ).map((row) => row.name);
  const goTo = (place: string) =>
    stage("campaign_actor_locations_v28", "UPDATE campaign_actor_locations_v28 SET location_id=?", place);
  /** Makes a bounty known and lets the law come for it. */
  const caught = async (deed: Record<string, unknown>) => {
    await act("I do it in plain sight", deed);
    await idle(2);
    await act("I linger");
    for (let turn = 0; turn < 3 && !scene(); turn += 1) await act("I linger on");
    expect(scene()).not.toBeNull();
  };
  return {
    ...f,
    dice,
    garvin,
    mara,
    holt,
    apply,
    act,
    told,
    idle,
    steal,
    scene,
    purse,
    earn,
    minutes,
    present,
    goTo,
    caught,
    calls,
    lastTurn: () => last,
  };
}
const SMASH = { deed: { kind: "destruction", npcId: null } };
const bounty = () => JSON.parse(facts("bounty-%")[0]!.value) as { fine: number; visits: number };

describe("a crime", () => {
  it("is told by its witnesses after two turns, and everybody can read what the hero is wanted for", async () => {
    const g = await start();
    await g.steal();
    expect(g.told()).toContainEqual(
      expect.stringMatching(/^(?:Garvin and Mara|Mara and Garvin) may tell the law of it$/),
    );
    expect(wanted()).toEqual([]);
    await g.idle(2);
    expect(wanted()).toEqual([]);
    await g.act("I linger");
    expect(g.told().join()).toMatch(/Hero is wanted at The Ford and nearby for theft\. The fine is 10 /);
    expect(wanted()).toEqual([expect.stringMatching(/^at The Ford and nearby for theft; the fine is 10 /)]);
    const focus = { locationId: "ford", actorId: g.actorId };
    for (const audience of ["player", "gm"] as const) {
      const state = g.repo.getWorldStateForPrompt(OWNER, g.campaign.id, g.session.id, audience, focus);
      expect(state.facts).toContainEqual({ subject: "Hero", predicate: "wanted", value: wanted()[0] });
      expect(JSON.stringify(state)).not.toMatch(/bounty|stolen-|"since/);
    }
    expect(JSON.stringify(g.repo.getAttemptSecrets(OWNER, g.lastTurn()))).not.toContain("since");
  }, 60_000);

  it("is told after half an hour, however few turns that took", async () => {
    const g = await start();
    await g.steal();
    g.apply([{ kind: "time.advance", minutes: 29 }]);
    expect(wanted()).toEqual([]);
    const { applied } = g.apply([{ kind: "time.advance", minutes: 1 }]);
    expect(applied.flatMap((entry) => entry.summary ?? []).join()).toContain("The law has heard");
    expect(wanted()).toHaveLength(1);
  }, 60_000);

  it("is none when nobody saw it, when nobody but companions did, or when it is no crime", async () => {
    const g = await start();
    await g.steal({ kind: "check", check: { ...SURE, ability: "dexterity", skill: "stealth" } });
    await g.act("I threaten him", { deed: { kind: "threat", npcId: g.garvin } });
    expect(facts("crime-%")).toEqual([]);
    for (const npcId of [g.garvin, g.mara]) {
      g.apply([{ kind: "npc.attitude", npcId, actorId: g.actorId, affinity: 0, trust: 20, fear: 0 }]);
      expect(g.apply([{ kind: "npc.join", npcId }]).rejected).toEqual([]);
    }
    await g.act("I smash the ferry", { deed: { kind: "destruction", npcId: null } });
    expect(facts("crime-%")).toEqual([]);
    g.goTo("coast");
    await g.act("I smash the pier", { deed: { kind: "destruction", npcId: null } });
    expect(facts("crime-%")).toEqual([]);
  }, 60_000);

  it("is never told by witnesses who are bound, afraid or won over", async () => {
    const g = await start();
    await g.steal();
    g.apply([
      { kind: "npc.attitude", npcId: g.garvin, actorId: g.actorId, affinity: 0, trust: 0, fear: 20 },
      { kind: "npc.attitude", npcId: g.garvin, actorId: g.actorId, affinity: 0, trust: 0, fear: 20 },
      { kind: "npc.fate", npcId: g.mara, does: "lay-low", byActorId: g.actorId },
      { kind: "npc.fate", npcId: g.mara, does: "bind" },
    ]);
    g.apply([{ kind: "time.advance", minutes: 30 }]);
    expect([wanted(), facts("crime-%")]).toEqual([[], []]);
  }, 60_000);

  it("can be hushed up by winning over the one who saw it", async () => {
    const g = await start();
    g.apply([{ kind: "npc.move", npcId: g.garvin, locationId: null }]);
    await g.act("I smash the ferry", { deed: { kind: "destruction", npcId: null } });
    await g.act("I beg Mara to dance", { kind: "check", check: SURE });
    expect(g.told().join()).not.toContain("will not tell");
    await g.act("I beg Mara not to tell anybody", { kind: "check", check: SURE });
    expect(g.told()).toContain("Mara will not tell the law");
    await g.idle(3);
    expect([wanted(), facts("crime-%"), facts("quiet-%")]).toEqual([[], [], []]);
  }, 60_000);

  it("waits for a witness who is out cold", async () => {
    const g = await start();
    g.apply([{ kind: "npc.move", npcId: g.mara, locationId: null }]);
    await g.steal();
    g.apply([{ kind: "npc.fate", npcId: g.garvin, does: "lay-low", byActorId: g.actorId }]);
    g.apply([{ kind: "time.advance", minutes: 40 }]);
    expect([wanted().length, facts("crime-%").length]).toEqual([0, 1]);
    g.goTo("mill");
    g.apply([{ kind: "time.advance", minutes: 40 }]);
    expect(wanted()).toHaveLength(1);
  }, 60_000);

  it("adds up with others close by, up to a limit, and apart from those far away", async () => {
    const g = await start();
    const smash = { deed: { kind: "destruction", npcId: null } };
    const later = () => g.apply([{ kind: "time.advance", minutes: 30 }]);
    await g.act("I smash the ferry", smash);
    later();
    g.goTo("hill");
    g.apply([{ kind: "npc.move", npcId: g.garvin, locationId: "hill" }]);
    await g.act("I pocket his purse", { deed: { kind: "theft", npcId: g.garvin } });
    later();
    expect(wanted()).toEqual([expect.stringMatching(/The Ford and nearby for destruction and theft; the fine is 30 /)]);
    g.goTo("wood");
    g.apply([{ kind: "npc.move", npcId: g.garvin, locationId: "wood" }]);
    for (let time = 0; time < 9; time += 1) {
      // Too much of it, and he would not dare to tell.
      g.apply([{ kind: "npc.attitude", npcId: g.garvin, actorId: g.actorId, affinity: 0, trust: 0, fear: -5 }]);
      await g.act(`I smash hut ${time}`, smash);
    }
    later();
    expect(wanted()).toHaveLength(2);
    expect(wanted()[1]).toMatch(/The Wood and nearby for destruction; the fine is 150 /);
  }, 90_000);

  it("is forgotten a little every day", async () => {
    const g = await start();
    await g.steal();
    g.apply([{ kind: "time.advance", minutes: 30 }]);
    const day = () =>
      g.apply([{ kind: "time.advance", minutes: 1440 }]).applied.flatMap((entry) => entry.summary ?? []);
    day();
    expect(bounty().fine).toBe(9);
    for (let more = 0; more < 4; more += 1) day();
    expect(day()).toContain("Nobody at The Ford looks for Hero any more");
    expect([wanted(), facts("bounty-%"), facts("stolen-%")]).toEqual([[], [], []]);
  }, 60_000);
});

describe("somebody of the law", () => {
  it("comes once, says what it is about, and is somebody who keeps the law nearby when there is one", async () => {
    const g = await start("autopilot", true);
    await g.steal();
    await g.idle(3);
    expect(g.scene()).toBeNull();
    await g.act("I linger");
    expect(g.told()).toEqual([
      expect.stringMatching(
        /^Holt stops Hero over theft: it takes 10 \S+, or a night in a cell, with whatever was stolen/,
      ),
    ]);
    expect(g.scene()).toMatchObject({ officers: [{ id: g.holt, name: "Holt" }], fine: 10, lastWarning: false });
    const asked = () => JSON.stringify(g.calls.at(-1));
    await g.act("I wave him off", { law: { answer: "leave" } });
    expect(asked()).toContain("come-quietly");
    expect(g.told()).toEqual([expect.stringMatching(/^Holt lets Hero go this time, but the fine grows to 13 /)]);
    expect(g.present()).not.toContain("Holt");
    // He is back at his post, and leaves the hero alone for a while.
    for (let turn = 0; turn < 4; turn += 1) {
      await g.act(`I linger ${turn}`);
      expect(g.scene()).toBeNull();
      expect(asked()).not.toContain("come-quietly");
    }
    await g.act("I linger still");
    expect(g.scene()).not.toBeNull();
  }, 90_000);

  it("is brought in when there is nobody, keeps to its own ground, and never comes into a fight", async () => {
    const g = await start();
    await g.steal();
    g.apply([{ kind: "time.advance", minutes: 30 }]);
    g.goTo("coast");
    await g.idle(3);
    expect(g.scene()).toBeNull();
    g.goTo("ford");
    expect(g.apply([{ kind: "law.change", does: "visit" }], "director").rejected).toHaveLength(1);
    await g.act("I linger");
    expect(g.present()).toContain("Watch Officer");
    expect(g.told().at(-1)).toMatch(/^Watch Officer stops Hero over theft/);
  }, 60_000);

  it("takes the fine when it can be paid, without asking for the sum again", async () => {
    const g = await start();
    await g.caught(SMASH);
    g.earn(5);
    const refused = await g.act("I pay what I owe", { law: { answer: "pay" } });
    expect(refused.hold?.message).toMatch(/The fine is 20 .* you have 5\./);
    expect(g.scene()).not.toBeNull();
    g.earn(45);
    // What the ruling adds by itself is not taken twice.
    await g.act("I pay what I owe", { law: { answer: "pay" }, effectsOnSuccess: [{ kind: "money.pay", amount: 20 }] });
    expect(g.told().join()).toMatch(/Hero pays 20 .*30 left.*no more claim on Hero/);
    expect(g.purse()).toBe(30);
    expect([wanted(), g.scene()]).toEqual([[], null]);
    expect(g.present()).not.toContain("Watch Officer");
  }, 60_000);

  it("locks a hero up for a while, takes back what was stolen and dresses wounds", async () => {
    const g = await start();
    await g.caught({
      deed: { kind: "theft", npcId: g.garvin },
      effectsOnSuccess: [{ kind: "item.gain", label: "strange brass idol", quantity: 1 }],
    });
    expect(facts("carries-%")).toHaveLength(1);
    g.apply([{ kind: "actor.harm", severity: "moderate" }]);
    const before = g.minutes();
    await g.act("I hold out my hands", { kind: "conversation", law: { answer: "come-quietly" } });
    expect(g.told().join()).toMatch(
      /Hero spends a night in a cell and is free to go\. strange brass idol goes back to the owner\. Hero's wounds have been tended/,
    );
    expect(g.minutes() - before).toBe(480);
    expect(facts("carries-%")).toEqual([]);
    const { health } = g.repo.getAttemptContext(OWNER, g.lastTurn())!.actor;
    expect(health!.current).toBe(health!.max);
    expect([wanted(), g.scene()]).toEqual([[], null]);
  }, 60_000);

  it("can be talked down once, by a won roll only", async () => {
    const g = await start();
    await g.act("I smash the ferry", { deed: { kind: "destruction", npcId: null } });
    await g.act("I smash the hut", { deed: { kind: "destruction", npcId: null } });
    await g.idle(3);
    for (let turn = 0; turn < 3 && !g.scene(); turn += 1) await g.act("I linger");
    expect(g.scene()!.fine).toBe(40);
    // A ruling that takes it for granted is rolled all the same.
    await g.act("I explain myself", { law: { answer: "talk-down" } });
    expect(g.told().join()).toMatch(/Watch Officer will settle for 20 /);
    expect(g.scene()).toMatchObject({ fine: 20, heardOut: true });
    const again = await g.act("I explain myself again", { law: { answer: "talk-down" } });
    expect(again.hold?.message).toContain("has heard you out already");
    expect(g.scene()).not.toBeNull();
  }, 90_000);

  it("stands firm when the plea fails, and lets a small matter rest when it does not", async () => {
    const g = await start();
    await g.caught(SMASH);
    g.dice.high = false;
    await g.act("I explain myself", { kind: "check", check: HOPELESS, law: { answer: "talk-down" } });
    expect(g.told().join()).toMatch(/will not be talked round: the fine stays at 20 /);
    expect(g.scene()).toMatchObject({ fine: 20, heardOut: true });
    g.dice.high = true;
    await g.act("I walk off", {});
    expect(bounty().fine).toBe(25);
    await g.idle(4);
    expect(g.scene()).toMatchObject({ heardOut: false });
    await g.act("I explain myself", { kind: "check", check: SURE, law: { answer: "talk-down" } });
    expect(g.told().join()).toContain("lets the matter rest");
    expect(wanted()).toEqual([]);
  }, 90_000);

  it("fights a hero who will not hear of it a third time", async () => {
    const g = await start();
    await g.caught(SMASH);
    await g.act("I walk off", {});
    await g.idle(5);
    await g.act("I walk off", { law: { answer: "leave" } });
    expect(fighting()).toBe(false);
    await g.idle(5);
    expect(g.told().join()).toContain("This time they will not be sent away");
    expect(g.scene()).toMatchObject({ lastWarning: true });
    await g.act("I walk off", { law: { answer: "leave" } });
    expect(g.told().join()).toMatch(/will not let Hero walk away again\. Combat begins with Watch Officer/);
    expect(fighting()).toBe(true);
  }, 90_000);

  it("is left standing when the hero slips away without a ruling", async () => {
    const g = await start();
    await g.caught(SMASH);
    g.goTo("coast");
    await g.act("I look out to sea");
    expect(g.told().join()).toMatch(/Hero left the law standing: the fine grows to 25 /);
    expect(facts("law-visit")).toEqual([]);
  }, 60_000);
});

describe("resisting", () => {
  /** Kills Garvin in front of Mara and waits for two officers to come. */
  async function murderer() {
    const g = await start();
    g.apply([{ kind: "npc.fate", npcId: g.garvin, does: "lay-low", byActorId: g.actorId }]);
    await g.caught({ fate: { npcId: g.garvin, does: "finish" } });
    expect(g.scene()).toMatchObject({ wantedFor: "a killing", fine: 100, insteadOfFine: "two days in a cell" });
    expect(
      g
        .scene()!
        .officers.map(({ name }) => name)
        .sort(),
    ).toEqual(["Watch Officer", "Watch Sergeant"]);
    return g;
  }
  const enemies = () =>
    query<{ status: string }>("SELECT status FROM combatant WHERE team='enemies' AND combatant_kind='enemy'").length;

  it("brings on everybody who came, by ruling or by a plain attack, and is a crime of its own", async () => {
    const g = await murderer();
    await g.act("I shove past them", { law: { answer: "resist" } });
    expect(fighting()).toBe(true);
    expect(enemies()).toBe(2);
    expect(facts("crime-%").map((fact) => JSON.parse(fact.value).kind)).toEqual(["violence"]);
    expect(wanted()).toHaveLength(1);
    expect(g.scene()).toBeNull();
  }, 60_000);

  it("starts the same fight with a plain attack, and a dead officer ends no bounty", async () => {
    const g = await murderer();
    await g.act("I attack Watch Officer");
    expect(enemies()).toBe(2);
    for (let round = 0; round < 12 && fighting(); round += 1) await g.act("I kill them");
    expect(fighting()).toBe(false);
    expect(query("SELECT 1 FROM world_entity_status WHERE status='dead'").length).toBeGreaterThan(1);
    expect(wanted()).toHaveLength(1);
    await g.idle(3);
    // Whoever is sent next is somebody else.
    expect(facts("law-visit").every(({ value }) => !JSON.parse(value).fought)).toBe(true);
  }, 90_000);

  it("ends in a cell when the law wins, with the matter settled", async () => {
    const g = await murderer();
    g.dice.high = false;
    g.dice.foesHigh = true;
    for (let round = 0; round < 15 && (round === 0 || fighting()); round += 1) await g.act("I attack Watch Officer");
    expect(fighting()).toBe(false);
    expect(facts("party-defeated")[0]!.value).toMatch(/and taken in$/);
    expect([wanted(), facts("crime-%"), facts("law-visit")]).toEqual([[], [], []]);
    expect(g.minutes()).toBeGreaterThanOrEqual(2 * 1440);
  }, 90_000);
});

describe("violence", () => {
  it("is a crime against somebody peaceful, and none against whoever attacked first", async () => {
    const g = await start();
    g.apply([{ kind: "encounter.start", npcId: g.garvin }]);
    g.apply([{ kind: "encounter.end", reason: "parley" }]);
    g.advance();
    await g.act("I attack Garvin");
    expect(facts("crime-%")).toEqual([]);
    g.apply([{ kind: "encounter.end", reason: "parley" }]);
    g.advance();
    await g.act("I attack Mara");
    expect(facts("crime-%")).toHaveLength(1);
  }, 60_000);

  it("becomes one killing when its victim dies of it", async () => {
    const g = await start();
    for (let round = 0; round < 8 && (round === 0 || fighting()); round += 1) await g.act("I kill Garvin");
    expect(facts("crime-%").map((fact) => JSON.parse(fact.value).kind)).toEqual(["killing"]);
  }, 60_000);
});

describe("captives", () => {
  it("can be handed to an officer who is there, if the law has something against them", async () => {
    const g = await start("autopilot", true);
    for (const npcId of [g.garvin, g.mara])
      g.apply([
        { kind: "npc.fate", npcId, does: "lay-low", byActorId: g.actorId },
        { kind: "npc.fate", npcId, does: "bind" },
      ]);
    g.apply([
      {
        kind: "fact.set",
        subjectKind: "npc",
        subjectId: g.garvin,
        predicate: "reputation",
        value: "Wanted for arson upriver",
        visibility: "public",
        significance: "minor",
      },
    ]);
    const hand = (npcId: string) => g.act("I hand them over", { fate: { npcId, does: "hand-over" } });
    await hand(g.garvin);
    expect(g.told()).toContain("There is nobody of the law here to take a captive");
    expect(JSON.stringify(g.calls.at(-1)!.tools)).not.toContain("hand-over");
    g.apply([{ kind: "npc.move", npcId: g.holt, locationId: "ford" }]);
    await hand(g.mara);
    expect(g.told()).toContain("The law has nothing against Mara");
    await hand(g.garvin);
    expect(JSON.stringify(g.calls.at(-1)!.tools)).toContain("hand-over");
    expect(g.told()).toEqual(["Garvin is handed over to the law. Holt trusts Hero more"]);
    expect(open((db) => [...fatesOf(db, g.campaign.id).keys()])).toEqual([g.mara]);
  }, 60_000);
});

describe("everything else", () => {
  it("leaves assisted campaigns alone", async () => {
    const g = await start("assisted");
    g.repo.applyWorldEffects(OWNER, {
      campaignId: g.campaign.id,
      sessionId: g.session.id,
      actorId: g.actorId,
      origin: "gm",
      sourceId: "test",
      idempotencyKey: randomUUID(),
      effects: [{ kind: "time.advance", minutes: 1 }],
      deed: { actorId: g.actorId, kind: "theft", npcId: g.garvin },
    });
    g.apply([{ kind: "time.advance", minutes: 60 }]);
    expect([facts("crime-%"), wanted()]).toEqual([[], []]);
    expect(g.apply([{ kind: "law.change", does: "visit" }]).rejected).toHaveLength(1);
  }, 60_000);

  it("takes nothing about the law from an effect list, and forgives a garbled answer", async () => {
    const parse = (law: unknown) =>
      parseAttemptRuling(
        call("submit_attempt_ruling", {
          kind: "automatic",
          summary: "You act.",
          reason: "",
          check: null,
          effectsOnSuccess: [{ kind: "law.change", does: "pay" }],
          effectsOnFailure: [],
          law,
        }),
      )!;
    expect(parse({ answer: "pay" })).toMatchObject({ law: { answer: "pay" }, effectsOnSuccess: [] });
    for (const bad of [undefined, "pay", { answer: "sing" }]) expect(parse(bad).law).toBeNull();
    const g = await start();
    for (const predicate of ["crime-0123456789ab", "wanted-0123456789ab"])
      expect(
        g.apply([
          {
            kind: "fact.set",
            subjectKind: "actor",
            subjectId: g.actorId,
            predicate,
            value: "x",
            visibility: "public",
            significance: "minor",
          },
        ]).rejected,
      ).toHaveLength(1);
    // Nobody to answer: the answer means nothing.
    await g.act("I pay", { law: { answer: "pay" } });
    expect(g.told()).toEqual([]);
  }, 60_000);

  it("is taken back by a rewind", async () => {
    const game = new LongrunGame();
    await game.start();
    const play = (text: string, deed: { kind: string; npcId: null } | null = null) =>
      game.play(text, { tag: "x", ruling: { kind: "automatic", summary: "Done.", deed } });
    await play("I look about");
    const { campaignId, sessionId, actorId } = game;
    createRepository().applyWorldEffects(OWNER, {
      campaignId,
      sessionId,
      actorId: null,
      origin: "gm",
      sourceId: "test",
      idempotencyKey: randomUUID(),
      effects: [
        {
          kind: "npc.move",
          npcId: query<{ id: string }>("SELECT npc_id id FROM campaign_npcs_v28 WHERE public_name='Rennick Voss'")[0]!
            .id,
          locationId: query<{ id: string }>(
            "SELECT location_id id FROM campaign_actor_locations_v28 WHERE actor_id=?",
            actorId,
          )[0]!.id,
        },
      ],
    });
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
    await play("I smash the stall", { kind: "destruction", npcId: null });
    expect(facts("crime-%")).toHaveLength(1);
    await play("I hum");
    await play("I hum again");
    await play("I hum on");
    expect(wanted()).toHaveLength(1);
    const url = `/api/rpg/v1/adventure-turns/transcript?campaignId=${game.campaignId}&sessionId=${game.sessionId}`;
    const { turns } = (await game.http("GET", url)).json();
    expect(turns.at(-1).changes.join()).toContain("The law has heard");
    const back = await game.http("POST", `/api/rpg/v1/campaigns/${game.campaignId}/checkpoint-restores`, {
      checkpointId: made.json().checkpoint.id,
      expectedRevision: game.revision(),
      idempotencyKey: randomUUID(),
    });
    expect(back.statusCode, back.body).toBeLessThan(300);
    expect([facts("crime-%"), facts("bounty-%"), wanted()]).toEqual([[], [], []]);
    for (let turn = 0; turn < 4; turn += 1) await play(`I hum anew ${turn}`);
    expect(wanted()).toEqual([]);
    expect(createRepository().getWorldMoves(OWNER, "none").choice).toBeNull();
    await game.app.close();
  }, 120_000);
});
