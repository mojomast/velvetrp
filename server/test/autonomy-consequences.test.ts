/** What a declaration costs: strangers who answer, wounds, lasting conditions and money. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WorldEffect } from "@velvet/contracts";
import { itemRowMatters, powerRowMatters, questRowMatters, travelRowMatters } from "../src/agent/relevantRows.js";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { orchestrateCampaignDmBeat } from "../src/agent/campaignDmOrchestrator.js";
import { defaultHarnessSettings, defaultProviderSettings } from "../src/defaults.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { dmCompletion } from "./fixtures/dmCampaign.js";
import { skillNamed } from "../src/repo/adventureCheckRepo.js";
import { hamperedMode } from "../src/repo/worldState/actorCondition.js";
import { narrationGateFailure, withArrivalProse } from "../src/routes/rpg/v1/adventureTurns.js";
import { LongrunGame, execute, query, type RulingSpec } from "./fixtures/longrunCampaign.js";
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

async function start(level: "autopilot" | "full" = "full") {
  const game = new LongrunGame();
  await game.start();
  execute("UPDATE campaign_autonomy SET level=? WHERE campaign_id=?", level, game.campaignId);
  const automatic = (text: string, ...effects: WorldEffect[]) =>
    game.play(text, { tag: "x", ruling: { kind: "automatic", summary: "You try it.", onSuccess: () => effects } });
  const certainCheck = (text: string, ...effects: WorldEffect[]) =>
    game.play(text, {
      tag: "x",
      ruling: {
        kind: "check",
        summary: "You try it.",
        check: { ability: "wisdom", skill: null, difficulty: "medium", mode: "normal" },
        onSuccess: () => effects,
        onFailure: () => effects,
      } as RulingSpec,
    });
  const health = () =>
    query<{ current: number; max: number }>(
      "SELECT current,max FROM rpg_actor_resources WHERE actor_id=? AND name='health'",
      game.actorId,
    )[0]!;
  const gold = () =>
    query<{ n: number }>("SELECT balance_minor n FROM rpg_wallets_v25 WHERE actor_id=?", game.actorId)[0]?.n ?? 0;
  const facts = () =>
    query<{ predicate: string }>(
      "SELECT predicate FROM world_facts WHERE subject_id=? AND superseded_at IS NULL",
      game.actorId,
    ).map((row) => row.predicate);
  const lastEffects = () =>
    JSON.parse(
      query<{ json: string }>("SELECT result_json json FROM turn_attempt_executions ORDER BY rowid DESC LIMIT 1")[0]!
        .json,
    ) as { applied: { summary: string }[]; rejected: { reason: string; playerNotice?: string }[] };
  const attitude = () => query("SELECT trust FROM campaign_npc_relationships_v32 WHERE actor_id=?", game.actorId);
  return { game, automatic, certainCheck, health, gold, facts, lastEffects, attitude };
}

describe("a stranger answers", () => {
  it("introduces the person and lets the same turn reach the narrator with the question", async () => {
    const { game } = await start();
    const before = query("SELECT npc_id FROM campaign_npcs_v28").length;
    const turn = await game.play("I ask the stable boy his name", {
      tag: "talk",
      ruling: { kind: "conversation", summary: "You ask." },
    });
    const names = query<{ name: string }>("SELECT public_name name FROM campaign_npcs_v28").map((row) => row.name);
    expect(names).toHaveLength(before + 1);
    expect(names).toContain("stable boy");
    expect(turn.narration).not.toMatch(/a new face appears/i);
    expect(game.lastPrompt("adventure-planning-v1")!.text).toContain("stable boy");
    await game.app.close();
  }, 60_000);
});

describe("wounds", () => {
  it("rolls harm on the server, says so, and never kills", async () => {
    const { game, automatic, health, lastEffects } = await start();
    const { max } = health();
    await automatic("I leap from the tower", { kind: "actor.harm", severity: "serious" });
    const after = health().current;
    expect(after).toBeLessThan(max);
    expect(after).toBeGreaterThanOrEqual(1);
    expect(lastEffects().applied[0]!.summary).toContain(`loses ${max - after} hit points (${after} of ${max} left)`);
    for (let index = 0; index < 4; index++)
      await automatic("I leap from the tower again", { kind: "actor.harm", severity: "deadly" });
    expect(health().current).toBe(1);
    expect(lastEffects().rejected[0]!.playerNotice).toMatch(/barely standing/);
    await game.app.close();
  }, 60_000);

  it("heals only on a check, and only once an hour", async () => {
    const { game, automatic, certainCheck, health, lastEffects } = await start();
    execute("UPDATE rpg_actor_resources SET current=1 WHERE actor_id=? AND name='health'", game.actorId);
    await automatic("I bandage my wounds", { kind: "actor.heal", amount: "minor" });
    expect(health().current).toBe(1);
    let healed = 1;
    // Only a success may heal, so try until the honest dice allow it.
    for (let index = 0; index < 40 && healed === 1; index++) {
      await certainCheck("I bandage my wounds", { kind: "actor.heal", amount: "minor" });
      healed = health().current;
    }
    expect(healed).toBeGreaterThan(1);
    for (let index = 0; index < 40 && !lastEffects().rejected.length; index++)
      await certainCheck("I bandage them again", { kind: "actor.heal", amount: "minor" });
    expect(lastEffects().rejected[0]!.playerNotice).toMatch(/already been tended/);
    expect(health().current).toBe(healed);
    await game.app.close();
  }, 120_000);

  it("is stated truthfully by the narrator, or not at all", () => {
    const receipt = {
      kind: "attempt" as const,
      summary: "You leap from the tower.",
      ruling: "automatic" as const,
      check: null,
      effects: ["Mira loses 4 hit points (6 of 10 left)"],
      effectKinds: ["actor.harm" as const],
      occurredAt: "2036-01-01T00:00:00.000Z",
    };
    const gate = (text: string) => narrationGateFailure(text, [receipt] as never);
    expect(gate("You leap from the tower and Mira loses 4 hit points, with 6 of 10 left.")).toBeNull();
    expect(gate("You leap from the tower and Mira loses 9 hit points.")).toBe("unsupported-vitals");
  });
});

describe("lasting conditions", () => {
  it("makes checks harder until time cures it, and an early cure cancels the timer", async () => {
    const { game, automatic, facts, lastEffects } = await start();
    const poison: WorldEffect = { kind: "condition.set", actorId: "invented", condition: "poisoned", minutes: 60 };
    await automatic("I drink the murky vial", poison);
    expect(facts()).toContain("condition-poisoned");
    await automatic("I look for shade", { kind: "condition.clear", actorId: "invented", condition: "poisoned" });
    expect(facts()).not.toContain("condition-poisoned");
    expect(query("SELECT 1 FROM world_scheduled_events WHERE status='pending'")).toEqual([]);
    await automatic("I drink the murky vial", poison);
    await automatic("I drink it once more", poison);
    expect(lastEffects().rejected[0]!.reason).toMatch(/already/);
    expect(game.lastPrompt("adventure-planning-v1")!.text).toMatch(/conditions\\*":\[\\*"poisoned/);
    await automatic("I wait it out", { kind: "time.advance", minutes: 90 });
    expect(facts()).not.toContain("condition-poisoned");
    await game.app.close();
  }, 60_000);

  it.each([
    [["poisoned"], "charisma", "normal", "disadvantage"],
    [["poisoned"], "charisma", "advantage", "normal"],
    [["injured-leg"], "dexterity", "normal", "disadvantage"],
    [["injured-leg"], "wisdom", "normal", "normal"],
    [[], "wisdom", "advantage", "advantage"],
  ] as const)("%s hampers %s from %s to %s", (conditions, ability, mode, expected) => {
    expect(hamperedMode(conditions, ability, mode)).toBe(expected);
  });
});

describe("a deed the model calls conversation", () => {
  it("is asked about once more and then really happens", async () => {
    const { game, health, lastEffects } = await start();
    await game.play("I leap off the highest roof", {
      tag: "x",
      ruling: { kind: "conversation", summary: "You leap." },
      retry: {
        kind: "automatic",
        summary: "You leap.",
        onSuccess: () => [{ kind: "actor.harm", severity: "minor" }],
      },
    });
    expect(game.lastPrompt("attempt-ruling-v1")!.text).toContain("conversation is not available");
    expect(lastEffects().applied).toHaveLength(1);
    expect(health().current).toBeLessThan(health().max);
    await game.app.close();
  }, 60_000);
});

describe("a check the model labels loosely", () => {
  it.each([
    ["Persuasion", "persuasion"],
    ["sleight-of-hand", "sleight of hand"],
    ["Dexterity (Stealth)", "stealth"],
  ])("%s is a skill", (said, meant) => {
    expect(skillNamed(said)![1].toLowerCase()).toBe(meant);
  });

  it("is always rolled: the action is never lost to a label", async () => {
    const { game } = await start();
    const checks = [
      { ability: "charisma", skill: "Persuasion", difficulty: "Medium", mode: "Normal" },
      { ability: "Dexterity", skill: "Dexterity (Acrobatics)", difficulty: "very easy", mode: "normal" },
      { ability: "strength", skill: "Barrel Lifting", difficulty: "hard", mode: "normal" },
      { ability: "wisdom", skill: "", difficulty: "easy", mode: "normal" },
    ];
    for (const [index, check] of checks.entries()) {
      await game.play("I hide the sword in a barrel", {
        tag: "x",
        ruling: { kind: "check", summary: "You try it. ".repeat(30), check } as unknown as RulingSpec,
      });
      expect(query("SELECT 1 FROM turn_attempt_executions")).toHaveLength(index + 1);
    }
    await game.app.close();
  }, 90_000);
});

describe("an ordinary trip with a companion", () => {
  const trip = async (declaration: string) => {
    const { game } = await start();
    const where = () =>
      query<{ id: string }>(
        "SELECT location_id id FROM campaign_actor_locations_v28 WHERE campaign_id=? ORDER BY actor_id",
        game.campaignId,
      ).map((row) => row.id);
    const minutes = () => query<{ n: number }>("SELECT elapsed_minutes n FROM world_expeditions_v60")[0]?.n ?? 0;
    const [home, clock] = [where(), minutes()];
    expect(new Set(home).size).toBe(1);
    const turn = await game.play(declaration, {
      tag: "travel",
      candidate: { toolName: "exact_actor_travel.select", keyword: "slake market" },
    });
    const planned = game.lastPrompt("adventure-planning-v1") !== undefined;
    await game.app.close();
    return { home, after: where(), minutes: minutes() - clock, planned, turn };
  };

  // The server resolves the first by itself; the model picks the trip for the second.
  it.each([
    ["I go to Slake Market", false],
    ["I go shopping for a snack at the slake market", true],
  ])(
    "%s takes both heroes, in one journey that costs one hour",
    async (declaration, planned) => {
      const result = await trip(declaration);
      expect(result.planned).toBe(planned);
      expect(result.turn.outcome).toBe("done");
      expect(new Set(result.after).size).toBe(1);
      expect(result.after[0]).not.toBe(result.home[0]);
      expect(result.minutes).toBe(60);
    },
    60_000,
  );
});

describe("someone the hero recruits", () => {
  it("travels along on every kind of trip, and leaves once trust is gone", async () => {
    const { game, automatic, lastEffects } = await start();
    const npc = query<{ id: string; name: string }>(
      `SELECT npc_id id,name FROM (SELECT npc_id,campaign_id,public_name name FROM campaign_npcs_v28) WHERE campaign_id=? LIMIT 1`,
      game.campaignId,
    )[0]!;
    const hero = query<{ id: string }>(
      "SELECT location_id id FROM campaign_actor_locations_v28 WHERE campaign_id=? AND actor_id=?",
      game.campaignId,
      game.actorId,
    )[0]!.id;
    createRepository().applyWorldEffects("local-owner", {
      campaignId: game.campaignId,
      sessionId: game.sessionId,
      actorId: null,
      origin: "gm",
      sourceId: "bring",
      idempotencyKey: "bring",
      effects: [{ kind: "npc.move", npcId: npc.id, locationId: hero }],
    });
    const together = () => {
      const at = query<{ id: string }>(
        `SELECT location_id id FROM campaign_npc_presence_v43 WHERE npc_id=? AND state='present'
        UNION SELECT location_id FROM campaign_actor_locations_v28 WHERE campaign_id=?`,
        npc.id,
        game.campaignId,
      );
      return at.length === 1;
    };
    expect(together()).toBe(true);
    await automatic(`I ask ${npc.name} to come with us`, { kind: "npc.join", npcId: npc.id });
    expect(lastEffects().applied[0]!.summary).toMatch(/now travels with/);

    // Resolved by the server without the model, then over two roads to a place that did not exist.
    await game.play("I go to Slake Market", { tag: "travel" });
    expect(together()).toBe(true);
    await automatic("I walk to the abandoned lighthouse", {
      kind: "party.travel",
      destination: "Abandoned Lighthouse",
    });
    expect(lastEffects().applied[0]!.summary).toContain(npc.name);
    expect(together()).toBe(true);

    const betray = { kind: "npc.attitude" as const, npcId: npc.id, actorId: game.actorId, affinity: 0, fear: 0 };
    const told = () =>
      lastEffects()
        .applied.map((entry) => entry.summary)
        .join();
    await automatic(`I rob ${npc.name}`, { ...betray, trust: -20 });
    // Nobody walks off without having said they might.
    expect(told()).toMatch(/is close to leaving/);
    expect(told()).not.toMatch(/no longer travels with/);
    await automatic(`I rob ${npc.name} again`, { ...betray, trust: -5 });
    expect(told()).toMatch(/no longer travels with/);
    await automatic(`I beg ${npc.name} to come back`, { kind: "npc.join", npcId: npc.id });
    expect(lastEffects().rejected[0]!.playerNotice).toMatch(/does not trust/);
    await automatic("I return to the market square", { kind: "party.travel", destination: "Slake Market" });
    expect(together()).toBe(false);
    await game.app.close();
  }, 90_000);
});

describe("a stranger the hero recruits", () => {
  it("is a passer-by of that place, and joins before the party sets off", async () => {
    const { game } = await start();
    const strangers = () =>
      query<{ id: string; name: string; place: string }>(
        `SELECT npc.npc_id id,npc.public_name name,presence.location_id place FROM campaign_npcs_v28 npc
        JOIN campaign_npc_presence_v43 presence USING(campaign_id,npc_id)
        WHERE npc.campaign_id=? AND npc.public_name LIKE 'passer-by%' AND presence.state='present' ORDER BY npc.rowid`,
        game.campaignId,
      );
    const hero = () =>
      query<{ id: string }>(
        "SELECT location_id id FROM campaign_actor_locations_v28 WHERE campaign_id=? AND actor_id=?",
        game.campaignId,
        game.actorId,
      )[0]!.id;
    const chat = { tag: "talk", ruling: { kind: "conversation" as const, summary: "You talk." } };
    await game.play("I ask the nearest person about their week", chat);
    await game.play("I go to Slake Market", { tag: "travel" });
    await game.play("I ask the friendliest person here about the weather", chat);
    expect(strangers().map((npc) => npc.name)).toEqual(["passer-by", "passer-by from Slake Market"]);
    const recruit = strangers()[1]!;
    await game.play("I ask the friendliest person here to walk with us to the abandoned lighthouse", {
      tag: "x",
      ruling: {
        kind: "automatic",
        summary: "You ask.",
        onSuccess: () => [
          { kind: "party.travel", destination: "Abandoned Lighthouse" },
          { kind: "npc.join", npcId: recruit.id },
        ],
      },
    });
    expect(strangers()[1]!.place).toBe(hero());
    expect(strangers()[1]!.place).not.toBe(recruit.place);
    expect(strangers()[0]!.place).not.toBe(hero());
    await game.app.close();
  }, 90_000);
});

describe("a won plea to come along", () => {
  it("is kept even when the ruling forgets to say so, and never after a lost roll", async () => {
    const { game } = await start();
    const joined = () => query("SELECT 1 FROM world_facts WHERE predicate='travels-with' AND superseded_at IS NULL");
    const ask = (difficulty: "very-easy" | "nearly-impossible") =>
      game.play("I ask the friendliest person here to come along and travel with us", {
        tag: "x",
        ruling: {
          kind: "check",
          summary: "You ask.",
          check: { ability: "charisma", skill: null, difficulty, mode: "normal" },
          onSuccess: () => [],
          onFailure: () => [],
        } as RulingSpec,
      });
    const outcome = () =>
      (
        JSON.parse(
          query<{ json: string }>(
            "SELECT result_json json FROM turn_attempt_executions ORDER BY rowid DESC LIMIT 1",
          )[0]!.json,
        ) as { result: { check: { outcome: string } } }
      ).result.check.outcome;
    await ask("nearly-impossible");
    expect(joined()).toHaveLength(outcome() === "failure" ? 0 : 1);
    for (let tries = 0; tries < 6 && !joined().length; tries += 1) {
      await ask("very-easy");
      expect(joined()).toHaveLength(outcome() === "failure" ? 0 : 1);
    }
    expect(joined()).toHaveLength(1);
    await game.app.close();
  }, 90_000);
});

describe("a trip to somewhere nobody prepared", () => {
  it("is never swapped for the road next door, and can be found again from two places away", async () => {
    expect(travelRowMatters("I walk to the abandoned lighthouse", "Slake-Head")).toBe(false);
    expect(travelRowMatters("I head to the market", "Slake Market")).toBe(true);
    expect(travelRowMatters("I go back the way I came", "Slake-Head")).toBe(true);
    const { game } = await start();
    await game.play("I walk to the abandoned lighthouse", {
      tag: "travel",
      candidate: { toolName: "exact_actor_travel.select", keyword: "slake" },
      ruling: {
        kind: "automatic",
        summary: "You set out.",
        onSuccess: () => [{ kind: "party.travel", destination: "Abandoned Lighthouse" }],
      },
    });
    const places = query<{ name: string }>(
      `SELECT place.public_name name FROM campaign_actor_locations_v28 here JOIN campaign_locations_v28 place
        USING(campaign_id,location_id) WHERE here.campaign_id=?`,
      game.campaignId,
    ).map((row) => row.name.toLowerCase());
    expect(places.length).toBeGreaterThan(1);
    expect(new Set(places)).toEqual(new Set(["abandoned lighthouse"]));
    // Away over two roads, then back by name: the server resolves both without asking the model.
    await game.play("I go to Slake Market", { tag: "travel" });
    const hours = query<{ n: number }>("SELECT elapsed_minutes n FROM world_expeditions_v60")[0]!.n;
    const back = await game.play("I walk to the abandoned lighthouse", { tag: "travel" });
    expect(back.receipts).toHaveLength(1);
    expect(query<{ n: number }>("SELECT elapsed_minutes n FROM world_expeditions_v60")[0]!.n - hours).toBe(120);
    await game.app.close();
  }, 60_000);
});

describe("a trip the Director makes happen", () => {
  it("brings the companions as well", async () => {
    const { game } = await start();
    // The background Director stays out, so the beat below is the one that uses the declaration.
    execute("UPDATE campaign_autonomy SET max_beats_per_turn=0 WHERE campaign_id=?", game.campaignId);
    // The adventure's prepared fight would otherwise be the only thing on offer.
    const fight = query<{ id: string; revision: number }>(
      `SELECT encounter_id id,revision FROM encounter JOIN combat_mutation_revisions_v27 USING(encounter_id)
        WHERE status='preparing'`,
    )[0];
    if (fight)
      createRepository().cancelPreparingEncounter("local-owner", fight.id, {
        expectedRevision: fight.revision,
        idempotencyKey: "cancel-prepared-fight",
      });
    await game.play("I walk to the glassblower's district", {
      tag: "travel",
      ruling: { kind: "conversation", summary: "You think about it." },
    });
    const repo = createRepository();
    const turnId = query<{ id: string }>("SELECT id FROM adventure_turns ORDER BY rowid DESC LIMIT 1")[0]!.id;
    const run = repo.openDmBeat("local-owner", game.campaignId, game.sessionId, {
      intent: "continue",
      expectedModeRevision: repo.getDmControl("local-owner", game.campaignId).revision,
      idempotencyKey: "companions-beat",
      evidenceTurnId: turnId,
    });
    await orchestrateCampaignDmBeat(repo, "local-owner", run.runId, {
      complete: async (input) => dmCompletion(input, "materialize-location"),
      getProvider: async () => ({ ...defaultProviderSettings(), model: "fake" }),
      getHarness: async () => defaultHarnessSettings(),
      now: () => new Date(),
    });
    expect(
      repo.getDmRun("local-owner", game.campaignId, game.sessionId, run.runId).receipts.map(({ action }) => action),
    ).toEqual(["materialize-location"]);
    const places = query<{ name: string }>(
      `SELECT place.public_name name FROM campaign_actor_locations_v28 here JOIN campaign_locations_v28 place
        USING(campaign_id,location_id) WHERE here.campaign_id=?`,
      game.campaignId,
    ).map((row) => row.name);
    expect(places.length).toBeGreaterThan(1);
    expect(new Set(places).size).toBe(1);
    expect(places[0]).toMatch(/glassblower/i);
    await game.app.close();
  }, 60_000);
});

describe("prompt economy", () => {
  it("offers item, quest and attribute rows only when the declaration needs them", async () => {
    const { game, automatic } = await start();
    const planner = () => game.lastPrompt("adventure-planning-v1")!;
    await automatic("I whistle a tune");
    const idle = planner();
    expect(idle.tools).not.toContain("exact_inventory_action.select");
    expect(idle.tools).not.toContain("actor_attribute.set");
    expect(idle.tools).toContain("exact_actor_travel.select");
    await automatic("I drop my dagger");
    expect(planner().tools).toContain("exact_inventory_action.select");
    expect(idle.text.length).toBeLessThan(planner().text.length - 8_000);
    await game.app.close();
  }, 60_000);

  it.each([
    [itemRowMatters("I put on the helmet", "Rope"), true],
    [itemRowMatters("I polish the dagger", "Dagger"), true],
    [itemRowMatters("I whistle a tune", "Dagger"), false],
    [questRowMatters("I'll do it, count me in", "Cold Glass"), true],
    [questRowMatters("Tell me about the deep bore", "The Deep Bore"), true],
    [questRowMatters("I climb the roof", "The Deep Bore"), false],
  ])("row relevance %#", (actual, expected) => expect(actual).toBe(expected));
});

describe("money", () => {
  const purse = (actorId: string, amount: number) =>
    execute("UPDATE rpg_wallets_v25 SET balance_minor=? WHERE actor_id=?", amount, actorId);

  it("takes the coins, and grants nothing the character cannot pay for", async () => {
    const { game, automatic, gold, facts, lastEffects } = await start();
    purse(game.actorId, 15);
    const key: WorldEffect = { kind: "item.gain", label: "gate key", quantity: 1 };
    await automatic("I bribe the porter with 10 gold", key, { kind: "money.pay", amount: 10 });
    expect(gold()).toBe(5);
    expect(facts()).toContain("carries-gate-key");
    await automatic(
      "I buy a horse",
      { kind: "item.gain", label: "grey horse", quantity: 1 },
      { kind: "money.pay", amount: 40 },
    );
    expect(gold()).toBe(5);
    expect(facts()).not.toContain("carries-grey-horse");
    expect(lastEffects().rejected[0]!.playerNotice).toMatch(/cannot pay 40/);
    expect(query("SELECT delta_minor d FROM rpg_currency_ledger_v25 WHERE reason='ruled-payment'")).toEqual([
      { d: -10 },
    ]);
    await game.app.close();
  }, 60_000);

  it("asks before a large payment the player did not name, below full", async () => {
    const { game, automatic, gold, lastEffects } = await start("autopilot");
    purse(game.actorId, 2000);
    await automatic("I hire the whole crew", { kind: "money.pay", amount: 1500 });
    expect(gold()).toBe(2000);
    expect(lastEffects().rejected[0]!.playerNotice).toMatch(/Nothing was paid.*1500/);
    await automatic("I pay 1,500 gold to hire the whole crew", { kind: "money.pay", amount: 1500 });
    expect(gold()).toBe(500);
    await game.app.close();
  }, 60_000);

  it("never hands out money without a successful check", async () => {
    const { game, automatic, gold } = await start();
    const before = gold();
    await automatic("I find a purse of gold", { kind: "money.gain", amount: 50 });
    expect(gold()).toBe(before);
    await game.app.close();
  }, 60_000);
});

describe("going somewhere", () => {
  const travel = (destination: string): WorldEffect => ({ kind: "party.travel", destination });
  const setUp = async () => {
    const played = await start();
    const { game } = played;
    const placeOf = (actorId: string) =>
      query<{ name: string }>(
        `SELECT place.public_name name FROM campaign_actor_locations_v28 at JOIN campaign_locations_v28 place
        USING(campaign_id,location_id) WHERE at.actor_id=?`,
        actorId,
      )[0]!.name;
    const ally = query<{ id: string }>(
      "SELECT actor_id id FROM campaign_actor_locations_v28 WHERE campaign_id=? AND actor_id<>?",
      game.campaignId,
      game.actorId,
    )[0]!.id;
    const places = () => query("SELECT 1 FROM campaign_locations_v28").length;
    return { ...played, placeOf, ally, places };
  };

  it("creates the place once, brings the companion, and leaves a way back", async () => {
    const { game, automatic, placeOf, ally, places, lastEffects } = await setUp();
    const [home, before] = [placeOf(game.actorId), places()];
    await automatic("I walk to the abandoned lighthouse", travel("the abandoned lighthouse"));
    expect(lastEffects().rejected).toEqual([]);
    expect(placeOf(game.actorId)).toBe("abandoned lighthouse");
    expect(placeOf(ally)).toBe("abandoned lighthouse");
    expect(places()).toBe(before + 1);
    expect(lastEffects().applied[0]!.summary).toMatch(/ and .+ travel to abandoned lighthouse$/);
    await automatic("I go back the way I came", travel(home));
    expect(lastEffects().rejected).toEqual([]);
    expect(placeOf(game.actorId)).toBe(home);
    await automatic("I return to the lighthouse", travel("lighthouse"));
    expect(placeOf(game.actorId)).toBe("abandoned lighthouse");
    expect(places()).toBe(before + 1);
    await game.app.close();
  }, 90_000);

  it("makes one journey a turn, reveals no hidden place, and never leaves a fight", async () => {
    const { game, automatic, placeOf, places, lastEffects } = await setUp();
    const [home, before] = [placeOf(game.actorId), places()];
    await automatic("I go here and there", travel("old mill"), travel("deep well"));
    expect(placeOf(game.actorId)).toBe("old mill");
    expect(places()).toBe(before + 1);
    await automatic("I go back", travel(home));
    execute(
      `UPDATE campaign_locations_v28 SET visibility='gm',public_name='Vault of Bone' WHERE location_id=(SELECT
      to_location_id FROM campaign_location_connections_v28 WHERE from_location_id=(SELECT location_id FROM
      campaign_actor_locations_v28 WHERE actor_id=?) AND to_location_id NOT IN (SELECT location_id FROM
      campaign_actor_locations_v28) ORDER BY 1 LIMIT 1)`,
      game.actorId,
    );
    await automatic("I look for a vault of bone", travel("vault of bone"));
    expect(placeOf(game.actorId)).toBe(home);
    expect(JSON.stringify(lastEffects())).not.toMatch(/vault/i);
    await game.app.close();
  }, 90_000);

  it("tells the ruling which heroes stand with the character", async () => {
    const { game, automatic, ally } = await setUp();
    await automatic("I climb onto the roof with my friend");
    expect(game.lastPrompt("adventure-planning-v1")!.text).toMatch(new RegExp(`companions[^\\]]*${ally}`));
    await game.app.close();
  }, 60_000);

  it("lets the narrator describe a journey only when one happened", () => {
    const receipt = (kinds: string[], effects: string[]) => ({
      kind: "attempt",
      summary: "You set out.",
      ruling: "automatic",
      check: null,
      effects,
      effectKinds: kinds,
    });
    const gate = (value: object) =>
      narrationGateFailure("You walk out along the shore road.", [value] as never, "abandoned lighthouse");
    expect(gate(receipt(["party.travel"], ["Mira travels to abandoned lighthouse"]))).toBeNull();
    expect(gate(receipt([], []))).toBe("unsupported-travel");
  });
});

describe("an arrival scene that never names the place", () => {
  const values = [{ kind: "travel", destination: "Slake Market" }] as never;
  // From a live game: the whole scene used to be thrown away for "You arrive at Slake Market."
  const scene =
    "The path gives up the empty ground for the market's noise. Glass chimes knock and shiver overhead; vinegar and " +
    "frying oil cut through the warm updraft rising off the grates, and a griddle-woman lifts her chin as you pass.";
  it("is kept and closed with the committed destination", () => {
    const kept = withArrivalProse(scene, values);
    expect(kept.startsWith(scene)).toBe(true);
    expect(narrationGateFailure(scene, values, "Slake Market")).toBe("grounding-mismatch");
    expect(narrationGateFailure(kept, values, "Slake Market")).toBeNull();
  });
  it("still refuses a wrong arrival, and leaves placeholders and named scenes alone", () => {
    const wrong = withArrivalProse(`${scene} You arrive at the Sunken Chapel.`, values);
    expect(narrationGateFailure(wrong, values, "Slake Market")).not.toBeNull();
    expect(withArrivalProse("You walk on.", values)).toBe("You walk on.");
    expect(withArrivalProse(`${scene} Slake Market hums.`, values)).toBe(`${scene} Slake Market hums.`);
  });
});

describe("the narration gate on real model prose", () => {
  const travel = [{ kind: "travel", destination: "Slake Market" }] as never;
  const attempt = [
    { kind: "attempt", summary: "x", ruling: "automatic", check: null, effects: [], effectKinds: ["fact.set"] },
  ] as never;
  const news = [
    {
      kind: "attempt",
      summary: "x",
      ruling: "automatic",
      check: null,
      effects: ["Meanwhile: Two men took guild coin on the steps."],
      effectKinds: ["plan.change"],
    },
  ] as never;
  it.each([
    [
      "The innkeeper turns to lift a kettle from the stove, and in that half-breath your fingers find the strings.",
      attempt,
    ],
    ["Slake Market opens up. The smell arrives first — frying oil, and the hot mineral breath of the dish.", travel],
    ["Slake Market is loud. \"I don't take a body's last coin for a mouthful,\" she says.", travel],
    ["You reach for the blade — but there is no one here to take it from.", attempt],
    ['Slake Market is quiet. "Mind the stair," they say, then look back at you, waiting.', travel],
    ["You leave the carter to his mug and ask the keeper which line she has stopped reading.", attempt],
    ["You leave the stamped brace lying on the bench, and the clerk looks at it.", attempt],
    ["You leave the name alone and ask only about the gauge.", attempt],
    ["The brace lies where you left it, and nobody here stops to watch you arrive.", attempt],
    ['She nods. "A margin of coin beside it, laid down before you walk."', attempt],
    ["Wren unclasps her hands. She takes up the chalk-stick and sets your name down on the slate.", attempt],
    ["You set your jaw and take the ladder-stair down with Orra at your heel.", attempt],
    ["Two men were seen on the steps, and each took guild coin in plain sight.", news],
  ])("keeps: %s", (text, values) => {
    expect(narrationGateFailure(text, values, "Slake Market")).toBeNull();
  });
  it.each([
    ["You go off the edge. Your Acrobatics check comes to 19, and the landing holds.", "check-outcome"],
    ["You rolled a 17 and the lock gives.", "check-outcome"],
    ["Your landing is clean. A Dexterity check, 24 against a hard 15: you come up on your feet.", "check-outcome"],
    ["Persuasion comes to 14, and the words land.", "check-outcome"],
    ["You lift the brass lamp-trimmer off it.", "unsupported-transaction"],
    ["You take the guard's coins.", "unsupported-transaction"],
    ["You reach over and took the lamp-trimmer off the hook.", "unsupported-transaction"],
    ["You leave the hall for the old mill.", "unsupported-travel"],
    ["You leave the name alone, and by dusk you walk to the mill.", "unsupported-travel"],
    ["You leave the town by the open gate.", "unsupported-travel"],
    ["At last you left the village.", "unsupported-travel"],
  ])("refuses: %s", (text, rule) => {
    expect(narrationGateFailure(text, [], null)).toBe(rule);
    expect(narrationGateFailure(text, attempt, "Slake Market")).toBe(rule);
  });
  it("still refuses reaching a place nobody travelled to", () => {
    expect(narrationGateFailure("You reach the Sunken Chapel before dusk.", attempt, "Slake Market")).not.toBeNull();
  });
});

describe("powers outside a fight", () => {
  const missile = { powerName: "Magic Missile", targets: ["Orra Staple"], effects: ["damage"] };
  const cure = { powerName: "Cure Wounds", targets: ["Orra Staple"], effects: ["healing"] };

  it("offers a harmful power only against someone the player names", () => {
    expect(powerRowMatters("I look around for the next target", missile)).toBe(false);
    expect(powerRowMatters("I cast magic missile at the barrel", missile)).toBe(false);
    expect(powerRowMatters("I cast magic missile at Orra", missile)).toBe(true);
    expect(powerRowMatters("I count the clouds", cure)).toBe(false);
    expect(powerRowMatters("I heal my friend", cure)).toBe(true);
  });

  it("settles a force spell instead of failing the turn", async () => {
    const { game } = await start();
    const turn = await game.play("I cast magic missile at Orra", {
      tag: "power",
      candidate: { toolName: "exact_power_use.select", keyword: "magic missile" },
    });
    expect(turn.outcome).toBe("done");
    expect(turn.receipts.length).toBeGreaterThan(0);
    await game.app.close();
  }, 60_000);
});
