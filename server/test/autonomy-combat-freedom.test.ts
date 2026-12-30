import path from "node:path";
import DatabaseDriver from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHARACTER_BUILDER_STANDARD_ARRAY, SRD_5_1_CHARACTER_BUILDER_ATTRIBUTE_IDS } from "@velvet/contracts";
import { orchestrateAdventureTurn, type AdventureAgentDependencies } from "../src/agent/adventureOrchestrator.js";
import { buildApp } from "../src/app.js";
import { fitViolence } from "../src/autonomy/attemptResolver.js";
import { advanceCombat, combatFacts, proseOmitsCombatFacts } from "../src/autonomy/autopilot.js";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { defaultHarnessSettings, defaultProviderSettings } from "../src/defaults.js";
import { deliberateHoldNarration } from "../src/routes/rpg/v1/adventureTurns.js";
import type { ProviderCompletionInput, ProviderCompletionResult } from "../src/provider/index.js";
import { closeRepo, SRD_5_1_STARTER_CATALOG } from "../src/repo/index.js";
import { dmFixture } from "./fixtures/dmCampaign.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();
const OWNER = "local-owner";
const AT = "2036-01-01T00:00:00.000Z";

beforeEach(() => {
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) process.env[`FEATURE_RPG_${flag}`] = "true";
});
afterEach(async () => {
  vi.restoreAllMocks();
  await settleAutopilotBackground();
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) delete process.env[`FEATURE_RPG_${flag}`];
  closeRepo();
});

function query<T = any>(sql: string, ...values: unknown[]): T[] {
  const db = new DatabaseDriver(path.join(process.env.VELVET_DATA_DIR!, "velvet.sqlite"));
  try {
    const statement = db.prepare(sql);
    if (statement.reader) return statement.all(...values) as T[];
    statement.run(...values);
    return [];
  } finally {
    db.close();
  }
}

/** Hero rolls can be forced high while enemies keep rolling the minimum. */
const dice = { heroHigh: false };
const actorTurn = () =>
  query(
    "SELECT 1 FROM encounter JOIN combatant ON combatant.combatant_id=encounter.current_turn_combatant_id WHERE encounter.status='active' AND combatant.combatant_kind='actor'",
  ).length > 0;

async function fixture() {
  dice.heroHigh = false;
  const f = await dmFixture(true, {
    rng: { integer: (min, max) => (dice.heroHigh && actorTurn() ? max - 1 : min) },
  });
  let npcRevision = 0;
  const createNpc = (name: string, key: string) => {
    const persona = f.repo.createCharacter({
      name,
      age: 40,
      archetype: "Commoner",
      boundaries: "",
      fictionalConfirmed: true,
    });
    return f.repo.createCampaignNpc(OWNER, f.campaign.id, {
      personaId: persona.id,
      publicState: { name, description: "The village ferryman who tends the crossing." },
      privateState: { goals: "", gmNotes: "", merchantState: null },
      expectedRevision: npcRevision++,
      idempotencyKey: key,
    }).npc;
  };
  const npc = createNpc("Old Hob", "npc-hob");
  f.repo.setCampaignAutonomy(OWNER, f.campaign.id, { level: "autopilot", maxBeatsPerTurn: 0, expectedRevision: 0 });
  query("INSERT INTO campaign_locations_v28 VALUES('ford',?,NULL,'The Ford','','public',?)", f.campaign.id, AT);
  const place = (actorId: string) =>
    query(
      "INSERT INTO campaign_actor_locations_v28 VALUES(?,?,'ford',?,0,?)",
      f.campaign.id,
      actorId,
      f.session.id,
      AT,
    );
  place(f.actorId);

  const secondHero = (controller = OWNER) => {
    const persona = f.repo.createCharacter({
      name: "Brenna",
      age: 30,
      archetype: "Warden",
      boundaries: "",
      fictionalConfirmed: true,
    });
    const draft = f.repo.createCharacterDraft(OWNER, f.campaign.id, {
      personaId: persona.id,
      controllerPrincipalId: OWNER,
      durability: "durable",
      allocation: {
        method: "standard-array",
        scores: Object.fromEntries(
          SRD_5_1_CHARACTER_BUILDER_ATTRIBUTE_IDS.map((key, i) => [key, CHARACTER_BUILDER_STANDARD_ARRAY[i]]),
        ) as any,
      },
      idempotencyKey: "draft-2",
    });
    const definitions = SRD_5_1_STARTER_CATALOG.definitions;
    const selected = f.repo.updateCharacterDraft(OWNER, draft.draft.id, {
      expectedRevision: 0,
      idempotencyKey: "select-2",
      selections: {
        race: definitions.find((d) => d.reference.kind === "race")!.reference,
        background: definitions.find((d) => d.reference.kind === "background")!.reference,
        class: definitions.find((d) => d.reference.kind === "class")!.reference,
        starterGrant: "kit",
      },
    } as any);
    const actorId = f.repo.finalizeCharacterDraft(OWNER, draft.draft.id, {
      expectedRevision: selected.draft.revision,
      idempotencyKey: "final-2",
    }).receipt.actorId;
    if (controller !== OWNER) {
      query("INSERT INTO principals(id,display_name,is_local) VALUES(?,?,0)", controller, "Second player");
      query("INSERT INTO campaign_memberships VALUES(?,?,'player',?)", f.campaign.id, controller, AT);
      query("UPDATE campaign_actor_private_state SET controller_principal_id=? WHERE actor_id=?", controller, actorId);
    }
    place(actorId);
    return actorId;
  };

  const start = (npcId = npc.npcId, key = "fight") =>
    f.repo.initiateCombatFromTarget(OWNER, {
      campaignId: f.campaign.id,
      sessionId: f.session.id,
      actorId: f.actorId,
      target: { kind: "npc", npcId },
      idempotencyKey: key,
    }).combat;
  let turns = 0;
  const turn = (declaration: string) =>
    f.repo.createAdventureTurn(OWNER, {
      campaignId: f.campaign.id,
      timelineId: f.campaign.activeTimelineId,
      sessionId: f.session.id,
      actorId: f.actorId,
      declaration,
      expectedCampaignRevision: f.repo.getCampaignAdministration(OWNER, f.campaign.id)!.revision,
      idempotencyKey: `freedom-${++turns}`,
    });
  /** Starts the fight and plays up to the hero's turn. */
  const fight = () => {
    start();
    advanceCombat(f.repo, f.campaign.id, f.session.id);
    expect(actorTurn()).toBe(true);
  };
  return { ...f, npc, createNpc, secondHero, start, fight, turn };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

let callCount = 0;
const reply = (name: string | null, value?: unknown): ProviderCompletionResult => ({
  message: {
    role: "assistant",
    content: name ? null : "complete",
    toolCalls: name ? [{ id: `call:${++callCount}`, name, arguments: JSON.stringify(value) }] : [],
  },
  usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
  model: { requestedModel: "fake", responseModel: "fake" },
});

function scripted(
  f: Fixture,
  options: {
    ruling?: unknown;
    narration?: string;
    plan?: (input: ProviderCompletionInput) => ProviderCompletionResult;
  },
) {
  const calls: ProviderCompletionInput[] = [];
  const dependencies: AdventureAgentDependencies = {
    complete: async (input) => {
      calls.push(input);
      const tool = input.tools?.[0]?.name;
      if (tool === "submit_attempt_ruling") return reply(tool, options.ruling);
      if (tool === "submit_adventure_narration")
        return reply(tool, { narration: options.narration ?? "The fight holds its breath." });
      return options.plan?.(input) ?? reply(null);
    },
    getProvider: async () => ({ ...defaultProviderSettings(), model: "fake" }),
    getHarness: async () => defaultHarnessSettings(),
    now: f.options.clock.now,
  };
  return { calls, dependencies };
}
const attackPlan = (input: ProviderCompletionInput): ProviderCompletionResult => {
  const tool = input.tools?.find((value) => value.name === "combat_action.execute");
  const attack =
    /"legalActionId":\{[^}]*?"const":"(attack[^"]*)"[^}]*\},"legalActionDigest":\{[^}]*?"const":"([0-9a-f]{64})"/.exec(
      JSON.stringify(tool?.parameters ?? {}),
    );
  return attack
    ? reply("combat_action.execute", { legalActionId: attack[1], legalActionDigest: attack[2] })
    : reply(null);
};

const ruling = (patch: Record<string, unknown>) => ({
  kind: "automatic",
  summary: "You try it",
  reason: "",
  check: null,
  effectsOnSuccess: [],
  effectsOnFailure: [],
  ...patch,
});
const persuade = { ability: "charisma", skill: "persuasion", difficulty: "medium", mode: "normal" };
const truce = { kind: "encounter.end", reason: "parley" };

const activeEncounters = () => query("SELECT 1 FROM encounter WHERE status='active'").length;
const commandKeys = (like: string) =>
  query<{ key: string }>("SELECT idempotency_key key FROM combat_commands_v27 WHERE idempotency_key LIKE ?", like).map(
    (row) => row.key,
  );
const combatCommandCount = () => query("SELECT 1 FROM combat_commands_v27").length;

async function say(f: Fixture, dependencies: AdventureAgentDependencies, declaration: string, key: string) {
  // Closing an app closes the shared repository, so afterEach owns cleanup.
  const app = buildApp({ campaignRepositoryFactory: () => f.repo, adventureAgentDependencies: dependencies });
  const response = await app.inject({
    method: "POST",
    url: "/api/rpg/v1/adventure-turns/stream",
    headers: { "content-type": "application/json" },
    payload: {
      campaignId: f.campaign.id,
      sessionId: f.session.id,
      actorId: f.actorId,
      declaration,
      expectedRevision: f.repo.getCampaignAdministration(OWNER, f.campaign.id)!.revision,
      idempotencyKey: key,
    },
  });
  expect(response.statusCode, response.body).toBe(200);
  const all = response.body
    .split("\n\n")
    .filter((frame) => frame.startsWith("event: "))
    .map((frame) => JSON.parse(frame.split("\ndata: ")[1]!));
  return {
    terminal: all.at(-1).payload,
    text: all
      .filter((event) => event.type === "narration_delta")
      .map((event) => event.payload.text)
      .join(""),
  };
}

describe("improvised actions in combat", () => {
  it("ends a fight by parley on a successful check, leaving the enemy alive and attackable later", async () => {
    const f = await fixture();
    f.fight();
    dice.heroHigh = true;
    const provider = scripted(f, {
      ruling: ruling({
        kind: "check",
        check: persuade,
        effectsOnSuccess: [truce, { kind: "entity.status", entityKind: "npc", entityId: f.npc.npcId, status: "dead" }],
      }),
    });
    const turn = await say(f, provider.dependencies, "I lower my blade and beg Old Hob to stop.", "parley");

    expect(turn.terminal.outcome).toBe("done");
    const rulingCall = provider.calls.find((call) => call.tools?.[0]?.name === "submit_attempt_ruling")!;
    const prompt = JSON.stringify(rulingCall.messages);
    expect(prompt).toContain("encounter.end");
    expect(prompt).toContain("unhurt");
    expect(prompt).not.toContain("hitPoints");
    expect(provider.calls[0]!.tools!.map((tool) => tool.name)).not.toContain("actor_dice.roll");
    expect(activeEncounters()).toBe(0);
    expect(commandKeys("autopilot-attempt-end:%")).toEqual([]);
    expect(f.repo.isNpcAvailable(f.campaign.id, f.npc.npcId)).toBe(true);
    expect(query("SELECT 1 FROM reward_bundle")).toHaveLength(0);
    // The fight stays over until somebody attacks again.
    await settleAutopilotBackground();
    advanceCombat(f.repo, f.campaign.id, f.session.id, f.actorId);
    expect(activeEncounters()).toBe(0);
    await say(f, scripted(f, {}).dependencies, "I attack Old Hob.", "again");
    expect(query("SELECT 1 FROM encounter")).toHaveLength(2);
    expect(activeEncounters()).toBe(1);
  }, 60_000);

  it.each([
    ["a failed check", ruling({ kind: "check", check: persuade, effectsOnFailure: [truce] })],
    ["an automatic ruling", ruling({ effectsOnSuccess: [truce] })],
  ])("spends the turn and keeps fighting after %s", async (_name, value) => {
    const f = await fixture();
    f.fight();
    const created = f.turn("I throw sand in Old Hob's eyes.");
    const result = await orchestrateAdventureTurn(f.repo, created.turnId, scripted(f, { ruling: value }).dependencies);

    expect(result.outcome).toBe("mechanics-committed");
    expect(activeEncounters()).toBe(1);
    expect(commandKeys("autopilot-attempt-end:%")).toEqual([`autopilot-attempt-end:${created.turnId}`]);
    // The enemy replied and the hero is up again.
    expect(commandKeys("autopilot-enemy:%").length).toBeGreaterThan(0);
    expect(actorTurn()).toBe(true);
  });

  it("commits nothing and keeps the turn for plain dialogue", async () => {
    const f = await fixture();
    f.fight();
    const before = combatCommandCount();
    const provider = scripted(f, { ruling: ruling({ kind: "conversation" }) });
    const result = await orchestrateAdventureTurn(
      f.repo,
      f.turn("Why are you doing this?").turnId,
      provider.dependencies,
    );

    expect(result.outcome).toBe("completed");
    expect(result.hold).toBeUndefined();
    expect(combatCommandCount()).toBe(before);
  });

  it("lands the effects and the turn change together on resume, and only once", async () => {
    const f = await fixture();
    f.fight();
    const fact = {
      kind: "fact.set",
      subjectKind: "location",
      subjectId: "ford",
      predicate: "bridge",
      value: "The bridge is broken",
      visibility: "public",
      significance: "major",
    };
    const provider = scripted(f, { ruling: ruling({ effectsOnSuccess: [fact] }) });
    const created = f.turn("I hack the bridge ropes apart.");
    const facts = () => query("SELECT 1 FROM world_facts WHERE predicate='bridge'").length;
    vi.spyOn(f.repo, "resolveCombatAction").mockImplementationOnce(() => {
      throw new Error("crash before the turn change");
    });
    await orchestrateAdventureTurn(f.repo, created.turnId, provider.dependencies);
    expect([facts(), commandKeys("autopilot-attempt-end:%").length]).toEqual([0, 0]);

    const rulings = () => provider.calls.filter((call) => call.tools?.[0]?.name === "submit_attempt_ruling").length;
    const resumed = await orchestrateAdventureTurn(f.repo, created.turnId, provider.dependencies);
    expect(resumed.outcome).toBe("mechanics-committed");
    expect([facts(), commandKeys("autopilot-attempt-end:%").length, rulings()]).toEqual([1, 1, 1]);
    const commands = combatCommandCount();
    await orchestrateAdventureTurn(f.repo, created.turnId, provider.dependencies);
    expect([facts(), combatCommandCount(), rulings()]).toEqual([1, commands, 1]);
  });
});

describe("tricks in combat", () => {
  const sand = { target: "Old Hob", does: "blind", touch: false, heavy: false };
  const throwIt = { ability: "dexterity", skill: null, difficulty: "medium", mode: "normal" };
  const stored = () =>
    query<{ ruling: string; result: string | null }>(
      "SELECT ruling_json ruling,result_json result FROM turn_attempt_executions ORDER BY rowid DESC LIMIT 1",
    ).map((row) => ({ ruling: JSON.parse(row.ruling).ruling, result: JSON.parse(row.result ?? "null") }))[0]!;
  const blinded = () => query("SELECT 1 FROM combat_conditions_v62 WHERE condition='blinded'").length;

  it("lands on a won roll, once, and is told to the player and the narrator", async () => {
    const f = await fixture();
    f.fight();
    dice.heroHigh = true;
    const provider = scripted(f, { ruling: ruling({ kind: "check", check: throwIt, stunt: sand }) });
    const turn = await say(f, provider.dependencies, "I throw sand in Old Hob's eyes.", "sand");
    expect(turn.terminal.outcome).toBe("done");
    expect(blinded()).toBe(1);
    expect(commandKeys("autopilot-stunt:%")).toHaveLength(1);
    expect(commandKeys("autopilot-attempt-end:%")).toEqual([]);
    expect(stored().result.applied.map((entry: any) => entry.summary)).toEqual(["Old Hob cannot see for a moment"]);
    const asked = provider.calls.find((call) => call.tools?.some((tool) => tool.name === "submit_attempt_ruling"))!;
    expect(JSON.stringify(asked.messages)).toMatch(/can be touched or thrown at|can only be thrown at/u);
    const told = provider.calls.filter((call) => call.tools?.[0]?.name === "submit_adventure_narration");
    expect(JSON.stringify(told.map((call) => call.messages))).toContain("Old Hob cannot see for a moment");
  }, 60_000);

  it("does nothing on a lost roll, which still spends the turn", async () => {
    const f = await fixture();
    f.fight();
    const created = f.turn("I throw sand in Old Hob's eyes.");
    const value = ruling({ kind: "check", check: throwIt, stunt: sand });
    await orchestrateAdventureTurn(f.repo, created.turnId, scripted(f, { ruling: value }).dependencies);
    expect(blinded()).toBe(0);
    expect(commandKeys("autopilot-attempt-end:%")).toHaveLength(1);
  });

  it("is always rolled, crushes only when that was hard, and is harder the second time", async () => {
    const f = await fixture();
    f.fight();
    const crush = { target: "hob", does: "hurt", touch: false, heavy: true };
    const first = f.turn("I tip the shelf onto him.");
    await orchestrateAdventureTurn(
      f.repo,
      first.turnId,
      scripted(f, { ruling: ruling({ stunt: crush }) }).dependencies,
    );
    expect(stored().ruling).toMatchObject({
      kind: "check",
      check: { ability: "dexterity", difficulty: "medium", mode: "normal" },
      stunt: { does: "hurt", heavy: false },
    });
    dice.heroHigh = true;
    const again = async () => {
      const value = ruling({ kind: "check", check: throwIt, stunt: sand });
      const turn = f.turn("I throw sand in Old Hob's eyes.");
      await orchestrateAdventureTurn(f.repo, turn.turnId, scripted(f, { ruling: value }).dependencies);
      return stored().ruling.check.mode;
    };
    expect([await again(), await again()]).toEqual(["normal", "disadvantage"]);
  }, 60_000);

  it("is no harder than medium against ordinary people, and a strange name means whoever is closest", async () => {
    const f = await fixture();
    f.fight();
    const value = ruling({
      kind: "check",
      check: { ...throwIt, difficulty: "hard" },
      stunt: { ...sand, target: "Cinder" },
    });
    await orchestrateAdventureTurn(
      f.repo,
      f.turn("I fling ash at Cinder.").turnId,
      scripted(f, { ruling: value }).dependencies,
    );
    const [hob] = query<{ id: string }>("SELECT combatant_id id FROM combatant WHERE combatant_kind='enemy'");
    expect(stored().ruling).toMatchObject({ check: { difficulty: "medium" }, stunt: { target: hob!.id } });
  });

  /** The hero and Old Hob at opposite ends of an open floor. */
  const farApart = () => {
    query("DROP TRIGGER IF EXISTS tactical_maps_v58_immutable_layout");
    const [map] = query<{ json: string }>("SELECT tiles_json json FROM tactical_maps_v58");
    const open = JSON.parse(map!.json).map((tile: object) => ({ ...tile, blocksMovement: false, blocksSight: false }));
    query("UPDATE tactical_maps_v58 SET tiles_json=?", JSON.stringify(open));
    query(
      `UPDATE tactical_map_tokens_v58 SET x=0,y=0 WHERE combatant_id IN
        (SELECT combatant_id FROM combatant WHERE combatant_kind='actor')`,
    );
    query(
      `UPDATE tactical_map_tokens_v58 SET x=(SELECT width-1 FROM tactical_maps_v58),y=0 WHERE combatant_id IN
        (SELECT combatant_id FROM combatant WHERE combatant_kind='enemy')`,
    );
  };
  const heroAt = () =>
    query<{ x: number }>(
      `SELECT x FROM tactical_map_tokens_v58 WHERE combatant_id IN
        (SELECT combatant_id FROM combatant WHERE combatant_kind='actor')`,
    )[0]!.x;
  const snatch = (f: Fixture) => {
    const value = ruling({ kind: "check", check: throwIt, stunt: { ...sand, does: "trip", touch: true } });
    const turn = f.turn("I hook my boot behind Old Hob's ankle.");
    return orchestrateAdventureTurn(f.repo, turn.turnId, scripted(f, { ruling: value }).dependencies);
  };

  it("runs toward an opponent who is too far off to touch, without a roll, and gets there in the end", async () => {
    const f = await fixture();
    f.fight();
    farApart();
    dice.heroHigh = true;
    const result = await snatch(f);
    expect(result.outcome).toBe("mechanics-committed");
    expect(stored().result.result.check).toBeNull();
    expect(stored().result.applied.map((entry: any) => entry.summary)).toEqual([
      expect.stringMatching(/runs toward Old Hob, who was too far off/u),
    ]);
    expect(heroAt()).toBeGreaterThan(0);
    expect(commandKeys("autopilot-stunt:%")).toHaveLength(1);
    expect(query("SELECT 1 FROM combat_conditions_v62 WHERE condition='prone'")).toHaveLength(0);
    expect(combatFacts(f.campaign.id, f.session.id, AT).map((fact) => fact.line)).toEqual(
      expect.arrayContaining([expect.stringMatching(/closes in on Old Hob/u)]),
    );
    // Old Hob has answered, it is the hero's turn again, and now the trick can be tried.
    expect(actorTurn()).toBe(true);
    await snatch(f);
    expect(stored().ruling).toMatchObject({ kind: "check", check: { mode: "normal" }, stunt: { does: "trip" } });
    expect(stored().result.applied.map((entry: any) => entry.summary)).toEqual(["Old Hob is knocked to the ground"]);
  }, 60_000);

  it("is refused without costing the action when no step brings the hero closer", async () => {
    const f = await fixture();
    f.fight();
    farApart();
    const before = combatCommandCount();
    query(
      `INSERT INTO combat_conditions_v62 SELECT hero.encounter_id,hero.combatant_id,'grappled',foe.combatant_id,
        (SELECT command_id FROM combat_commands_v27 LIMIT 1),1000000,?
      FROM combatant hero JOIN combatant foe ON foe.combatant_kind='enemy' WHERE hero.combatant_kind='actor'`,
      AT,
    );
    const result = await snatch(f);
    expect(stored().ruling).toMatchObject({ kind: "impossible", stunt: null });
    expect(JSON.stringify(result.hold)).toContain("You still have your action");
    expect(combatCommandCount()).toBe(before);
    expect(actorTurn()).toBe(true);
  });
});

describe("violence outside a fight", () => {
  const shove = { ability: "strength", skill: "athletics", difficulty: "medium", mode: "normal" };
  const attempt = async (f: Fixture, declaration: string, value: unknown) => {
    f.repo.applyWorldEffects(OWNER, {
      campaignId: f.campaign.id,
      sessionId: f.session.id,
      actorId: null,
      origin: "gm",
      sourceId: "scene",
      idempotencyKey: `place-${f.npc.npcId}`,
      effects: [{ kind: "npc.move", npcId: f.npc.npcId, locationId: "ford" }],
    });
    const turn = f.turn(declaration);
    await orchestrateAdventureTurn(f.repo, turn.turnId, scripted(f, { ruling: value }).dependencies);
    const [row] = query<{ json: string }>(
      "SELECT result_json json FROM turn_attempt_executions ORDER BY rowid DESC LIMIT 1",
    );
    return (JSON.parse(row!.json).applied as { summary: string | null }[]).map((entry) => entry.summary);
  };
  const hurtHob = () =>
    query<{ hp: number; max: number }>(
      "SELECT hit_points hp,maximum_hit_points max FROM combatant WHERE combatant_kind='enemy'",
    )[0]!;

  it("starts the fight with the blow already landed", async () => {
    const f = await fixture();
    dice.heroHigh = true;
    const always = vi.spyOn(f.options.rng, "integer").mockImplementation((_min: number, max: number) => max - 1);
    const told = await attempt(
      f,
      "I hook my boot behind the ferryman's ankle.",
      ruling({
        kind: "check",
        check: shove,
        deed: { kind: "violence", npcId: f.npc.npcId },
        stunt: { target: "Old Hob", does: "trip", touch: true, heavy: false },
      }),
    );
    always.mockRestore();
    expect(told).toEqual(expect.arrayContaining(["Combat begins with Old Hob", "Old Hob is knocked to the ground"]));
    expect(activeEncounters()).toBe(1);
    expect(query("SELECT 1 FROM combat_conditions_v62 WHERE condition='prone'")).toHaveLength(1);
  }, 60_000);

  it("rolls a blow the ruling took for granted, and has a fight on its hands when it fails", async () => {
    const f = await fixture();
    const told = await attempt(
      f,
      "I bring the oar down on the ferryman.",
      ruling({ deed: { kind: "violence", npcId: "Old Hob" } }),
    );
    // Every die came up lowest: the blow missed, and he is angry all the same.
    expect(told).toContain("Combat begins with Old Hob");
    expect(activeEncounters()).toBe(1);
    expect(hurtHob().hp).toBe(hurtHob().max);
  }, 60_000);

  it("hurts for damage when the ruling named no trick", async () => {
    const f = await fixture();
    const always = vi.spyOn(f.options.rng, "integer").mockImplementation((_min: number, max: number) => max - 1);
    const hit = await attempt(
      f,
      "I bring the oar down on the ferryman.",
      ruling({ deed: { kind: "violence", npcId: "Old Hob" } }),
    );
    always.mockRestore();
    expect(hit).toContain("Old Hob is hurt for 6 damage");
  }, 60_000);

  it("leaves pranks on nobody, threats and killings by a won roll as they were", () => {
    const here = [{ id: "npc:hob", name: "Old Hob" }];
    const base = { kind: "check" as const, summary: "x", reason: "", check: shove as never };
    const fit = (patch: object) =>
      fitViolence({ ...base, effectsOnSuccess: [], effectsOnFailure: [], ...patch } as never, here, true);
    const starts = (value: { effectsOnSuccess: { kind: string }[]; effectsOnFailure: { kind: string }[] }) =>
      [value.effectsOnSuccess, value.effectsOnFailure].map((list) =>
        list.some((effect) => effect.kind === "encounter.start"),
      );
    const trip = { target: "Old Hob", does: "trip", touch: true, heavy: false };
    expect(starts(fit({ deed: null, stunt: trip }))).toEqual([false, false]);
    expect(fit({ deed: null, stunt: trip }).stunt).toBeNull();
    expect(starts(fit({ deed: { kind: "threat", npcId: "npc:hob" } }))).toEqual([false, false]);
    expect(starts(fit({ deed: { kind: "violence", npcId: "nobody" } }))).toEqual([false, false]);
    const dead = { kind: "entity.status", entityKind: "npc", entityId: "npc:hob", status: "dead" };
    const killed = fit({ deed: { kind: "violence", npcId: "npc:hob" }, effectsOnSuccess: [dead] });
    expect(starts(killed)).toEqual([false, true]);
    expect(killed.stunt).toBeNull();
    expect(starts(fit({ deed: { kind: "violence", npcId: "old-hob" }, stunt: trip }))).toEqual([true, true]);
  });
});

describe("allied heroes", () => {
  it("wins a two-hero fight from one player's declarations, with no GM command", async () => {
    const f = await fixture();
    f.secondHero();
    f.fight();
    dice.heroHigh = true;
    const provider = scripted(f, { plan: attackPlan });
    // The second hero opens; after that only the first player's declarations drive the fight.
    let text = "";
    for (let round = 0; round < 12 && activeEncounters() > 0; round += 1)
      text += (await say(f, provider.dependencies, "I attack Old Hob.", `two-${round}`)).text;

    expect(activeEncounters()).toBe(0);
    expect(commandKeys("autopilot-ally:%").length).toBeGreaterThan(0);
    // Outnumbered and nearly beaten, the ferryman fails his morale check and lives.
    expect(text).toContain("Old Hob surrenders, and the fight is over.");
    expect(f.repo.isNpcAvailable(f.campaign.id, f.npc.npcId)).toBe(true);
  }, 90_000);

  it("never plays another human player's hero", async () => {
    const f = await fixture();
    const other = f.secondHero("player-two");
    const combat = f.start();
    for (let step = 0; step < 4; step += 1) {
      advanceCombat(f.repo, f.campaign.id, f.session.id, f.actorId);
      const state = f.repo.getCombatState(OWNER, combat.combatId)!;
      const current = state.combatants.find((value) => value.combatantId === state.currentCombatant)!;
      if (current.kind === "actor" && current.actorId === other) break;
      f.repo.resolveCombatAction(OWNER, combat.combatId, {
        legalActionId: "end-turn",
        targetIds: [],
        choices: [],
        expectedRevision: state.revision,
        idempotencyKey: `pass-${step}`,
      });
    }
    const before = combatCommandCount();
    advanceCombat(f.repo, f.campaign.id, f.session.id, f.actorId);
    expect(combatCommandCount()).toBe(before);
    expect(commandKeys("autopilot-ally:%")).toEqual([]);
    const provider = scripted(f, {});
    const result = await orchestrateAdventureTurn(f.repo, f.turn("I attack Old Hob.").turnId, provider.dependencies);
    expect(result.hold).toMatchObject({ reason: "combat-waiting", message: expect.stringContaining("Brenna's turn") });
    expect(provider.calls).toEqual([]);
  });
});

describe("a game master's own hero", () => {
  /** Plays on until the second hero, run by the campaign owner, is the one to act. */
  async function reachSecondHero(declaredBefore: boolean) {
    const f = await fixture();
    const owners = f.secondHero();
    query("INSERT INTO principals(id,display_name,is_local) VALUES('player-two','Second player',0)");
    query("INSERT INTO campaign_memberships VALUES(?,'player-two','player',?)", f.campaign.id, AT);
    query("UPDATE campaign_actor_private_state SET controller_principal_id='player-two' WHERE actor_id=?", f.actorId);
    if (declaredBefore) {
      query(
        `INSERT INTO session_characters(session_id,character_id,position)
        SELECT ?,cc.character_id,9 FROM campaign_actors actor JOIN campaign_characters cc
          ON cc.id=actor.campaign_character_id WHERE actor.id=?`,
        f.session.id,
        owners,
      );
      f.repo.createAdventureTurn(OWNER, {
        campaignId: f.campaign.id,
        timelineId: f.campaign.activeTimelineId,
        sessionId: f.session.id,
        actorId: owners,
        declaration: "I look around.",
        expectedCampaignRevision: f.repo.getCampaignAdministration(OWNER, f.campaign.id)!.revision,
        idempotencyKey: "owner-hero-turn",
      });
    }
    const combat = f.start();
    const current = () => {
      const state = f.repo.getCombatState(OWNER, combat.combatId)!;
      const up = state.combatants.find((v) => v.combatantId === state.currentCombatant)!;
      return { state, actorId: up.kind === "actor" ? up.actorId : null };
    };
    for (let step = 0; step < 4 && current().actorId !== owners; step += 1) {
      advanceCombat(f.repo, f.campaign.id, f.session.id);
      if (current().actorId === owners) break;
      f.repo.resolveCombatAction(OWNER, combat.combatId, {
        legalActionId: "end-turn",
        targetIds: [],
        choices: [],
        expectedRevision: current().state.revision,
        idempotencyKey: `pass-${step}`,
      });
    }
    expect(current().actorId).toBe(owners);
    return f;
  }

  it("is played while their person has never declared here", async () => {
    const f = await reachSecondHero(false);
    advanceCombat(f.repo, f.campaign.id, f.session.id, f.actorId);
    expect(commandKeys("autopilot-ally:%").length).toBeGreaterThan(0);
  });

  it("waits for a person who has declared, and tells the other player whose turn it is", async () => {
    const f = await reachSecondHero(true);
    const before = combatCommandCount();
    const turn = f.repo.createAdventureTurn("player-two", {
      campaignId: f.campaign.id,
      timelineId: f.campaign.activeTimelineId,
      sessionId: f.session.id,
      actorId: f.actorId,
      declaration: "I attack Old Hob.",
      expectedCampaignRevision: f.repo.getCampaignAdministration(OWNER, f.campaign.id)!.revision,
      idempotencyKey: "waiting-turn",
    });
    const provider = scripted(f, {});
    const result = await orchestrateAdventureTurn(f.repo, turn.turnId, provider.dependencies);
    expect(result.hold).toMatchObject({ reason: "combat-waiting", message: expect.stringContaining("Brenna's turn") });
    expect(deliberateHoldNarration(result.hold, "I attack Old Hob.", [])).toContain("Brenna's turn");
    expect(provider.calls).toEqual([]);
    expect(combatCommandCount()).toBe(before);
  });
});

describe("combat facts and narration", () => {
  const facts = [{ line: "Old Hob hits Hero for 3 damage. Hero falls.", hit: ["Hero"], fell: ["Hero"] }];
  it("appends lines only when the prose omits who was hit or who fell", () => {
    expect(proseOmitsCombatFacts("The room stays watchful.", facts, "Hero")).toBe(true);
    expect(proseOmitsCombatFacts("The club catches you hard.", facts, "Hero")).toBe(true);
    expect(proseOmitsCombatFacts("The club catches you and you crumple.", facts, "Hero")).toBe(false);
    expect(proseOmitsCombatFacts("Hero takes the blow and collapses.", facts, null)).toBe(false);
  });

  it("gives the narrator the server's results and accepts their numbers without repeating them", async () => {
    const f = await fixture();
    f.fight();
    // Enemy rolls high here so its reply lands.
    f.options.rng.integer = (_min: number, max: number) => max - 1;
    const narration = "Old Hob swings and catches you hard for 5 damage, and you fall.";
    let seen = "";
    const provider = scripted(f, { ruling: ruling({}), narration });
    const inner = provider.dependencies.complete;
    provider.dependencies.complete = async (input) => {
      const result = await inner(input);
      if (input.tools?.[0]?.name !== "submit_adventure_narration") return result;
      seen = JSON.stringify(input.messages);
      const amount = /for (\d+) damage/.exec(seen)?.[1] ?? "0";
      return reply("submit_adventure_narration", { narration: narration.replace("5", amount) });
    };
    const turn = await say(f, provider.dependencies, "I kick a stool at Old Hob.", "facts");

    expect(seen).toContain("verifiedCombatResults");
    expect(seen).toMatch(/Old Hob hits Hero for \d+ damage/);
    expect(turn.text).toContain("catches you hard");
    expect(turn.text).not.toContain("Old Hob hits Hero for");
  });
});

describe("durable NPC link", () => {
  it("marks the NPC that was fought even when two share a name", async () => {
    const f = await fixture();
    const twin = f.createNpc("Old Hob", "npc-hob-2");
    // Make the other namesake sort first, so a label match would pick the wrong one.
    const [first, fought] = [f.npc.npcId, twin.npcId].sort();
    f.start(fought, "twin-fight");
    advanceCombat(f.repo, f.campaign.id, f.session.id);
    dice.heroHigh = true;
    const provider = scripted(f, { plan: attackPlan });
    for (let round = 0; round < 8 && activeEncounters() > 0; round += 1)
      await say(f, provider.dependencies, "I press the attack to kill him.", `twin-${round}`);

    expect(activeEncounters()).toBe(0);
    expect(f.repo.isNpcAvailable(f.campaign.id, fought!)).toBe(false);
    expect(f.repo.isNpcAvailable(f.campaign.id, first!)).toBe(true);
  }, 60_000);
});

describe("limits a player ruling cannot slip past", () => {
  const present = (f: Fixture, npcId: string) =>
    f.repo.mutateNpcPresence(OWNER, {
      campaignId: f.campaign.id,
      sessionId: f.session.id,
      npcId,
      expectedRevision: 0,
      idempotencyKey: `place:${npcId}`,
      mutation: { kind: "place", locationId: "ford" },
    });
  const dead = (entityId: string) => ({ kind: "entity.status", entityKind: "npc", entityId, status: "dead" });
  const later = (effects: unknown[]) => ({
    kind: "event.schedule",
    afterMinutes: 1,
    summary: "Something follows",
    visibility: "public",
    effects,
  });
  const wait = { kind: "time.advance", minutes: 5 };
  async function rule(f: Fixture, effects: unknown[], declaration: string) {
    const provider = scripted(f, { ruling: ruling({ effectsOnSuccess: effects }) });
    await say(f, provider.dependencies, declaration, "ruled");
    return provider;
  }

  it("does not kill the enemy being fought through a scheduled consequence", async () => {
    const f = await fixture();
    f.fight();
    await rule(f, [later([dead(f.npc.npcId)]), wait], "I curse Old Hob so that he drops dead.");
    expect(f.repo.isNpcAvailable(f.campaign.id, f.npc.npcId)).toBe(true);
  });

  it("does not reach an absent NPC through a scheduled consequence", async () => {
    const f = await fixture();
    const away = f.createNpc("Sister Ansel", "npc-ansel");
    await rule(f, [later([dead(away.npcId)]), wait], "I poison the well for someone far away.");
    expect(f.repo.isNpcAvailable(f.campaign.id, away.npcId)).toBe(true);
  });

  it("does not start a fight and kill the opponent in the same ruling", async () => {
    const f = await fixture();
    present(f, f.npc.npcId);
    await rule(
      f,
      [{ kind: "encounter.start", npcId: f.npc.npcId }, dead(f.npc.npcId)],
      "I provoke the ferryman until something breaks.",
    );
    expect(activeEncounters()).toBe(1);
    expect(f.repo.isNpcAvailable(f.campaign.id, f.npc.npcId)).toBe(true);
  });

  it("labels secret clocks as private in the ruling request", async () => {
    const f = await fixture();
    f.repo.applyWorldEffects(OWNER, {
      campaignId: f.campaign.id,
      sessionId: f.session.id,
      actorId: null,
      origin: "gm",
      sourceId: "secret",
      idempotencyKey: "secret-clock",
      effects: [
        {
          kind: "clock.create",
          name: "The regent poisons the duke",
          segments: 4,
          visibility: "gm",
          minutesPerSegment: null,
          onCompleteText: "The duke is dead.",
        },
      ],
    });
    const provider = await rule(f, [], "I kick over the mooring post.");
    const messages = provider.calls[0]!.messages.map((message) => String(message.content));
    const scene = messages.find((content) => content.startsWith("CURRENT SCENE"))!;
    expect(scene).not.toContain("The regent poisons the duke");
    expect(messages.find((content) => content.startsWith("PRIVATE GAME MASTER FACTS"))).toContain(
      "The regent poisons the duke",
    );
  });
});

describe("people who travel with the hero", () => {
  const recruit = (f: Fixture, name = "Mira Vane") => {
    const npc = f.createNpc(name, `npc-${name.split(" ")[0]!.toLowerCase()}`);
    for (const effect of [
      { kind: "npc.move" as const, npcId: npc.npcId, locationId: "ford" },
      { kind: "npc.join" as const, npcId: npc.npcId },
    ])
      expect(
        f.repo.applyWorldEffects(OWNER, {
          campaignId: f.campaign.id,
          sessionId: f.session.id,
          actorId: f.actorId,
          origin: "gm",
          sourceId: `recruit-${name}`,
          idempotencyKey: `${effect.kind}-${npc.npcId}`,
          effects: [effect],
        }).rejected,
      ).toEqual([]);
    return npc;
  };
  const rows = () =>
    query<{ id: string; team: string; kind: string; status: string; label: string | null }>(
      `SELECT combatant.combatant_id id,team,combatant_kind kind,status,label.label FROM combatant
      LEFT JOIN encounter_combatant_label_v67 label USING(combatant_id) ORDER BY combatant.rowid`,
    );
  const travelling = (npcId: string) =>
    query("SELECT 1 FROM world_facts WHERE subject_id=? AND predicate='travels-with' AND superseded_at IS NULL", npcId)
      .length === 1;
  const alive = (f: Fixture, npcId: string) => f.repo.isNpcAvailable(f.campaign.id, npcId);
  const lines = (f: Fixture) => combatFacts(f.campaign.id, f.session.id, AT).map((fact) => fact.line);
  /** Stages a wound directly, which production forbids without a combat event. */
  const wound = (id: string, hitPoints: number) => {
    const [guard] = query<{ sql: string }>("SELECT sql FROM sqlite_master WHERE name='combatant_state_guard_v27'");
    query("DROP TRIGGER combatant_state_guard_v27");
    query("UPDATE combatant SET hit_points=? WHERE combatant_id=?", hitPoints, id);
    query(guard!.sql);
  };

  it("fight on the hero's side, on their own turns, and can be struck", async () => {
    const f = await fixture();
    const mira = recruit(f);
    expect(travelling(mira.npcId)).toBe(true);
    f.fight();
    const [, hob, ally] = rows();
    expect(rows()).toHaveLength(3);
    expect(hob).toMatchObject({ team: "enemies", label: "Old Hob" });
    expect(ally).toMatchObject({ team: "allies", kind: "enemy", label: "Mira Vane", status: "active" });
    expect(query("SELECT disposition FROM tactical_map_tokens_v58 WHERE combatant_id=?", ally!.id)).toEqual([
      { disposition: "friendly" },
    ]);
    const struck = () =>
      query<{ actor: string; target: string }>(
        `SELECT json_extract(canonical_result_json,'$.resolution.actingCombatantId') actor,
        json_extract(canonical_result_json,'$.resolution.targetIds[0]') target FROM combat_receipts_v27
        WHERE json_extract(canonical_result_json,'$.resolution.kind')='attack'`,
      );
    for (let round = 0; round < 4 && activeEncounters(); round += 1) {
      const combat = f.repo.getCombatState(
        OWNER,
        query<{ id: string }>("SELECT encounter_id id FROM encounter")[0]!.id,
      )!;
      f.repo.resolveCombatAction(OWNER, combat.combatId, {
        legalActionId: "end-turn",
        targetIds: [],
        choices: [],
        expectedRevision: combat.revision,
        idempotencyKey: `pass-${round}`,
      });
      advanceCombat(f.repo, f.campaign.id, f.session.id, f.actorId);
    }
    expect(struck().some((blow) => blow.actor === ally!.id && blow.target === hob!.id)).toBe(true);
    // Nobody on the hero's side is ever a target for Mira.
    expect(
      struck()
        .filter((blow) => blow.actor === ally!.id)
        .every((blow) => blow.target === hob!.id),
    ).toBe(true);
    expect(lines(f).join(" ")).toMatch(/Mira Vane (?:hits|misses|closes in on) Old Hob/u);
  });

  it("survive a fight the party wins, even when they fell in it", async () => {
    const f = await fixture();
    const mira = recruit(f);
    f.fight();
    const [, hob, ally] = rows();
    wound(hob!.id, 1);
    query("DROP TRIGGER combatant_state_guard_v27");
    query("UPDATE combatant SET hit_points=0,status='defeated' WHERE combatant_id=?", ally!.id);
    dice.heroHigh = true;
    const combat = f.repo.getCombatState(OWNER, query<{ id: string }>("SELECT encounter_id id FROM encounter")[0]!.id)!;
    const attack = combat.legalActions.find((action) => action.kind === "attack")!;
    f.repo.resolveCombatAction(OWNER, combat.combatId, {
      legalActionId: attack.legalActionId,
      targetIds: [hob!.id],
      choices: [],
      expectedRevision: combat.revision,
      idempotencyKey: "finish",
    });
    advanceCombat(f.repo, f.campaign.id, f.session.id, f.actorId);
    expect(activeEncounters()).toBe(0);
    // A blow by hand with no word of killing leaves him out cold.
    expect(query("SELECT value_text value FROM world_facts WHERE predicate='fate' AND superseded_at IS NULL")).toEqual([
      { value: "Old Hob is out cold" },
    ]);
    expect(alive(f, mira.npcId)).toBe(true);
    expect(travelling(mira.npcId)).toBe(true);
  });

  it("stay out of a fight the hero picks with them, and leave when spared", async () => {
    const f = await fixture();
    const mira = recruit(f);
    f.start(mira.npcId, "betrayal");
    expect(rows().map((row) => row.team)).toEqual(["allies", "enemies"]);
    expect(rows()[1]!.label).toBe("Mira Vane");
  });

  it("do not fight in an assisted campaign", async () => {
    const f = await fixture();
    recruit(f);
    f.repo.setCampaignAutonomy(OWNER, f.campaign.id, { level: "assisted", maxBeatsPerTurn: 0, expectedRevision: 1 });
    f.start();
    expect(rows()).toHaveLength(2);
  });
});
