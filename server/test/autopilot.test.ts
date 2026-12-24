import path from "node:path";
import DatabaseDriver from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CampaignAutonomyLevel, ConfirmationPolicyCategory } from "@velvet/contracts";
import { buildApp } from "../src/app.js";
import { requiresConfirmationFor } from "../src/agent/confirmationPolicy.js";
import type { AdventureAgentDependencies } from "../src/agent/adventureOrchestrator.js";
import { advanceCombat, tickWorld } from "../src/autonomy/autopilot.js";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { defaultHarnessSettings, defaultProviderSettings } from "../src/defaults.js";
import type { ProviderCompletionInput, ProviderCompletionResult } from "../src/provider/index.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { dmCompletion, dmFixture } from "./fixtures/dmCampaign.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();
const OWNER = "local-owner";
const headers = { "content-type": "application/json" };

beforeEach(() => {
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) process.env[`FEATURE_RPG_${flag}`] = "true";
});
afterEach(async () => {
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

const dice = { high: false, heroOnly: false };
/** Reads committed state from a second connection, so it sees whose turn is being resolved. */
const heroTurn = () =>
  query(
    "SELECT 1 FROM encounter JOIN combatant ON combatant.combatant_id=encounter.current_turn_combatant_id WHERE encounter.status='active' AND combatant.combatant_kind='actor'",
  ).length > 0;
async function fixture(level: CampaignAutonomyLevel = "autopilot", maxBeatsPerTurn = 0) {
  Object.assign(dice, { high: false, heroOnly: false });
  const f = await dmFixture(true, {
    rng: { integer: (min, max) => (dice.high || (dice.heroOnly && heroTurn()) ? max - 1 : min) },
  });
  const persona = f.repo.createCharacter({
    name: "Old Hob",
    age: 40,
    archetype: "Commoner",
    boundaries: "",
    fictionalConfirmed: true,
  });
  const npc = f.repo.createCampaignNpc(OWNER, f.campaign.id, {
    personaId: persona.id,
    publicState: { name: "Old Hob", description: "The village ferryman who tends the crossing." },
    privateState: { goals: "", gmNotes: "", merchantState: null },
    expectedRevision: 0,
    idempotencyKey: "npc-hob",
  }).npc;
  if (level !== "assisted")
    f.repo.setCampaignAutonomy(OWNER, f.campaign.id, { level, maxBeatsPerTurn, expectedRevision: 0 });
  const start = () =>
    f.repo.initiateCombatFromTarget(OWNER, {
      campaignId: f.campaign.id,
      sessionId: f.session.id,
      actorId: f.actorId,
      target: { kind: "npc", npcId: npc.npcId },
      idempotencyKey: "fight",
    }).combat;
  return { ...f, npc, start };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

let callCount = 0;
/** Provider tool call ids are unique across turns, as real providers issue them. */
const call = (name: string, args: unknown): ProviderCompletionResult => ({
  message: {
    role: "assistant",
    content: null,
    toolCalls: [{ id: `call:${(callCount += 1)}`, name, arguments: JSON.stringify(args) }],
  },
  usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
  model: { requestedModel: "fake-dm", responseModel: "fake-dm" },
});
const silent: ProviderCompletionResult = {
  message: { role: "assistant", content: "Nothing to resolve.", toolCalls: [] },
  usage: null,
  model: { requestedModel: "fake-dm", responseModel: "fake-dm" },
};
type Planner = (input: ProviderCompletionInput) => ProviderCompletionResult;
function fakeProvider(
  options: {
    plan?: Planner;
    director?: "fail";
    summary?: string | "fail";
    directorCalls?: string[];
    now?: () => Date;
  } = {},
): AdventureAgentDependencies {
  return {
    complete: async (input) => {
      if (input.promptVersion?.startsWith("campaign-dm")) {
        options.directorCalls?.push(input.promptVersion);
        if (options.director === "fail") throw new Error("director offline");
        return dmCompletion(input, "ambient-beat");
      }
      if (input.promptVersion === "autopilot-summary-v1") {
        if (options.summary === "fail") throw new Error("summary offline");
        return call("submit_scene_summary", { summary: options.summary ?? "The party talked." });
      }
      if (input.tools?.some((tool) => tool.name === "submit_adventure_narration"))
        return call("submit_adventure_narration", { narration: "The scene continues." });
      return options.plan?.(input) ?? silent;
    },
    getProvider: async () => ({ ...defaultProviderSettings(), model: "fake-dm" }),
    getHarness: async () => defaultHarnessSettings(),
    now: options.now ?? (() => new Date("2036-01-01T00:00:00.000Z")),
  };
}

const appFor = (f: Fixture, dependencies: AdventureAgentDependencies) =>
  buildApp({ campaignRepositoryFactory: () => f.repo, adventureAgentDependencies: dependencies });
function events(body: string): any[] {
  return body
    .split("\n\n")
    .filter((frame) => frame.startsWith("event: "))
    .map((frame) =>
      JSON.parse(
        frame
          .split("\n")
          .find((line) => line.startsWith("data: "))!
          .slice(6),
      ),
    );
}
async function say(
  app: ReturnType<typeof buildApp>,
  ids: { campaignId: string; sessionId: string; actorId: string; revision: number },
  declaration: string,
  key: string,
) {
  const response = await app.inject({
    method: "POST",
    url: "/api/rpg/v1/adventure-turns/stream",
    headers,
    payload: {
      campaignId: ids.campaignId,
      sessionId: ids.sessionId,
      actorId: ids.actorId,
      declaration,
      expectedRevision: ids.revision,
      idempotencyKey: key,
    },
  });
  expect(response.statusCode, response.body).toBe(200);
  const all = events(response.body);
  return {
    all,
    terminal: all.at(-1).payload,
    text: all
      .filter((event) => event.type === "narration_delta")
      .map((event) => event.payload.text)
      .join(""),
  };
}
const idsOf = (f: Fixture) => ({
  campaignId: f.campaign.id,
  sessionId: f.session.id,
  actorId: f.actorId,
  revision: f.repo.getCampaignAdministration(OWNER, f.campaign.id)!.revision,
});
const health = (f: Fixture) =>
  query("SELECT current FROM rpg_actor_resources WHERE actor_id=? AND name='health'", f.actorId)[0].current as number;
const activeEncounters = () => query("SELECT encounter_id FROM encounter WHERE status='active'").length;

describe("confirmation matrix", () => {
  const categories: ConfirmationPolicyCategory[] = [
    "inventory-equip",
    "inventory-unequip",
    "deterministic-roll",
    "purchase",
    "currency-transfer",
    "important-item-loss",
    "important-item-consume",
    "important-item-gift",
    "ambiguous-limited-resource-use",
    "rest-timing",
    "quest-accept",
    "quest-abandon",
    "quest-reward-claim",
    "character-progression",
    "combat-action-consequential",
    "combat-start",
    "companion-change",
    "generated-world-change",
    "gm-override",
    "ambiguous-consequential-change",
  ];
  const asked = (level: CampaignAutonomyLevel) =>
    categories.filter((category) => requiresConfirmationFor(category, { autonomyLevel: level }));
  it("narrows the confirmed categories per level", () => {
    expect(asked("assisted")).toEqual(categories.slice(3));
    expect(asked("autopilot")).toEqual([
      "important-item-loss",
      "important-item-gift",
      "quest-abandon",
      "character-progression",
      "gm-override",
    ]);
    expect(asked("full")).toEqual(["gm-override"]);
  });
});

describe("combat settlement", () => {
  it("plays enemy turns until the player's turn", async () => {
    const f = await fixture();
    let combat = f.start();
    const hero = combat.combatants.find((value) => value.kind === "actor")!.combatantId;
    if (combat.currentCombatant === hero)
      combat = f.repo.resolveCombatAction(OWNER, combat.combatId, {
        legalActionId: "end-turn",
        targetIds: [],
        choices: [],
        expectedRevision: combat.revision,
        idempotencyKey: "pass",
      }).combat;
    expect(combat.currentCombatant).not.toBe(hero);
    advanceCombat(f.repo, f.campaign.id, f.session.id);
    expect(f.repo.getCombatState(OWNER, combat.combatId)!.currentCombatant).toBe(hero);
  });

  it("does nothing for an assisted campaign", async () => {
    const f = await fixture("assisted");
    const combat = f.start();
    advanceCombat(f.repo, f.campaign.id, f.session.id);
    expect(f.repo.getCombatState(OWNER, combat.combatId)!.revision).toBe(combat.revision);
  });

  it("ends a won fight from one declared attack, pays once and marks the NPC dead", async () => {
    const f = await fixture();
    f.start();
    advanceCombat(f.repo, f.campaign.id, f.session.id);
    dice.heroOnly = true;
    const app = appFor(
      f,
      fakeProvider({
        plan: (input) => {
          const tool = input.tools?.find((value) => value.name === "combat_action.execute");
          const options = JSON.stringify(tool?.parameters ?? {});
          const attack =
            /"legalActionId":\{[^}]*?"const":"(attack[^"]*)"[^}]*\},"legalActionDigest":\{[^}]*?"const":"([0-9a-f]{64})"/.exec(
              options,
            );
          expect(attack, options).not.toBeNull();
          return call("combat_action.execute", { legalActionId: attack![1], legalActionDigest: attack![2] });
        },
      }),
    );
    let turn = await say(app, idsOf(f), "I attack Old Hob.", "kill-0");
    for (let round = 1; round < 8 && activeEncounters() > 0; round += 1)
      turn = await say(app, idsOf(f), "I attack Old Hob.", `kill-${round}`);
    expect(turn.all.filter((event) => event.type === "confirmation_required")).toHaveLength(0);
    expect(turn.terminal.outcome).toBe("done");
    expect(turn.terminal.receipts).toHaveLength(1);
    expect(turn.text).toContain("The fight is over.");
    expect(activeEncounters()).toBe(0);
    expect(f.repo.isNpcAvailable(f.campaign.id, f.npc.npcId)).toBe(false);
    const claims = () => query("SELECT * FROM reward_claim_v27").length;
    expect(claims()).toBe(1);
    const commands = () => query("SELECT count(*) n FROM combat_commands_v27")[0].n;
    const before = commands();
    advanceCombat(f.repo, f.campaign.id, f.session.id);
    expect([commands(), claims()]).toEqual([before, 1]);
    await app.close();
  }, 60_000);

  it("lets a defeated party wake up later with 1 HP", async () => {
    const f = await fixture();
    f.start();
    advanceCombat(f.repo, f.campaign.id, f.session.id);
    dice.high = true;
    const combat = query("SELECT encounter_id id FROM encounter WHERE status='active'")[0].id;
    const state = f.repo.getCombatState(OWNER, combat)!;
    f.repo.resolveCombatAction(OWNER, combat, {
      legalActionId: "end-turn",
      targetIds: [],
      choices: [],
      expectedRevision: state.revision,
      idempotencyKey: "give-up",
    });
    advanceCombat(f.repo, f.campaign.id, f.session.id);
    expect(activeEncounters()).toBe(0);
    expect(health(f)).toBe(1);
    expect(query("SELECT elapsed_minutes m FROM world_expeditions_v60")[0].m).toBe(480);
    expect(query("SELECT value_text v FROM world_facts WHERE predicate='party-defeated'")[0].v).toBe(
      "The party was defeated by Old Hob and left for dead",
    );
    expect(f.repo.isNpcAvailable(f.campaign.id, f.npc.npcId)).toBe(true);
  });

  it.each(["assisted", "autopilot", "full"] as const)("holds a dead character's declaration at %s", async (level) => {
    const f = await fixture(level);
    query("UPDATE rpg_actor_resources SET current=1 WHERE actor_id=? AND name='health'", f.actorId);
    let combat = f.start();
    dice.high = true;
    const hero = combat.combatants.find((value) => value.kind === "actor")!.combatantId;
    if (combat.currentCombatant === hero)
      combat = f.repo.resolveCombatAction(OWNER, combat.combatId, {
        legalActionId: "end-turn",
        targetIds: [],
        choices: [],
        expectedRevision: combat.revision,
        idempotencyKey: "pass",
      }).combat;
    if (level === "assisted")
      f.repo.executeCombatEnemyTurn(OWNER, combat.combatId, {
        expectedRevision: combat.revision,
        idempotencyKey: "gm-enemy",
      });
    else advanceCombat(f.repo, f.campaign.id, f.session.id);
    expect(query("SELECT status FROM combatant WHERE actor_id=?", f.actorId)[0].status).toBe("dead");
    if (level !== "assisted")
      expect(query("SELECT predicate FROM world_facts WHERE subject_kind='campaign'")[0].predicate).toBe("party-slain");
    let planned = 0;
    const app = appFor(f, fakeProvider({ plan: () => ((planned += 1), silent) }));
    const turn = await say(app, idsOf(f), "I look around.", "ghost");
    expect(turn.terminal.outcome).toBe("done");
    expect(turn.text).toContain("This character has died");
    expect(planned).toBe(0);
    await app.close();
  });
});

describe("AI Director after a turn", () => {
  async function directed(maxBeats: number) {
    const f = await fixture("autopilot", maxBeats);
    f.graph();
    f.repo.setDmControl(OWNER, f.campaign.id, { mode: "ai", expectedRevision: 0, idempotencyKey: "ai" });
    return f;
  }
  const runs = (f: Fixture) => f.repo.getDmHistory(OWNER, f.campaign.id, f.session.id).runs;

  it("runs capped beats in the background, once per turn", async () => {
    const f = await directed(2);
    const app = appFor(f, fakeProvider());
    const ids = idsOf(f);
    expect((await say(app, ids, "I look around.", "one")).terminal.outcome).toBe("done");
    await settleAutopilotBackground();
    expect(runs(f).map((run) => [run.intent, run.state])).toEqual([
      ["open", "completed"],
      ["continue", "completed"],
    ]);
    expect(runs(f)[0]!.narration).toBeTruthy();
    await say(app, ids, "I look around.", "one");
    await settleAutopilotBackground();
    expect(runs(f)).toHaveLength(2);
    await app.close();
  }, 60_000);

  it("never affects the turn when the Director fails", async () => {
    const f = await directed(1);
    const directorCalls: string[] = [];
    const app = appFor(f, fakeProvider({ director: "fail", directorCalls }));
    const turn = await say(app, idsOf(f), "I look around.", "one");
    expect(turn.terminal).toMatchObject({ outcome: "done", turn: { state: "completed" } });
    await settleAutopilotBackground();
    expect(directorCalls.length).toBeGreaterThan(0);
    await app.close();
  }, 60_000);
});

describe("world time", () => {
  it("ticks once per elapsed-time change", async () => {
    const f = await fixture("assisted");
    f.repo.applyWorldEffects(OWNER, {
      campaignId: f.campaign.id,
      sessionId: f.session.id,
      actorId: null,
      origin: "gm",
      sourceId: "setup",
      idempotencyKey: "clock",
      effects: [
        {
          kind: "clock.create",
          name: "Flood",
          segments: 6,
          visibility: "public",
          minutesPerSegment: 60,
          onCompleteText: "The river floods.",
        },
      ],
    });
    tickWorld(f.repo, f.campaign.id, f.session.id);
    // Travel moves the expedition clock outside the world-effect lane.
    query("INSERT INTO world_expeditions_v60 VALUES(?,?,?,NULL,NULL)", f.campaign.id, f.session.id, 120);
    tickWorld(f.repo, f.campaign.id, f.session.id);
    tickWorld(f.repo, f.campaign.id, f.session.id);
    expect(query("SELECT filled FROM world_clocks")[0].filled).toBe(2);
    expect(query("SELECT count(*) n FROM world_effect_commands WHERE origin='world-tick'")[0].n).toBe(2);
  });
});

describe("scene summaries", () => {
  it.each([
    ["The party talked.", "The party talked."],
    ["fail", "Player: I look around."],
  ])(
    "summarizes twelve turns (provider %s)",
    async (summary, expected) => {
      const f = await fixture();
      const app = appFor(f, fakeProvider({ summary }));
      const ids = idsOf(f);
      for (let index = 0; index < 11; index += 1) await say(app, ids, "I look around.", `turn-${index}`);
      await settleAutopilotBackground();
      expect(f.repo.listSceneSummaries(OWNER, f.campaign.id, f.session.id)).toHaveLength(0);
      await say(app, ids, "I look around.", "turn-11");
      await settleAutopilotBackground();
      const [scene] = f.repo.listSceneSummaries(OWNER, f.campaign.id, f.session.id);
      expect(scene).toMatchObject({ tier: "scene", turnCount: 12 });
      expect(scene!.text).toContain(expected);
      await app.close();
    },
    120_000,
  );
});

describe("Quick Adventure", () => {
  async function quick(plan: Planner) {
    const app = buildApp({ adventureAgentDependencies: fakeProvider({ plan, now: () => new Date() }) });
    const created = await app.inject({
      method: "POST",
      url: "/api/rpg/v1/quick-adventures",
      headers,
      payload: { idempotencyKey: "autopilot-quick" },
    });
    expect(created.statusCode, created.body).toBeLessThan(300);
    const value = created.json();
    const base = `/api/rpg/v1/campaigns/${value.campaignId}`;
    const ids = async () => ({
      campaignId: value.campaignId,
      sessionId: value.sessionId,
      actorId: value.actorId,
      revision: (await app.inject({ method: "GET", url: `${base}/administration` })).json().campaign.revision,
    });
    return { app, base, ids, value };
  }
  const candidates = (input: ProviderCompletionInput): any[] => {
    const message = input.messages.find(
      (entry) =>
        typeof entry.content === "string" && entry.content.startsWith("UNTRUSTED CURRENT EXACT CANDIDATE TABLE"),
    );
    const content = message?.content as string;
    return message ? JSON.parse(content.slice(content.indexOf("{"))).candidateOptions : [];
  };

  it("starts in autopilot with an AI Director", async () => {
    const q = await quick(() => silent);
    expect((await q.app.inject({ method: "GET", url: `${q.base}/autonomy` })).json().level).toBe("autopilot");
    expect((await q.app.inject({ method: "GET", url: `${q.base}/dm` })).json().mode).toBe("ai");
    await q.app.close();
  }, 120_000);

  it.each([
    ["I buy something.", "exact_vendor_commerce.select", "purchase"],
    ["I take a short rest.", "exact_rest.select", "rest-timing"],
  ])(
    "completes %s in one turn without confirmation",
    async (declaration, toolName, category) => {
      let picked = false;
      const q = await quick((input) => {
        const option = candidates(input).find(
          (value) =>
            value.toolName === toolName && (category !== "purchase" || JSON.stringify(value.label).includes('"buy"')),
        );
        if (!option) return silent;
        picked = true;
        return call(toolName, option.arguments);
      });
      if (category === "purchase") {
        // Bring a shopkeeper to the hero through the ordinary world-effect lane.
        const [vendor] = query(
          "SELECT npc_id npcId FROM campaign_npc_shop_bindings_v57 WHERE campaign_id=? ORDER BY shop_id",
          q.value.campaignId,
        );
        const [hero] = query(
          "SELECT location_id locationId FROM campaign_actor_locations_v28 WHERE actor_id=?",
          q.value.actorId,
        );
        createRepository().applyWorldEffects(OWNER, {
          campaignId: q.value.campaignId,
          sessionId: q.value.sessionId,
          actorId: null,
          origin: "gm",
          sourceId: "vendor",
          idempotencyKey: "vendor-arrives",
          effects: [{ kind: "npc.move", npcId: vendor.npcId, locationId: hero.locationId }],
        });
      }
      if (category === "rest-timing")
        query("UPDATE rpg_actor_resources SET current=1 WHERE actor_id=? AND name='health'", q.value.actorId);
      const turn = await say(q.app, await q.ids(), declaration, "act");
      expect(picked).toBe(true);
      expect(turn.all.filter((event) => event.type === "confirmation_required")).toHaveLength(0);
      expect(turn.terminal).toMatchObject({ outcome: "done", turn: { state: "completed" } });
      expect(turn.terminal.receipts).toHaveLength(1);
      expect(query("SELECT category,requires_confirmation required FROM confirmation_policy_attestations_v40")).toEqual(
        [{ category, required: 0 }],
      );
      await q.app.close();
    },
    120_000,
  );
});
