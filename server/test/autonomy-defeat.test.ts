/** A lost fight leads somewhere: robbed, held, carried off, found or left, and every one of them can be answered. */
import { randomUUID } from "node:crypto";
import path from "node:path";
import DatabaseDriver from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CHARACTER_BUILDER_STANDARD_ARRAY,
  SRD_5_1_CHARACTER_BUILDER_ATTRIBUTE_IDS,
  type WorldEffect,
} from "@velvet/contracts";
import { orchestrateAdventureTurn, type AdventureAgentDependencies } from "../src/agent/adventureOrchestrator.js";
import { parseAttemptRuling } from "../src/autonomy/attemptResolver.js";
import { advanceCombat } from "../src/autonomy/autopilot.js";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { letDefeatCatchUp } from "../src/autonomy/defeatAnswers.js";
import { defaultHarnessSettings, defaultProviderSettings } from "../src/defaults.js";
import type { ProviderCompletionInput } from "../src/provider/index.js";
import { closeRepo, createRepository, SRD_5_1_STARTER_CATALOG } from "../src/repo/index.js";
import { actorPurse } from "../src/repo/worldState/actorPurse.js";
import { dueChoice } from "../src/repo/worldState/earlierChoices.js";
import { dmFixture } from "./fixtures/dmCampaign.js";
import { LongrunGame, call } from "./fixtures/longrunCampaign.js";
import { skirmish, releaseSkirmishes } from "./fixtures/skirmish.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();
releaseSkirmishes();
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
const story = () => facts("party-defeated")[0]?.value;
const health = (actorId: string) =>
  query<{ current: number; max: number }>(
    "SELECT current,max FROM rpg_actor_resources WHERE actor_id=? AND name='health'",
    actorId,
  )[0]!;
const coins = (actorId: string) => {
  const [row] = query<{ campaign: string }>("SELECT campaign_id campaign FROM campaign_actors WHERE id=?", actorId);
  return open((db) => actorPurse(db, row!.campaign, actorId)!.balance);
};
const carries = (actorId: string, name: string) =>
  query<{ n: number }>(
    `SELECT coalesce(sum(entry.quantity),0) n FROM rpg_inventory_entries_v25 entry JOIN rpg_catalog_definitions definition
      ON definition.pack_id=entry.item_pack_id AND definition.pack_version=entry.item_pack_version
      AND definition.kind='item' AND definition.definition_id=entry.item_definition_id
    WHERE entry.actor_id=? AND json_extract(definition.definition_json,'$.name')=?`,
    actorId,
    name,
  )[0]!.n;
const minutes = () => query<{ n: number }>("SELECT elapsed_minutes n FROM world_expeditions_v60")[0]?.n ?? 0;
const downed = (actorId: string) => {
  stage(
    "combatant",
    "UPDATE combatant SET hit_points=0,status='unconscious' WHERE actor_id=? AND encounter_id IN (SELECT encounter_id FROM encounter WHERE status='active')",
    actorId,
  );
  query("UPDATE rpg_actor_resources SET current=0 WHERE actor_id=? AND name='health'", actorId);
};

const SURE = { ability: "charisma", skill: "persuasion", difficulty: "very-easy", mode: "normal" };
const HOPELESS = { ...SURE, difficulty: "nearly-impossible" };

/** The ford, with a road to the mill; Garvin and Mara stand at the ford. */
async function start(level: "autopilot" | "assisted" = "autopilot") {
  const f = await dmFixture(true, { rng: { integer: (_min, max) => max - 1 } });
  if (level === "autopilot")
    f.repo.setCampaignAutonomy(OWNER, f.campaign.id, { level, maxBeatsPerTurn: 0, expectedRevision: 0 });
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
  const garvin = person("Garvin");
  const mara = person("Mara");
  for (const place of ["ford", "mill"])
    stage(
      "campaign_locations_v28",
      "INSERT INTO campaign_locations_v28 VALUES(?,?,NULL,?,'','public',?)",
      place,
      f.campaign.id,
      `The ${place[0]!.toUpperCase()}${place.slice(1)}`,
      AT,
    );
  for (const [from, to] of [
    ["ford", "mill"],
    ["mill", "ford"],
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
  const place = (actorId: string) =>
    query(
      "INSERT INTO campaign_actor_locations_v28 VALUES(?,?,'ford',?,0,?)",
      f.campaign.id,
      actorId,
      f.session.id,
      AT,
    );
  place(f.actorId);
  stage(
    "rpg_currency_references_v25",
    `INSERT INTO rpg_currency_references_v25 SELECT ?,'GP',pack_id,pack_version,kind,definition_id
    FROM rpg_catalog_definitions WHERE kind='currency' AND definition_id='srd-5.1:currency:gp' LIMIT 1`,
    f.campaign.id,
  );
  const apply = (effects: WorldEffect[], origin: "gm" | "director" = "gm", actorId = f.actorId) =>
    f.repo.applyWorldEffects(OWNER, {
      campaignId: f.campaign.id,
      sessionId: f.session.id,
      actorId,
      origin,
      sourceId: "test",
      idempotencyKey: randomUUID(),
      effects,
    });
  const here = (npcId: string) => apply([{ kind: "npc.move", npcId, locationId: "ford" }]);
  const likes = (npcId: string, trust: number) =>
    apply([{ kind: "npc.attitude", npcId, actorId: f.actorId, affinity: 0, trust, fear: 0 }]);
  const calls: ProviderCompletionInput[] = [];
  let turns = 0;
  let last = "";
  const act = async (declaration: string, patch: Record<string, unknown> = {}, actorId = f.actorId) => {
    const dependencies: AdventureAgentDependencies = {
      complete: async (input) => {
        calls.push(input);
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
    };
    f.advance();
    const created = f.repo.createAdventureTurn(OWNER, {
      campaignId: f.campaign.id,
      timelineId: f.campaign.activeTimelineId,
      sessionId: f.session.id,
      actorId,
      declaration,
      expectedCampaignRevision: f.repo.getCampaignAdministration(OWNER, f.campaign.id)!.revision,
      idempotencyKey: `turn-${++turns}`,
    });
    last = created.turnId;
    const result = await orchestrateAdventureTurn(f.repo, last, dependencies);
    stage(
      "adventure_turns",
      "UPDATE adventure_turns SET state='completed',narration_status='completed',updated_at=? WHERE id=?",
      f.options.clock.now().toISOString(),
      last,
    );
    return result;
  };
  const told = (): string => {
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
    ].join(". ");
  };
  /** A fight with this person, or these creatures, that the hero loses. */
  const lose = (foe: { npcId: string } | { template: string }) => {
    if ("npcId" in foe) apply([{ kind: "encounter.start", npcId: foe.npcId }]);
    else {
      const template = SRD_5_1_STARTER_CATALOG.definitions.find(
        (d) => d.reference.definitionId === `srd-5.1:enemy-template:${foe.template}`,
      )!.reference as never;
      const made = f.repo.createEncounter(OWNER, f.campaign.id, {
        sessionId: f.session.id,
        name: "Ambush",
        combatants: [
          { kind: "actor", actorId: f.actorId, team: "allies" },
          { kind: "enemy", template, team: "enemies" },
        ],
        idempotencyKey: randomUUID(),
      }).encounter;
      f.repo.startEncounter(OWNER, made.encounterId, { expectedRevision: 1, idempotencyKey: randomUUID() });
    }
    downed(f.actorId);
    advanceCombat(f.repo, f.campaign.id, f.session.id, f.actorId);
  };
  const catchUp = () => letDefeatCatchUp(f.repo, f.campaign.id, f.session.id, randomUUID());
  const goTo = (at: string) =>
    stage("campaign_actor_locations_v28", "UPDATE campaign_actor_locations_v28 SET location_id=?", at);
  /** A purse of thirty, a torch in the pack. */
  const provision = () => {
    expect(
      apply([
        { kind: "money.gain", amount: 30 },
        { kind: "item.gain", label: "torch", quantity: 1 },
      ]).rejected,
    ).toEqual([]);
  };
  /** Somebody else's hero, standing at the ford too. */
  const friend = () => {
    const persona = f.repo.createCharacter({
      name: "Bren",
      age: 30,
      archetype: "Warden",
      boundaries: "",
      fictionalConfirmed: true,
    });
    const definitions = SRD_5_1_STARTER_CATALOG.definitions;
    const draft = f.repo.createCharacterDraft(OWNER, f.campaign.id, {
      personaId: persona.id,
      controllerPrincipalId: OWNER,
      durability: "durable",
      allocation: {
        method: "standard-array",
        scores: Object.fromEntries(
          SRD_5_1_CHARACTER_BUILDER_ATTRIBUTE_IDS.map((key, i) => [key, CHARACTER_BUILDER_STANDARD_ARRAY[i]]),
        ) as never,
      },
      idempotencyKey: "bren",
    });
    const selected = f.repo.updateCharacterDraft(OWNER, draft.draft.id, {
      expectedRevision: 0,
      idempotencyKey: "bren-select",
      selections: {
        race: definitions.find((d) => d.reference.kind === "race")!.reference,
        background: definitions.find((d) => d.reference.kind === "background")!.reference,
        class: definitions.find((d) => d.reference.kind === "class")!.reference,
        starterGrant: "kit",
      },
    } as never);
    const actorId = f.repo.finalizeCharacterDraft(OWNER, draft.draft.id, {
      expectedRevision: selected.draft.revision,
      idempotencyKey: "bren-final",
    }).receipt.actorId;
    query("INSERT INTO session_characters VALUES(?,?,1)", f.session.id, persona.id);
    place(actorId);
    return actorId;
  };
  here(garvin);
  return {
    ...f,
    garvin,
    mara,
    apply,
    here,
    likes,
    act,
    told,
    lose,
    catchUp,
    goTo,
    provision,
    friend,
    calls,
  };
}
const answer = (does: string, patch: Record<string, unknown> = {}) => ({ captor: { answer: does }, ...patch });
const check = (spec: typeof SURE) => ({ kind: "check", check: spec });

describe("losing to somebody with no quarrel", () => {
  it("is a robbery, once: some coins and one cheap thing, and beating the robber wins them back", async () => {
    const g = await start();
    g.provision();
    const before = minutes();
    g.lose({ npcId: g.garvin });
    expect(story()).toBe("The party was defeated by Garvin and robbed of Hero's 10 gp and Torch");
    expect([coins(g.actorId), carries(g.actorId, "Torch"), health(g.actorId).current]).toEqual([20, 0, 1]);
    expect(minutes() - before).toBe(480);
    expect(facts("lost-to-%").map((fact) => fact.value)).toEqual(["Garvin has 10 gp and Torch"]);
    advanceCombat(g.repo, g.campaign.id, g.session.id, g.actorId);
    g.catchUp();
    expect(coins(g.actorId)).toBe(20);

    g.apply([{ kind: "npc.fate", npcId: g.garvin, does: "lay-low", byActorId: g.actorId }]);
    g.catchUp();
    expect([coins(g.actorId), carries(g.actorId, "Torch")]).toEqual([30, 1]);
    expect(facts("lost-to-%")).toEqual([]);
    expect(facts("kept-%")).toEqual([]);
  }, 60_000);

  it("can be talked back, and a failed try changes nothing", async () => {
    const g = await start();
    g.provision();
    g.lose({ npcId: g.garvin });
    await g.act("I ask Garvin for my things", answer("reclaim", check(HOPELESS)));
    expect(coins(g.actorId)).toBe(20);
    expect(JSON.stringify(g.calls.at(-1)!.tools)).toContain('"reclaim"');
    await g.act("I talk Garvin round", answer("bargain", check(SURE)));
    expect(g.told()).toContain("Hero gets back 10 gp and Torch");
    expect([coins(g.actorId), carries(g.actorId, "Torch")]).toEqual([30, 1]);
  }, 60_000);

  it("never takes the last coins, and a poor hero is simply left there", async () => {
    const g = await start();
    g.apply([{ kind: "money.gain", amount: 5 }]);
    g.lose({ npcId: g.garvin });
    expect(coins(g.actorId)).toBe(5);
    expect(story()).not.toMatch(/ gp/);
  }, 60_000);
});

describe("losing to somebody with a grudge", () => {
  async function captured() {
    const g = await start();
    g.provision();
    g.likes(g.garvin, -20);
    g.lose({ npcId: g.garvin });
    return g;
  }

  it("is captivity, with the spare things kept there and the price named", async () => {
    const g = await captured();
    expect(story()).toBe(
      "The party was defeated by Garvin and comes round at The Ford as their captive; Garvin wants an apology or 10 gp",
    );
    expect(facts("held-captive")[0]!.value).toBe("by Garvin at The Ford, who wants an apology, or 10 gp");
    expect([coins(g.actorId), carries(g.actorId, "Torch"), health(g.actorId).current]).toEqual([30, 0, 1]);
    expect(facts("lost-to-%")[0]!.value).toContain("Torch");
    await g.act("I look for a way out", answer("escape", check(HOPELESS)));
    const offered = g.calls.at(-1)!;
    expect(JSON.stringify(offered.tools)).toContain('"escape"');
    // The bookkeeping stays the server's.
    expect(JSON.stringify(offered.messages)).not.toMatch(/"since|kept-/);
    const state = g.repo.getWorldStateForPrompt(OWNER, g.campaign.id, g.session.id, "gm", {
      locationId: "ford",
      actorId: g.actorId,
    });
    expect(JSON.stringify(state)).not.toMatch(/"since|kept-|defeat-mark/);
  }, 60_000);

  it("ends with three failed days, poorer but with the things back", async () => {
    const g = await captured();
    await g.act("I try the door", answer("escape", check(HOPELESS)));
    expect(g.told()).toContain("still held, and a day is lost");
    await g.act("I plead", answer("bargain", check(HOPELESS)));
    expect(facts("captivity")).toHaveLength(1);
    await g.act("I try the window", answer("escape", check(HOPELESS)));
    expect(g.told()).toContain("Garvin tires of keeping Hero and lets them go, 10 gp poorer");
    expect([facts("captivity"), facts("held-captive")]).toEqual([[], []]);
    expect([coins(g.actorId), carries(g.actorId, "Torch")]).toEqual([20, 1]);
  }, 60_000);

  it("ends by paying, unless the purse is short", async () => {
    const g = await captured();
    g.apply([{ kind: "money.pay", amount: 25 }]);
    await g.act("I offer the money", answer("pay"));
    expect(facts("captivity")).toHaveLength(1);
    g.apply([{ kind: "money.gain", amount: 25 }]);
    await g.act("I pay Garvin", answer("pay", { effectsOnSuccess: [{ kind: "money.pay", amount: 10 }] }));
    expect(facts("captivity")).toEqual([]);
    expect([coins(g.actorId), carries(g.actorId, "Torch")]).toEqual([20, 1]);
  }, 60_000);

  it("can be slipped, leaving the things behind to come back for", async () => {
    const g = await captured();
    await g.act("I slip out", answer("escape", check(SURE)));
    expect(g.told()).toContain("Hero is free");
    expect([facts("captivity"), carries(g.actorId, "Torch")]).toEqual([[], 0]);
    await g.act("I creep back for my torch", answer("reclaim", check(SURE)));
    expect(carries(g.actorId, "Torch")).toBe(1);
  }, 60_000);

  it("turns walking out into an escape, and never holds a hero who is gone anyway", async () => {
    const g = await captured();
    await g.act("I stroll out past him", { effectsOnSuccess: [{ kind: "party.travel", destination: "mill" }] });
    expect(JSON.stringify(query("SELECT * FROM turn_attempt_executions ORDER BY rowid DESC")[0])).toContain("escape");
    g.goTo("mill");
    g.catchUp();
    expect(facts("captivity")).toEqual([]);
  }, 60_000);

  it("ends when the captor is beaten", async () => {
    const g = await captured();
    g.apply([{ kind: "entity.status", entityKind: "npc", entityId: g.garvin, status: "dead" }]);
    g.catchUp();
    expect([facts("captivity"), carries(g.actorId, "Torch")]).toEqual([[], 1]);
  }, 60_000);

  it("can be ended by a friend", async () => {
    const g = await captured();
    const bren = g.friend();
    await g.act("I talk Garvin into letting Hero go", answer("bargain", check(SURE)), bren);
    expect(facts("captivity")).toEqual([]);
    expect(carries(g.actorId, "Torch")).toBe(1);
  }, 60_000);

  it("comes of striking first, however little was thought of the hero before", async () => {
    const g = await start();
    g.apply([{ kind: "money.gain", amount: 30 }]);
    await g.act("I shove Garvin", { deed: { kind: "violence", npcId: g.garvin } });
    advanceCombat(g.repo, g.campaign.id, g.session.id, g.actorId);
    downed(g.actorId);
    advanceCombat(g.repo, g.campaign.id, g.session.id, g.actorId);
    expect(facts("held-captive")).toHaveLength(1);
  }, 60_000);
});

describe("other ways a fight is lost", () => {
  it("has a companion who still stands carry the hero off, with nothing taken", async () => {
    const g = await start();
    g.provision();
    g.here(g.mara);
    g.likes(g.mara, 20);
    expect(g.apply([{ kind: "npc.join", npcId: g.mara }]).rejected).toEqual([]);
    g.apply([{ kind: "encounter.start", npcId: g.garvin }]);
    // Mara held back, or came late: she is not among the fallen.
    stage("combatant", "UPDATE combatant SET status='fled' WHERE team='allies' AND actor_id IS NULL");
    downed(g.actorId);
    advanceCombat(g.repo, g.campaign.id, g.session.id, g.actorId);
    expect(story()).toBe("The party was defeated by Garvin, but Mara carried them off to The Mill");
    expect([coins(g.actorId), carries(g.actorId, "Torch")]).toEqual([30, 1]);
    expect(health(g.actorId).current).toBe(Math.ceil(health(g.actorId).max / 4));
  }, 60_000);

  it("leaves a beast's victim to somebody friendly there, who is owed for it", async () => {
    const g = await start();
    g.here(g.mara);
    g.likes(g.mara, 10);
    g.apply([{ kind: "npc.move", npcId: g.garvin, locationId: "mill" }]);
    g.lose({ template: "wolf" });
    expect(story()).toBe(
      "The party was defeated by Wolf and left for dead, until Mara found them; they owe Mara a favour",
    );
    expect(health(g.actorId).current).toBe(Math.ceil(health(g.actorId).max / 4));
  }, 60_000);

  it("leaves them for dead with nobody about, and brings it up again later", async () => {
    const g = await start();
    g.apply([{ kind: "npc.move", npcId: g.garvin, locationId: "mill" }]);
    g.provision();
    await g.act("I look about");
    g.lose({ template: "wolf" });
    expect(story()).toBe("The party was defeated by Wolf and left for dead");
    expect([coins(g.actorId), health(g.actorId).current]).toEqual([30, 1]);
    for (let turn = 0; turn < 6; turn += 1) await g.act(`I kick a stone ${turn}`);
    expect(open((db) => dueChoice(db, g.campaign.id, g.session.id))?.text).toBe("Wolf beat you and left you for dead.");
  }, 60_000);

  it("wakes a hero who fell in a fight their friend won", async () => {
    const f = await start();
    f.friend();
    f.here(f.garvin);
    f.apply([{ kind: "encounter.start", npcId: f.garvin }]);
    downed(f.actorId);
    stage("combatant", "UPDATE combatant SET hit_points=0,status='defeated' WHERE team='enemies'");
    advanceCombat(f.repo, f.campaign.id, f.session.id, f.actorId);
    expect(query("SELECT 1 FROM encounter WHERE status='active'")).toEqual([]);
    expect(story()).toBeUndefined();
    expect(health(f.actorId).current).toBe(1);
  });

  it("is decided once for two heroes, and each loses only their own", async () => {
    const s = skirmish(["wolf"]);
    for (const [index] of s.actors.entries()) s.set(s.hero(index).combatant_id, 0, "unconscious");
    advanceCombat(s.repo, s.campaign.id, s.room);
    expect(facts("party-defeated")).toHaveLength(1);
    expect(s.actors.map((id) => health(id).current)).toEqual([1, 1]);
  }, 60_000);

  it("is left to the game master in an assisted campaign", async () => {
    const g = await start("assisted");
    const { applied, rejected } = g.apply([{ kind: "defeat.change", does: "report" }]);
    expect([applied, rejected.length]).toEqual([[], 1]);
    g.lose({ npcId: g.garvin });
    expect(facts("party-%")).toEqual([]);
    expect(health(g.actorId).current).toBe(0);
  }, 60_000);

  it("is never a ruling's or the director's to declare, nor its records to write", async () => {
    const ruling = parseAttemptRuling(
      call("submit_attempt_ruling", {
        kind: "automatic",
        summary: "You act",
        reason: "",
        check: null,
        effectsOnSuccess: [{ kind: "defeat.change", does: "escape" }],
        effectsOnFailure: [],
      }),
    );
    expect(ruling?.effectsOnSuccess).toEqual([]);
    const g = await start();
    const { rejected } = g.apply(
      [
        { kind: "defeat.change", does: "report" },
        {
          kind: "fact.set",
          subjectKind: "actor",
          subjectId: g.actorId,
          predicate: "held-captive",
          value: "by nobody",
          visibility: "public",
          significance: "minor",
        },
      ],
      "director",
    );
    expect(rejected).toHaveLength(2);
  }, 60_000);

  it("is taken back by a rewind", async () => {
    const game = new LongrunGame();
    await game.start();
    await game.play("I look about", { tag: "x", ruling: { kind: "automatic", summary: "Done." } });
    const { campaignId, sessionId, actorId } = game;
    const repo = createRepository();
    const voss = query<{ id: string }>("SELECT npc_id id FROM campaign_npcs_v28 WHERE public_name='Rennick Voss'")[0]!
      .id;
    const locationId = query<{ id: string }>(
      "SELECT location_id id FROM campaign_actor_locations_v28 WHERE actor_id=?",
      actorId,
    )[0]!.id;
    const apply = (effects: WorldEffect[]) =>
      repo.applyWorldEffects(OWNER, {
        campaignId,
        sessionId,
        actorId,
        origin: "gm",
        sourceId: "test",
        idempotencyKey: randomUUID(),
        effects,
      });
    apply([
      { kind: "npc.move", npcId: voss, locationId },
      { kind: "npc.attitude", npcId: voss, actorId, affinity: 0, trust: -20, fear: 0 },
    ]);
    const timeline = query<{ id: string; revision: number }>(
      `SELECT timeline.id,timeline.revision FROM campaigns campaign JOIN campaign_timelines timeline
        ON timeline.id=campaign.active_timeline_id`,
    )[0]!;
    const made = await game.http("POST", `/api/rpg/v1/campaigns/${campaignId}/checkpoints`, {
      timelineId: timeline.id,
      timelineRevision: timeline.revision,
      label: "before",
      expectedRevision: game.revision(),
      idempotencyKey: randomUUID(),
    });
    expect(made.statusCode, made.body).toBe(201);
    apply([{ kind: "encounter.start", npcId: voss }]);
    // The quick adventure's party is two heroes, and both of them fall.
    const party = query<{ id: string }>("SELECT actor_id id FROM campaign_actor_locations_v28").map((row) => row.id);
    party.forEach(downed);
    advanceCombat(repo, campaignId, sessionId, actorId);
    expect(facts("held-captive")).toHaveLength(party.length);
    expect(facts("party-defeated")).toHaveLength(1);
    const back = await game.http("POST", `/api/rpg/v1/campaigns/${campaignId}/checkpoint-restores`, {
      checkpointId: made.json().checkpoint.id,
      expectedRevision: game.revision(),
      idempotencyKey: randomUUID(),
    });
    expect(back.statusCode, back.body).toBeLessThan(300);
    expect([facts("held-captive"), facts("captivity"), facts("party-defeated")]).toEqual([[], [], []]);
  }, 90_000);
});
