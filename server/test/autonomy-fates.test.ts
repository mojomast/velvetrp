/** People beaten in a fight can be spared, bound, questioned, taken along, freed or finished off. */
import { randomUUID } from "node:crypto";
import path from "node:path";
import DatabaseDriver from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WorldEffect } from "@velvet/contracts";
import { orchestrateAdventureTurn, type AdventureAgentDependencies } from "../src/agent/adventureOrchestrator.js";
import { buildApp } from "../src/app.js";
import { parseAttemptRuling } from "../src/autonomy/attemptResolver.js";
import { advanceCombat, combatFacts, proseOmitsCombatFacts } from "../src/autonomy/autopilot.js";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { defaultHarnessSettings, defaultProviderSettings } from "../src/defaults.js";
import type { ProviderCompletionInput } from "../src/provider/index.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import {
  fallOf,
  fatesDuringTurn,
  fatesOf,
  fitFate,
  meansToKill,
  surrenderToLaw,
  yieldingIn,
  type Fate,
  type FateScope,
} from "../src/repo/worldState/fates.js";
import { duePlan } from "../src/repo/worldState/plans.js";
import { shopClosedReason } from "../src/repo/worldState/worldEntityStatus.js";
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

const SURE = { ability: "strength", skill: "athletics", difficulty: "very-easy", mode: "normal" };

async function start(level: "autopilot" | "assisted" = "autopilot") {
  /** The hero rolls high unless told otherwise, and an opponent always low. */
  const dice = { high: true };
  const f = await dmFixture(true, {
    rng: { integer: (min, max) => (dice.high && !opponentsTurn() ? max - 1 : min) },
  });
  let revision = 0;
  const person = (name: string) => {
    const persona = f.repo.createCharacter({
      name,
      age: 40,
      archetype: "Commoner",
      boundaries: "",
      fictionalConfirmed: true,
    });
    return f.repo.createCampaignNpc(OWNER, f.campaign.id, {
      personaId: persona.id,
      publicState: { name, description: "Tends the crossing." },
      privateState: { goals: "", gmNotes: "", merchantState: null },
      expectedRevision: revision++,
      idempotencyKey: `npc-${name}`,
    }).npc.npcId;
  };
  const [garvin, mara] = [person("Garvin"), person("Mara")];
  if (level === "autopilot")
    f.repo.setCampaignAutonomy(OWNER, f.campaign.id, { level, maxBeatsPerTurn: 0, expectedRevision: 0 });
  for (const place of ["ford", "mill"])
    query(
      "INSERT INTO campaign_locations_v28 VALUES(?,?,NULL,?,'','public',?)",
      place,
      f.campaign.id,
      `The ${place[0]!.toUpperCase()}${place.slice(1)}`,
      AT,
    );
  query(
    "INSERT INTO campaign_actor_locations_v28 VALUES(?,?,'ford',?,0,?)",
    f.campaign.id,
    f.actorId,
    f.session.id,
    AT,
  );

  const apply = (effects: WorldEffect[], actorId: string | null = null) =>
    f.repo.applyWorldEffects(OWNER, {
      campaignId: f.campaign.id,
      sessionId: f.session.id,
      actorId,
      origin: "gm",
      sourceId: "test",
      idempotencyKey: randomUUID(),
      effects,
    });
  for (const npcId of [garvin, mara]) apply([{ kind: "npc.move", npcId, locationId: "ford" }]);

  const calls: ProviderCompletionInput[] = [];
  let turns = 0;
  /** One declaration with its ruling; in a fight the planner takes the first attack. */
  const dependencies = (patch: Record<string, unknown> = {}): AdventureAgentDependencies => ({
    complete: async (input) => {
      calls.push(input);
      const tools = input.tools ?? [];
      const strike = tools.find((tool) => tool.name === "combat_action.execute");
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
  const act = async (declaration: string, patch: Record<string, unknown> = {}) => {
    const created = f.repo.createAdventureTurn(OWNER, {
      campaignId: f.campaign.id,
      timelineId: f.campaign.activeTimelineId,
      sessionId: f.session.id,
      actorId: f.actorId,
      declaration,
      expectedCampaignRevision: f.repo.getCampaignAdministration(OWNER, f.campaign.id)!.revision,
      idempotencyKey: `turn-${++turns}`,
    });
    await orchestrateAdventureTurn(f.repo, created.turnId, dependencies(patch));
    // The route plays the opposition before anybody tells the story.
    advanceCombat(f.repo, f.campaign.id, f.session.id, f.actorId);
    return created.turnId;
  };
  /** The same words until nobody is left to fight. */
  const brawl = async (declaration: string) => {
    let turnId = "";
    for (let round = 0; round < 8 && (round === 0 || fighting()); round += 1) turnId = await act(declaration);
    expect(fighting()).toBe(false);
    return turnId;
  };
  const told = () =>
    (
      JSON.parse(
        query<{ json: string }>("SELECT result_json json FROM turn_attempt_executions ORDER BY rowid DESC LIMIT 1")[0]!
          .json,
      ) as { applied: { summary: string | null }[] }
    ).applied.flatMap((entry) => (entry.summary ? [entry.summary] : []));
  const fate = (npcId = garvin): Fate | undefined => open((db) => fatesOf(db, f.campaign.id).get(npcId));
  const status = (npcId = garvin) =>
    query<{ status: string }>("SELECT status FROM world_entity_status WHERE entity_id=?", npcId)[0]?.status ?? "alive";
  const present = () =>
    query<{ id: string; at: string }>(
      "SELECT npc_id id,location_id at FROM campaign_npc_presence_v43 WHERE state='present'",
    );
  const feeling = (npcId = garvin) =>
    query<{ trust: number; fear: number }>(
      "SELECT trust,fear FROM campaign_npc_relationships_v32 WHERE npc_id=?",
      npcId,
    )[0] ?? { trust: 0, fear: 0 };
  const lay = (npcId = garvin) =>
    expect(apply([{ kind: "npc.fate", npcId, does: "lay-low", byActorId: f.actorId }]).rejected).toEqual([]);
  const wait = (minutes: number) =>
    apply([{ kind: "time.advance", minutes }]).applied.flatMap((entry) => entry.summary ?? []);
  const leave = () =>
    stage("campaign_actor_locations_v28", "UPDATE campaign_actor_locations_v28 SET location_id='mill'");
  return {
    ...f,
    dice,
    garvin,
    mara,
    apply,
    act,
    brawl,
    told,
    fate,
    status,
    present,
    feeling,
    lay,
    wait,
    leave,
    calls,
    dependencies,
  };
}
const opponentsTurn = () =>
  query(
    `SELECT 1 FROM encounter JOIN combatant ON combatant.combatant_id=encounter.current_turn_combatant_id
    WHERE encounter.status='active' AND combatant.combatant_kind='enemy'`,
  ).length > 0;
const fighting = () => query("SELECT 1 FROM encounter WHERE status='active'").length > 0;

describe("the end of a brawl", () => {
  it("leaves a beaten person out cold where they fell, told to the player and the narrator", async () => {
    const g = await start();
    const turnId = await g.brawl("I attack Garvin");
    expect(g.fate()).toMatchObject({ bound: false, by: g.actorId, outUntil: 60 });
    expect(g.status()).toBe("alive");
    expect(g.present().map((row) => row.id)).toContain(g.garvin);
    expect(query("SELECT DISTINCT status FROM combatant WHERE combatant_kind='enemy'")).toEqual([
      { status: "defeated" },
    ]);
    expect(open((db) => fatesDuringTurn(db, turnId))).toEqual([
      expect.stringContaining("may tell the law of it"),
      "Garvin is out cold",
    ]);
    const facts = combatFacts(g.campaign.id, g.session.id, AT);
    expect(facts.map((fact) => fact.line)).toContain("Garvin is out cold, not dead.");
    const only = facts.filter((fact) => fact.lives);
    expect(proseOmitsCombatFacts("Garvin drops, dead before he lands.", only, null)).toBe(true);
    expect(proseOmitsCombatFacts("Garvin drops. He is not dead, only out.", only, null)).toBe(false);
    // Nobody hears of a killing, and the state behind it stays out of every prompt.
    expect(query("SELECT 1 FROM world_effect_commands WHERE request_json LIKE '%killing%'")).toEqual([]);
    const focus = { locationId: "ford", actorId: g.actorId };
    for (const audience of ["player", "gm"] as const) {
      const state = JSON.stringify(g.repo.getWorldStateForPrompt(OWNER, g.campaign.id, g.session.id, audience, focus));
      expect(state).toContain("Garvin is out cold");
      expect(state).not.toContain("outUntil");
    }
    expect(JSON.stringify(g.repo.getAttemptSecrets(OWNER, turnId))).not.toContain("outUntil");
  }, 60_000);

  it("is listed under what the turn changed", async () => {
    const g = await start();
    const app = buildApp({ campaignRepositoryFactory: () => g.repo, adventureAgentDependencies: g.dependencies() });
    for (let round = 0; round < 8 && (round === 0 || fighting()); round += 1) {
      const response = await app.inject({
        method: "POST",
        url: "/api/rpg/v1/adventure-turns/stream",
        payload: {
          campaignId: g.campaign.id,
          sessionId: g.session.id,
          actorId: g.actorId,
          declaration: "I attack Garvin",
          expectedRevision: g.repo.getCampaignAdministration(OWNER, g.campaign.id)!.revision,
          idempotencyKey: `round-${round}`,
        },
      });
      expect(response.statusCode, response.body).toBe(200);
    }
    const { turns } = (
      await app.inject({
        method: "GET",
        url: `/api/rpg/v1/adventure-turns/transcript?campaignId=${g.campaign.id}&sessionId=${g.session.id}`,
      })
    ).json();
    expect(turns.at(-1).changes).toContain("Garvin is out cold");
  }, 60_000);

  it("leaves an enemy whose nerve breaks at the heroes' mercy", async () => {
    const g = await start();
    g.apply([{ kind: "npc.join", npcId: g.mara }], g.actorId);
    g.dice.high = false;
    await g.act("I attack Garvin");
    stage("combatant", `UPDATE combatant SET hit_points=2 WHERE combatant_kind='enemy' AND team='enemies'`);
    await g.act("I attack Garvin");
    expect(fighting()).toBe(false);
    expect(g.fate()).toMatchObject({ bound: false, outUntil: null });
    await g.act("I tie him up", { fate: { npcId: g.garvin, does: "bind" } });
    expect(g.told()).toEqual(["Garvin is your captive"]);
  }, 60_000);

  it("is a killing when the player says so, and everybody knows it", async () => {
    const g = await start();
    await g.brawl("I kill Garvin");
    expect(g.status()).toBe("dead");
    expect(g.fate()).toBeUndefined();
    expect(query("SELECT 1 FROM world_effect_commands WHERE request_json LIKE '%killing%'")).toHaveLength(1);
  }, 60_000);

  it("kills with a shot, a crushing blow or a spell, and whatever is no person", async () => {
    const g = await start();
    await g.brawl("I attack Garvin");
    const [row] = query<{ encounterId: string; combatantId: string }>(
      "SELECT encounter_id encounterId,combatant_id combatantId FROM combatant WHERE combatant_kind='enemy'",
    );
    const fall = () =>
      open((db) => fallOf(db, { campaignId: g.campaign.id, sessionId: g.session.id, npcId: g.garvin, ...row! }).kind);
    expect(fall()).toBe("npc.fate");
    const receipts = (sql: string) => stage("combat_receipts_v27", sql);
    const felled = "json_extract(canonical_result_json,'$.resolution.outcomes[0].statusAfter')='defeated'";
    receipts(
      `UPDATE combat_receipts_v27 SET canonical_result_json=json_set(canonical_result_json,'$.resolution.outcomes[0].rangeFeet',30) WHERE ${felled}`,
    );
    expect(fall()).toBe("entity.status");
    const [{ id, original }] = query(
      `SELECT command_id id,canonical_result_json original FROM combat_receipts_v27 WHERE ${felled}`,
    ) as [{ id: string; original: string }];
    const { resolution, ...rest } = JSON.parse(original);
    const become = (result: unknown, request: unknown) => {
      stage(
        "combat_receipts_v27",
        "UPDATE combat_receipts_v27 SET canonical_result_json=? WHERE command_id=?",
        JSON.stringify(result),
        id,
      );
      stage(
        "combat_commands_v27",
        "UPDATE combat_commands_v27 SET canonical_request_json=? WHERE command_id=?",
        JSON.stringify(request),
        id,
      );
    };
    const trick = {
      ...rest,
      resolution: { ...resolution, outcomes: [] },
      stunt: { targetId: row!.combatantId, felled: true },
    };
    become(trick, { stunt: { heavy: true } });
    expect(fall()).toBe("entity.status");
    become(trick, { stunt: { heavy: false } });
    expect(fall()).toBe("npc.fate");
    // Struck down while turning away.
    become(
      {
        movement: {
          combatantId: row!.combatantId,
          reactions: [{ reactorCombatantId: "x", outcome: { statusAfter: "defeated" } }],
        },
      },
      {},
    );
    expect(fall()).toBe("npc.fate");
    stage(
      "encounter_enemy_provenance_v31",
      "UPDATE encounter_enemy_provenance_v31 SET definition_id='srd-5.1:enemy-template:wolf'",
    );
    expect(fall()).toBe("entity.status");
    stage(
      "encounter_enemy_provenance_v31",
      "UPDATE encounter_enemy_provenance_v31 SET definition_id='srd-5.1:enemy-template:bandit'",
    );
    become({ targetCombatantId: row!.combatantId, outcomes: [{ kind: "damage", applied: 9 }] }, {});
    expect(fall()).toBe("entity.status");
  }, 60_000);

  it.each([
    ["I kill him", true],
    ["I slit the guard's throat", true],
    ["I finish Garvin off", true],
    ["I fight him to the death", true],
    ["I knock him out without killing him", false],
    ["I don't want to kill him, only stop him", false],
    ["I finish my ale and hit him", false],
    ["I finish the fight", false],
    ["I use my skill", false],
    ["I punch Garvin", false],
  ])("hears whether %j means death", (text, expected) => expect(meansToKill(text)).toBe(expected));
});

describe("somebody at the heroes' mercy", () => {
  it("cannot be fought, recruited, traded with or moved, and sees nothing", async () => {
    const g = await start();
    g.lay();
    const rejected = (effect: WorldEffect) => g.apply([effect], g.actorId).rejected.length;
    expect(rejected({ kind: "encounter.start", npcId: g.garvin })).toBe(1);
    expect(rejected({ kind: "npc.move", npcId: g.garvin, locationId: null })).toBe(0);
    g.apply([{ kind: "npc.move", npcId: g.garvin, locationId: "ford" }]);
    const shift = {
      kind: "npc.attitude",
      npcId: g.garvin,
      actorId: g.actorId,
      affinity: 0,
      trust: 5,
      fear: 0,
    } as const;
    expect(rejected(shift)).toBe(1);
    expect(
      g.repo
        .listCombatInitiationCandidates(OWNER, g.campaign.id, g.session.id, g.actorId)
        .map((candidate) => candidate.id),
    ).not.toContain(g.garvin);
    await g.act("I ask the stranger to leave", {
      effectsOnSuccess: [{ kind: "npc.move", npcId: g.garvin, locationId: null }],
    });
    expect(g.present()).toHaveLength(2);
    // He is robbed in his sleep, and only Mara knows.
    await g.act("I empty his pockets", { deed: { kind: "theft", npcId: g.garvin } });
    expect([g.feeling().trust, g.feeling(g.mara).trust]).toEqual([0, -8]);
    query(
      "INSERT INTO rpg_shop_definitions_v25(shop_id,campaign_id,name,created_at) VALUES('stall',?,'Stall',?)",
      g.campaign.id,
      AT,
    );
    stage(
      "campaign_npc_shop_bindings_v57",
      `INSERT INTO campaign_npc_shop_bindings_v57(campaign_id,npc_id,shop_id${bindingColumns().names}) VALUES(?,?,'stall'${bindingColumns().values})`,
      g.campaign.id,
      g.garvin,
    );
    expect(open((db) => shopClosedReason(db, g.campaign.id, "stall", g.actorId))).toContain("no state to trade");
  }, 60_000);

  it("is offered to the ruling only while there is somebody, and never in a fight", async () => {
    const g = await start();
    const asked = () => JSON.stringify(g.calls.at(-1));
    await g.act("I hum a tune");
    expect(asked()).not.toContain("take-along");
    g.lay();
    await g.act("I hum a tune");
    expect(asked()).toContain("take-along");
    expect(asked()).toContain('\\"state\\":\\"out cold\\"');
    await g.act("I attack Mara");
    expect(asked()).not.toContain("take-along");
  }, 60_000);

  it("can be bound, roused, taken along, left behind and let go", async () => {
    const g = await start();
    g.lay();
    const settle = async (does: string, declaration: string) => {
      await g.act(declaration, { fate: { npcId: "Garvin", does } });
      return g.told();
    };
    expect(await settle("bind", "I tie Garvin up")).toEqual(["Garvin is your captive"]);
    expect(await settle("bind", "I tie Garvin up again")).toEqual([]);
    expect(await settle("wake", "I splash water on Garvin")).toEqual(["Garvin comes round"]);
    expect(g.fate()).toMatchObject({ bound: true, outUntil: null });
    // He remembers who did it.
    expect(g.feeling()).toEqual({ trust: -8, fear: 10 });
    expect(await settle("take-along", "I drag Garvin with me")).toEqual(["Garvin is taken along"]);
    const [journey] = g.apply([{ kind: "party.travel", destination: "The Old Barn", near: true }], g.actorId).applied;
    if (journey) {
      expect(journey.summary).toMatch(/Garvin/);
      const here = query<{ id: string }>("SELECT location_id id FROM campaign_actor_locations_v28")[0]!.id;
      expect(g.present().find((row) => row.id === g.garvin)!.at).toBe(here);
    }
    expect(await settle("bind", "I tie Garvin to a post here")).toEqual(["Garvin is left here, tied up"]);
    expect(g.fate()!.along).toBeNull();
    const before = g.feeling().trust;
    expect((await settle("release", "I cut Garvin loose"))[0]).toBe("Garvin goes free");
    expect(g.fate()).toBeUndefined();
    expect(g.feeling().trust).toBe(before + 8);
    // It leaves something that may come back later.
    const [row] = query<{ json: string }>(
      "SELECT result_json json FROM turn_attempt_executions ORDER BY rowid DESC LIMIT 1",
    );
    expect(JSON.parse(row!.json).result.mark).toBeTruthy();
    expect(g.repo.isNpcAvailable(g.campaign.id, g.garvin)).toBe(true);
  }, 60_000);

  it("is killed in front of witnesses when finished off, in words or by the ruling, and never fought", async () => {
    const g = await start();
    g.lay();
    await g.act("I kill Garvin while he lies there", {
      deed: { kind: "violence", npcId: g.garvin },
      stunt: { target: "Garvin", does: "hurt", touch: true, heavy: false },
    });
    expect(fighting()).toBe(false);
    expect(g.status()).toBe("dead");
    expect(g.fate()).toBeUndefined();
    expect(g.feeling(g.mara).trust).toBe(-12);

    g.lay(g.mara);
    await g.act("I do what has to be done", { fate: { npcId: g.mara, does: "finish" } });
    expect(g.status(g.mara)).toBe("dead");
  }, 60_000);

  it("is only handled roughly when struck without meaning to kill", async () => {
    const g = await start();
    g.lay();
    await g.act("I attack Garvin", { deed: { kind: "violence", npcId: "Garvin" } });
    expect(fighting()).toBe(false);
    expect(query("SELECT 1 FROM encounter")).toEqual([]);
    expect(g.fate()).toBeDefined();
    expect(g.feeling(g.mara).trust).toBe(-8);
  }, 60_000);

  it("changes nothing when the act fails", async () => {
    const g = await start();
    g.lay();
    g.dice.high = false;
    await g.act("I tie Garvin up", {
      kind: "check",
      check: { ...SURE, difficulty: "nearly-impossible" },
      fate: { npcId: g.garvin, does: "bind" },
    });
    expect(g.fate()).toMatchObject({ bound: false });
  }, 60_000);

  it("is made a captive by a won roll that overpowers them, and by nothing less", async () => {
    const g = await start();
    const captured = { kind: "entity.status", entityKind: "npc", entityId: g.garvin, status: "captured" };
    await g.act("I bind Garvin", { effectsOnSuccess: [captured] });
    expect(g.fate()).toBeUndefined();
    await g.act("I wrestle Garvin down", { kind: "check", check: SURE, effectsOnSuccess: [captured] });
    expect(g.told()).toContain("Garvin is your captive");
    expect(g.status()).toBe("alive");
    expect(g.present()).toHaveLength(2);
    // The game master's own word still takes somebody out of the story.
    g.apply([captured as WorldEffect]);
    expect([g.status(), g.fate(), g.present().length]).toEqual(["captured", undefined, 1]);
  }, 60_000);

  it("may have given up, can then be bound or let go, and fights again when attacked", async () => {
    const g = await start();
    g.apply([{ kind: "npc.fate", npcId: g.garvin, does: "yield" }]);
    await g.act("I bind Garvin", { fate: { npcId: g.garvin, does: "bind" } });
    expect(g.fate()).toMatchObject({ bound: true });
    await g.act("I let Garvin go", { fate: { npcId: g.garvin, does: "release" } });
    expect(g.fate()).toBeUndefined();
    g.apply([{ kind: "npc.fate", npcId: g.garvin, does: "yield" }]);
    g.dice.high = false;
    await g.act("I attack Garvin");
    expect(fighting()).toBe(true);
    expect(g.fate()).toBeUndefined();
    const { encounterId } = query<{ encounterId: string }>("SELECT encounter_id encounterId FROM encounter")[0]!;
    const yielding = (text: string) => open((db) => yieldingIn(db, g.campaign.id, encounterId, text));
    expect(yielding("I tell him to throw his knife down")).toEqual([g.garvin]);
    expect(yielding("I surrender")).toEqual([]);
    // Talking him into giving up ends the fight and leaves him at the hero's mercy.
    g.dice.high = true;
    await g.act("I tell Garvin to throw down his knife", {
      kind: "check",
      check: { ...SURE, ability: "charisma", skill: "intimidation" },
      effectsOnSuccess: [{ kind: "encounter.end", reason: "surrender" }],
    });
    expect(fighting()).toBe(false);
    expect(g.fate()).toMatchObject({ bound: false, outUntil: null });
  }, 60_000);
});

describe("time", () => {
  it("wakes them after an hour in front of the heroes, still beaten", async () => {
    const g = await start();
    g.lay();
    expect(g.wait(59)).toEqual(["59 minutes pass"]);
    expect(g.wait(1)).toContain("Garvin comes round");
    expect(g.fate()).toMatchObject({ outUntil: null, bound: false });
    expect(g.feeling()).toEqual({ trust: -8, fear: 10 });
    // Once only.
    expect(g.wait(120)).toEqual(["120 minutes pass"]);
    expect(g.feeling().fear).toBe(10);
  }, 60_000);

  it("frees whoever was left behind, out of sight, but not a captive", async () => {
    const g = await start();
    g.lay();
    g.lay(g.mara);
    g.apply([{ kind: "npc.fate", npcId: g.mara, does: "bind" }]);
    g.leave();
    expect(g.wait(60)).toEqual(["60 minutes pass"]);
    expect(g.fate()).toBeUndefined();
    expect(g.feeling()).toEqual({ trust: -8, fear: 10 });
    expect(g.fate(g.mara)).toMatchObject({ bound: true, outUntil: null });
    const value = () =>
      query<{ value: string; visibility: string }>(
        "SELECT value_text value,visibility FROM world_facts WHERE predicate='fate' AND subject_id=? AND superseded_at IS NULL",
        g.garvin,
      )[0]!;
    expect(value()).toMatchObject({ visibility: "gm" });
    expect(value().value).toContain("beaten by Hero");
  }, 60_000);
});

describe("everything else", () => {
  it("holds a plan while its owner is held, and ends it only with them", async () => {
    const g = await start();
    const step = (sign: string) => ({ does: "Digs", sign, locationId: null });
    g.apply([{ kind: "plan.create", npcId: g.garvin, aim: "Dig a tunnel", steps: [step("Mud."), step("More mud.")] }]);
    const plans = () =>
      query("SELECT 1 FROM world_facts WHERE predicate LIKE 'plan-%' AND superseded_at IS NULL").length;
    g.lay();
    expect(plans()).toBe(1);
    const planId = query<{ id: string }>("SELECT predicate id FROM world_facts WHERE predicate LIKE 'plan-%'")[0]!.id;
    expect(g.apply([{ kind: "plan.change", planId, change: "advance" }]).rejected).toHaveLength(1);
    expect(open((db) => duePlan(db, g.campaign.id, g.session.id))).toBeNull();
    g.apply([{ kind: "npc.fate", npcId: g.garvin, does: "release" }]);
    expect(g.apply([{ kind: "plan.change", planId, change: "advance" }]).rejected).toEqual([]);
    g.apply([{ kind: "entity.status", entityKind: "npc", entityId: g.garvin, status: "dead" }]);
    expect(plans()).toBe(0);
  }, 60_000);

  it("leaves assisted campaigns as they were", async () => {
    const g = await start("assisted");
    expect(
      g.apply([{ kind: "npc.fate", npcId: g.garvin, does: "lay-low", byActorId: g.actorId }]).rejected,
    ).toHaveLength(1);
    g.apply([{ kind: "entity.status", entityKind: "npc", entityId: g.garvin, status: "captured" }]);
    expect([g.status(), g.fate(), g.present().length]).toEqual(["captured", undefined, 1]);
  }, 60_000);

  it("reads the ruling's answer leniently and never takes a fate from an effect list", () => {
    const parse = (fate: unknown) =>
      parseAttemptRuling(
        call("submit_attempt_ruling", {
          kind: "automatic",
          summary: "You act.",
          reason: "",
          check: null,
          effectsOnSuccess: [{ kind: "npc.fate", npcId: "x", does: "lay-low" }],
          effectsOnFailure: [],
          fate,
        }),
      )!;
    expect(parse({ npcId: "Old Garvin", does: "bind" }).fate).toEqual({ npcId: "old-garvin", does: "bind" });
    for (const bad of [undefined, "bind", { npcId: "x", does: "eat" }]) expect(parse(bad).fate).toBeNull();
    expect(parse(null).effectsOnSuccess).toEqual([]);
    // A fate for somebody who is free is nothing at all.
    const free = parse({ npcId: "Garvin", does: "finish" });
    expect(fitFate(free, "I kill him", [{ id: "npc:g", name: "Garvin" }], new Map()).fate).toBeNull();
    const held = new Map([["npc:g", { sessionId: "s", outUntil: null, bound: true, along: null, by: null }]]);
    const said = { ...parse({ npcId: "Garvin", does: "release" }), kind: "conversation" as const };
    expect(fitFate(said, "Off you go", [{ id: "npc:g", name: "Garvin" }], held)).toMatchObject({
      kind: "automatic",
      deed: { kind: "kindness", npcId: "npc:g" },
      fate: { npcId: "npc:g", does: "release" },
    });
  });

  it("hands somebody over to the law only when they are at the heroes' mercy", async () => {
    const g = await start();
    g.lay();
    const captured: string[] = [];
    const hand = (npcId: string) =>
      open((db) =>
        surrenderToLaw(
          {
            db,
            campaignId: g.campaign.id,
            nameOf: () => ({ name: "Garvin", hidden: false }),
            capture: (id: string) => captured.push(id),
            reject: (reason: string) => {
              throw new Error(reason);
            },
          } as unknown as FateScope,
          npcId,
        ),
      );
    expect(hand(g.garvin)).toBe("Garvin is handed over to the law");
    expect(() => hand(g.mara)).toThrow("mercy");
    expect(captured).toEqual([g.garvin]);
  }, 60_000);

  it("is taken back by a rewind", async () => {
    const game = new LongrunGame();
    await game.start();
    await game.play("I look about", { tag: "x", ruling: { kind: "automatic", summary: "Done." } });
    const { campaignId, sessionId, actorId } = game;
    const npcId = query<{ id: string }>("SELECT npc_id id FROM campaign_npc_presence_v43 WHERE state='present'")[0]!.id;
    const apply = (does: "lay-low" | "bind") =>
      createRepository().applyWorldEffects(OWNER, {
        campaignId,
        sessionId,
        actorId: null,
        origin: "gm",
        sourceId: "test",
        idempotencyKey: randomUUID(),
        effects: [{ kind: "npc.fate", npcId, does, byActorId: actorId }],
      }).rejected;
    const fate = () => open((db) => fatesOf(db, campaignId).get(npcId));
    const checkpoint = async (label: string) => {
      const timeline = query<{ id: string; revision: number }>(
        `SELECT timeline.id,timeline.revision FROM campaigns campaign JOIN campaign_timelines timeline
          ON timeline.id=campaign.active_timeline_id`,
      )[0]!;
      const made = await game.http("POST", `/api/rpg/v1/campaigns/${campaignId}/checkpoints`, {
        timelineId: timeline.id,
        timelineRevision: timeline.revision,
        label,
        expectedRevision: game.revision(),
        idempotencyKey: randomUUID(),
      });
      expect(made.statusCode, made.body).toBe(201);
      return made.json().checkpoint.id as string;
    };
    const restore = async (checkpointId: string) => {
      const back = await game.http("POST", `/api/rpg/v1/campaigns/${campaignId}/checkpoint-restores`, {
        checkpointId,
        expectedRevision: game.revision(),
        idempotencyKey: randomUUID(),
      });
      expect(back.statusCode, back.body).toBeLessThan(300);
    };
    const before = await checkpoint("before");
    expect(apply("lay-low")).toEqual([]);
    expect(fate()).toBeDefined();
    await restore(before);
    expect(fate()).toBeUndefined();
    await game.app.close();
  }, 120_000);
});

/** The shop binding's remaining columns, filled with whatever the schema accepts unguarded. */
function bindingColumns() {
  const extra = query<{ name: string; type: string; notnull: number }>(
    "SELECT name,type,\"notnull\" FROM pragma_table_info('campaign_npc_shop_bindings_v57')",
  ).filter((column) => !["campaign_id", "npc_id", "shop_id"].includes(column.name) && column.notnull);
  return {
    names: extra.map((column) => `,${column.name}`).join(""),
    values: extra.map((column) => (column.type === "INTEGER" ? ",0" : `,'${AT}'`)).join(""),
  };
}
