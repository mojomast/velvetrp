/** A fight can be about more than blows: what is at stake, how it is counted, and what winning or losing it brings. */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WorldEffect } from "@velvet/contracts";
import { mayComeToBlows, tidyFightGoal } from "../src/autonomy/fightGoals.js";
import { fitStunt, parseAttemptRuling, settleStoredAttempt } from "../src/autonomy/attemptResolver.js";
import { advanceCombat, combatFacts } from "../src/autonomy/autopilot.js";
import { standingDown } from "../src/autonomy/standDown.js";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { createSessionCookie } from "../src/http/requestPrincipal.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { activeEncounterOf } from "../src/repo/autopilotReadRepo.js";
import { getRepositoryDatabase } from "../src/repo/repoContext.js";
import { fatesDuringTurn } from "../src/repo/worldState/fates.js";
import { dmFixture } from "./fixtures/dmCampaign.js";
import { LongrunGame, call, execute, query } from "./fixtures/longrunCampaign.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();
const OWNER = "local-owner";
const AT = "2036-01-01T00:00:00.000Z";
const FLAGS = ["CAMPAIGN", "MECHANICS", "COMBAT"];
beforeEach(() => {
  for (const flag of FLAGS) process.env[`FEATURE_RPG_${flag}`] = "true";
});
afterEach(() => {
  for (const flag of FLAGS) delete process.env[`FEATURE_RPG_${flag}`];
  closeRepo();
});

type Goal = { kind: string; text: string; rounds: number; npcId: string | null };
const STRONG = { ability: "strength", skill: "athletics", difficulty: "medium", mode: "normal" };
const TALK = { ability: "charisma", skill: "persuasion", difficulty: "medium", mode: "normal" };
const base = {
  kind: "automatic",
  summary: "You try it",
  reason: "",
  check: null,
  effectsOnSuccess: [],
  effectsOnFailure: [],
};

/** A hero at a ford against the named people. Dice come up highest for whoever `won` favours, or lowest. */
async function start(names = ["Old Hob"], level: "autopilot" | "assisted" = "autopilot") {
  const dice = { won: true };
  const db = () => getRepositoryDatabase();
  const heroUp = () =>
    Boolean(
      db()
        .prepare(
          `SELECT 1 FROM encounter JOIN combatant ON combatant_id=current_turn_combatant_id
          WHERE encounter.status='active' AND combatant_kind='actor'`,
        )
        .get(),
    );
  // Enemies always roll lowest and miss, so a scenario ends only for the reason it is about.
  const f = await dmFixture(true, { rng: { integer: (min, max) => (dice.won && heroUp() ? max - 1 : min) } });
  let revision = 0;
  const createNpc = (name: string) => {
    const persona = f.repo.createCharacter({
      name,
      age: 40,
      archetype: "Commoner",
      boundaries: "",
      fictionalConfirmed: true,
    });
    return f.repo.createCampaignNpc(OWNER, f.campaign.id, {
      personaId: persona.id,
      publicState: { name, description: "Somebody from the village by the crossing." },
      privateState: { goals: "", gmNotes: "", merchantState: null },
      expectedRevision: revision++,
      idempotencyKey: randomUUID(),
    }).npc.npcId;
  };
  if (level !== "assisted")
    f.repo.setCampaignAutonomy(OWNER, f.campaign.id, { level, maxBeatsPerTurn: 0, expectedRevision: 0 });
  const run = (sql: string, ...values: unknown[]) =>
    db()
      .prepare(sql)
      .run(...values);
  for (const [id, name] of [
    ["ford", "The Ford"],
    ["lane", "Mill Lane"],
  ])
    run("INSERT INTO campaign_locations_v28 VALUES(?,?,NULL,?,'','public',?)", id, f.campaign.id, name, AT);
  run("INSERT INTO campaign_actor_locations_v28 VALUES(?,?,'ford',?,0,?)", f.campaign.id, f.actorId, f.session.id, AT);
  const ids = Object.fromEntries(names.map((name) => [name, createNpc(name)]));
  const effects = (list: WorldEffect[], origin: "gm" | "director" = "gm") =>
    f.repo.applyWorldEffects(OWNER, {
      campaignId: f.campaign.id,
      sessionId: f.session.id,
      actorId: null,
      origin,
      sourceId: "test",
      idempotencyKey: randomUUID(),
      effects: list,
    });
  for (const name of names) effects([{ kind: "npc.move", npcId: ids[name]!, locationId: "ford" }]);
  const fight = () => activeEncounterOf(db(), f.campaign.id, f.session.id);
  /** Starts the fight with the first person; `against` join them. The hero is up when it returns. */
  const brawl = (against: string[] = []) => {
    f.repo.initiateCombatFromTarget(OWNER, {
      campaignId: f.campaign.id,
      sessionId: f.session.id,
      actorId: f.actorId,
      target: { kind: "npc", npcId: ids[names[0]!]! },
      idempotencyKey: "fight",
    });
    advanceCombat(f.repo, f.campaign.id, f.session.id, f.actorId);
    for (const name of against)
      expect(
        f.repo.applyWorldEffects(OWNER, {
          campaignId: f.campaign.id,
          sessionId: f.session.id,
          actorId: f.actorId,
          origin: "gm",
          sourceId: "test",
          idempotencyKey: randomUUID(),
          effects: [{ kind: "fight.join", npcId: ids[name]! }],
        }).rejected,
      ).toEqual([]);
  };
  let turns = 0;
  let last = "";
  /** Settles one ruled turn of the hero and lets the others answer; returns every line the player is shown. */
  const act = (patch: Record<string, unknown> = {}, words = "I do something clever") => {
    const turn = f.repo.createAdventureTurn(OWNER, {
      campaignId: f.campaign.id,
      timelineId: f.campaign.activeTimelineId,
      sessionId: f.session.id,
      actorId: f.actorId,
      declaration: words,
      expectedCampaignRevision: f.repo.getCampaignAdministration(OWNER, f.campaign.id)!.revision,
      idempotencyKey: `goal-${++turns}`,
    });
    last = turn.turnId;
    const ruling = parseAttemptRuling(call("submit_attempt_ruling", { ...base, ...patch }))!;
    const encounterId = fight()?.encounterId;
    f.repo.recordTurnAttemptRuling(OWNER, {
      campaignId: f.campaign.id,
      sessionId: f.session.id,
      actorId: f.actorId,
      turnId: turn.turnId,
      ruling: {
        ruling: encounterId ? fitStunt(turn as never, ruling, true) : ruling,
        ...(encounterId ? { combat: { encounterId } } : {}),
      },
    });
    expect(settleStoredAttempt(f.repo, turn as never)).toEqual({ kind: "committed" });
    advanceCombat(f.repo, f.campaign.id, f.session.id, f.actorId);
    const { json } = db()
      .prepare("SELECT result_json json FROM turn_attempt_executions WHERE turn_id=?")
      .get(turn.turnId) as { json: string };
    const told = (JSON.parse(json).applied as { summary: string | null }[]).flatMap(({ summary }) => summary ?? []);
    return [...told, ...fatesDuringTurn(db(), turn.turnId)];
  };
  const won = (patch: Record<string, unknown> = {}) => act({ kind: "check", check: STRONG, goalStep: true, ...patch });
  const facts = (like: string) =>
    db()
      .prepare(
        `SELECT value_text value,significance,visibility FROM world_facts WHERE predicate LIKE ? AND superseded_at IS NULL`,
      )
      .all(like) as { value: string; significance: string; visibility: string }[];
  const at = (npcId: string) =>
    (
      db()
        .prepare("SELECT location_id id FROM campaign_npc_presence_v43 WHERE npc_id=? AND state='present'")
        .get(npcId) as { id: string } | undefined
    )?.id ?? null;
  /** Stages a combatant's state directly, which production forbids without a combat event. */
  const stage = (name: string, hitPoints: number, status = "active") => {
    const { sql } = db().prepare("SELECT sql FROM sqlite_master WHERE name='combatant_state_guard_v27'").get() as {
      sql: string;
    };
    db().exec("DROP TRIGGER combatant_state_guard_v27");
    const { combatantId } = fight()!.combatants.find((value) => value.name === name)!;
    run("UPDATE combatant SET hit_points=?,status=? WHERE combatant_id=?", hitPoints, status, combatantId);
    db().exec(sql);
  };
  return { ...f, ids, dice, db, run, fight, brawl, act, won, effects, facts, at, stage, turnId: () => last };
}
type Game = Awaited<ReturnType<typeof start>>;
const goal = (patch: Partial<Goal>): { fightGoal: Goal } => ({
  fightGoal: { kind: "hold", text: "Hold the door", rounds: 3, npcId: null, ...patch },
});
const combatLines = (g: Game) => combatFacts(g.campaign.id, g.session.id, AT).map((fact) => fact.line);
const open = (g: Game) => g.fight() !== null;

describe("holding out", () => {
  it("is told at once, counted by the rounds, and wins the fight while the enemy still stands", async () => {
    const g = await start();
    g.brawl();
    g.dice.won = false;
    expect(g.act(goal({}))).toContain("At stake in this fight: Hold the door (stay standing for 3 rounds)");
    const { encounterId } = g.fight()!;
    expect(g.repo.getCombatState(OWNER, encounterId)!.goal).toMatch(/^Hold the door: round [12] of 3$/u);
    expect(combatLines(g).join()).toMatch(/Hold the door: round \d of 3/u);
    let told: string[] = [];
    for (let turn = 0; turn < 4 && open(g); turn += 1) told = g.act();
    expect(open(g)).toBe(false);
    expect(told).toContain("Hold the door: done. Whoever still stands against you draws off");
    expect(combatLines(g)).toContain("Hold the door: done. Whoever still stands against you draws off");
    // Won like any other fight, though nobody fell: the pay is there and the ferryman lives, somewhere else.
    expect(g.db().prepare("SELECT 1 FROM reward_bundle").all()).toHaveLength(1);
    expect(g.repo.isNpcAvailable(g.campaign.id, g.ids["Old Hob"]!)).toBe(true);
    expect(g.at(g.ids["Old Hob"]!)).not.toBe("ford");
    expect(g.facts("fight-won-%")).toMatchObject([{ visibility: "public" }]);
    expect(g.facts("fight-goal-%")).toEqual([]);
  }, 60_000);

  it("comes a round closer with a clever act, once a round", async () => {
    const g = await start();
    g.brawl();
    g.act(goal({ rounds: 6 }));
    const before = g.repo.getCombatState(OWNER, g.fight()!.encounterId)!.goal!;
    g.won();
    const after = g.repo.getCombatState(OWNER, g.fight()!.encounterId)!.goal!;
    const count = (line: string) => Number(/round (\d)/u.exec(line)![1]);
    expect(count(after) - count(before)).toBe(2);
    const { round } = g.fight()!;
    const step = () => g.effects([{ kind: "fight.goal", does: "step", round }]);
    expect(step().rejected).toEqual([]);
    expect(step().rejected).toHaveLength(1);
  }, 60_000);
});

describe("stopping somebody's work", () => {
  const ritual = goal({ kind: "stop", text: "Stop the ritual", rounds: 3 });

  it("takes three won acts, and ends the plan that hung on it", async () => {
    const g = await start();
    g.effects([
      {
        kind: "plan.create",
        npcId: g.ids["Old Hob"]!,
        aim: "Raise the river",
        steps: [
          { does: "Draws the signs", sign: "Signs are chalked on the stones", locationId: null },
          { does: "Speaks the words", sign: "The river rises", locationId: null },
        ],
      },
    ]);
    expect(g.facts("plan-%")).toHaveLength(1);
    g.brawl();
    // The act that starts it counts too, and one hero alone gets five rounds for three acts.
    expect(g.won(ritual)).toEqual(
      expect.arrayContaining([
        "At stake in this fight: Stop the ritual (3 acts against it have to work within 5 rounds)",
        expect.stringMatching(/^Stop the ritual: 1 of 3 done, round 1 of 5$/u),
      ]),
    );
    expect(g.won().join()).toContain("Stop the ritual: 2 of 3 done");
    expect(open(g)).toBe(true);
    const told = g.won();
    expect(open(g)).toBe(false);
    expect(told.join()).toContain(
      "Stop the ritual: done. Whoever still stands against you gives up. Somebody's plans come to nothing",
    );
    expect(g.facts("plan-%")).toEqual([]);
    expect(g.facts("fate")).toMatchObject([{ value: "Old Hob is beaten and at the heroes' mercy" }]);
  }, 60_000);

  it("counts only acts that work and say so", async () => {
    const g = await start();
    g.brawl();
    g.act(ritual);
    g.won({ goalStep: false });
    g.act({ goalStep: true });
    g.dice.won = false;
    expect(g.won().join()).not.toContain("1 of 3");
    expect(g.repo.getCombatState(OWNER, g.fight()!.encounterId)!.goal).toContain("0 of 3 done");
  }, 60_000);

  it("fails when the rounds run out: news for everybody, and the fight goes on", async () => {
    const g = await start();
    g.brawl();
    g.dice.won = false;
    g.act(ritual);
    const told: string[] = [];
    for (let turn = 0; turn < 6; turn += 1) told.push(...g.act());
    expect(told).toContain("Stop the ritual: too late");
    const failures = "SELECT 1 FROM world_effect_commands WHERE idempotency_key LIKE 'fight-goal:%:failed'";
    expect(g.db().prepare(failures).all()).toHaveLength(1);
    expect(g.facts("fight-lost-%")).toEqual([
      { value: "Nobody put an end to it in time: Stop the ritual", significance: "major", visibility: "public" },
    ]);
    expect(open(g)).toBe(true);
    expect(g.repo.getCombatState(OWNER, g.fight()!.encounterId)!.goal).toBeUndefined();
    // It is not asked again, and nothing counts toward it any more.
    g.dice.won = true;
    const after = g.won(ritual).join();
    expect(after).not.toContain("At stake");
    expect(after).not.toContain("1 of 3");
  }, 60_000);
});

it("gets the heroes through after three won acts", async () => {
  const g = await start();
  g.brawl();
  g.won(goal({ kind: "reach", text: "Get to the boat" }));
  g.won();
  expect(open(g)).toBe(true);
  expect(g.won().join()).toContain("Get to the boat: done");
  expect(open(g)).toBe(false);
}, 60_000);

describe("a leader", () => {
  it("whose fall makes the others give up", async () => {
    const g = await start(["Old Hob", "Sel"]);
    g.brawl(["Sel"]);
    expect(g.act(goal({ kind: "break", text: "Bring down Hob", npcId: "Old Hob" })).join()).toContain(
      "At stake in this fight: Bring down Hob",
    );
    g.stage("Old Hob", 0, "defeated");
    const told = g.act();
    expect(open(g)).toBe(false);
    expect(told.join()).toContain("Bring down Hob: done. Whoever still stands against you gives up");
    expect(g.facts("fate").map(({ value }) => value)).toContain("Sel is beaten and at the heroes' mercy");
  }, 60_000);

  it("is nobody when there is only one opponent, so the fight stays a plain brawl", async () => {
    const g = await start();
    g.brawl();
    expect(g.act(goal({ kind: "break", npcId: "Old Hob" })).join()).not.toContain("At stake");
    expect(g.act(goal({})).join()).not.toContain("At stake");
  }, 60_000);
});

describe("somebody to protect", () => {
  const guard = goal({ kind: "protect", text: "Keep Mara alive", npcId: "Mara" });

  it("stands with the heroes, and lives when the fight is won", async () => {
    const g = await start(["Old Hob", "Mara"]);
    g.brawl();
    expect(g.act(guard).join()).toContain("At stake in this fight: Keep Mara alive");
    expect(g.fight()!.combatants.find((value) => value.name === "Mara")).toMatchObject({
      team: "allies",
      status: "active",
    });
    g.stage("Old Hob", 0, "defeated");
    expect(g.act().join()).toContain("Keep Mara alive: done");
    expect(open(g)).toBe(false);
    expect(g.repo.isNpcAvailable(g.campaign.id, g.ids.Mara!)).toBe(true);
  }, 60_000);

  it("is lost when they go down, and the fight goes on", async () => {
    const g = await start(["Old Hob", "Mara"]);
    g.brawl();
    g.act(guard);
    g.stage("Mara", 0, "defeated");
    expect(g.act()).toContain("Keep Mara alive: Mara is down");
    expect(open(g)).toBe(true);
    expect(g.facts("fight-lost-%")).toMatchObject([{ significance: "major" }]);
  }, 60_000);

  it("cannot be somebody who is not here", async () => {
    const g = await start();
    g.brawl();
    expect(g.act(goal({ kind: "protect", npcId: "the king" })).join()).not.toContain("At stake");
  }, 60_000);
});

describe("a won act that stops an opponent", () => {
  it.each(["I beg Old Hob to stop this madness", "Drop your weapon, Hob!"])(
    "ends the fight when the last one is talked round: %s",
    async (words) => {
      const g = await start();
      g.brawl();
      g.act({ kind: "check", check: TALK }, words);
      expect(open(g)).toBe(false);
      expect(g.repo.isNpcAvailable(g.campaign.id, g.ids["Old Hob"]!)).toBe(true);
    },
    60_000,
  );

  it.each([
    ["captured", "Old Hob is your captive"],
    ["fled", "Old Hob is now fled"],
  ])(
    "ends the fight when the last one is %s",
    async (status, line) => {
      const g = await start();
      g.brawl();
      const gone = { kind: "entity.status", entityKind: "npc", entityId: g.ids["Old Hob"], status };
      expect(g.won({ effectsOnSuccess: [gone] })).toContain(line);
      expect(open(g)).toBe(false);
    },
    60_000,
  );

  it("takes one of several out, while the others fight on", async () => {
    const g = await start(["Old Hob", "Sel"]);
    g.brawl(["Sel"]);
    const caught = { kind: "entity.status", entityKind: "npc", entityId: g.ids.Sel, status: "captured" };
    const told = g.won({ effectsOnSuccess: [caught] }).join();
    expect(told).toContain("Sel is out of the fight");
    expect(told).toContain("Sel is your captive");
    expect(g.fight()!.combatants.map(({ name, status }) => [name, status])).toEqual(
      expect.arrayContaining([
        ["Sel", "fled"],
        ["Old Hob", "active"],
      ]),
    );
    // One word does not stop a crowd, and a lost roll stops nobody.
    const g2 = g.fight()!.round;
    g.dice.won = false;
    g.act({ kind: "check", check: TALK }, "I beg Old Hob to stop");
    expect(open(g)).toBe(true);
    expect(g.fight()!.round).toBeGreaterThanOrEqual(g2);
  }, 60_000);

  it("ties up for good only somebody who is down or badly hurt already", async () => {
    const g = await start();
    g.brawl();
    const rope = {
      kind: "check",
      check: STRONG,
      stunt: { target: "Old Hob", does: "entangle", touch: false, heavy: false },
    };
    expect(g.act(rope, "I bind him with the mooring rope").join()).toContain("held fast for a moment");
    expect(open(g)).toBe(true);
    // Still in the rope when the hero is up again.
    expect(g.act(rope, "I tie him up properly").join()).toContain("Old Hob is your captive");
    expect(open(g)).toBe(false);
  }, 60_000);

  it("leaves other won acts as they were", async () => {
    const g = await start();
    g.brawl();
    const room = { campaignId: g.campaign.id, sessionId: g.session.id };
    const check = (skill: string) => ({ ...base, kind: "check", check: { ...TALK, skill } }) as never;
    for (const [words, skill] of [
      ["I ask him why he does this", "persuasion"],
      ["I stop his blade with the shield", "athletics"],
      ["I tell the crowd to stop gaping", "performance"],
    ] as const)
      expect(standingDown({ ...room, declaration: words }, check(skill), []), words).toEqual([]);
  }, 60_000);
});

describe("the question", () => {
  it("is put to the ruling while nobody has decided, and later asks only what counts", async () => {
    const g = await start();
    g.brawl();
    const asked = async () => {
      const { attemptRulingRequest } = await import("../src/autonomy/attemptResolver.js");
      const turn = g.repo.getAdventureTurn(OWNER, g.turnId());
      const request = attemptRulingRequest(g.repo, turn as never, "resolver")!;
      return { fields: Object.keys(request.tool.parameters.properties as object), text: JSON.stringify(request) };
    };
    g.act();
    const first = await asked();
    expect(first.fields).toEqual(expect.arrayContaining(["fightGoal", "goalStep"]));
    g.act(goal({ rounds: 6 }));
    const second = await asked();
    expect(second.fields).not.toContain("fightGoal");
    expect(second.fields).toContain("goalStep");
    expect(second.text).toMatch(/Hold the door: round \d of 6/u);
    expect(second.text).not.toContain("fight-goal-");
  }, 60_000);

  it("is over once it is called a plain brawl", async () => {
    const g = await start();
    g.brawl();
    g.act({ fightGoal: null });
    expect(g.act(goal({})).join()).not.toContain("At stake");
    expect(g.repo.getCombatState(OWNER, g.fight()!.encounterId)!.goal).toBeUndefined();
  }, 60_000);

  it("is read leniently, and asked outside a fight only of words that may start one", () => {
    expect(tidyFightGoal({ kind: " Hold", text: "  Hold   the door ", rounds: 12, npcId: "" })).toEqual({
      kind: "hold",
      text: "Hold the door",
      rounds: 6,
      npcId: null,
    });
    expect(tidyFightGoal({ kind: "stop", rounds: "x" })).toMatchObject({ text: "Stop what they are doing", rounds: 4 });
    expect(tidyFightGoal({ kind: "hold", text: "word ".repeat(30) })!.text.length).toBeLessThanOrEqual(60);
    for (const nothing of [null, "hold", {}, { kind: "dance" }, []]) expect(tidyFightGoal(nothing)).toBeNull();
    expect(mayComeToBlows("I shove the ferryman into the water")).toBe(true);
    expect(mayComeToBlows("I ask the ferryman about the river")).toBe(false);
  });

  it("cannot be answered by an effect list, the Director or an assisted campaign", async () => {
    const g = await start();
    g.brawl();
    const set = { kind: "fight.goal", does: "set", goal: goal({}).fightGoal } as WorldEffect;
    expect(
      parseAttemptRuling(call("submit_attempt_ruling", { ...base, effectsOnSuccess: [set] }))!.effectsOnSuccess,
    ).toEqual([]);
    expect(g.effects([set], "director").rejected).toHaveLength(1);
  }, 60_000);

  it("is never asked in an assisted campaign", async () => {
    const g = await start(["Old Hob"], "assisted");
    g.repo.initiateCombatFromTarget(OWNER, {
      campaignId: g.campaign.id,
      sessionId: g.session.id,
      actorId: g.actorId,
      target: { kind: "npc", npcId: g.ids["Old Hob"]! },
      idempotencyKey: "fight",
    });
    expect(
      g.effects([{ kind: "fight.goal", does: "set", goal: goal({}).fightGoal } as WorldEffect]).rejected,
    ).toHaveLength(1);
    expect(g.repo.getCombatState(OWNER, g.fight()!.encounterId)!.goal).toBeUndefined();
  }, 60_000);
});

it("settles a stored ruling once when its turn is resumed", async () => {
  const g = await start();
  g.brawl();
  g.act(goal({ rounds: 6 }));
  g.won();
  const { value } = g.facts("fight-goal-%")[0]!;
  settleStoredAttempt(g.repo, g.repo.getAdventureTurn(OWNER, g.turnId()) as never);
  advanceCombat(g.repo, g.campaign.id, g.session.id, g.actorId);
  expect(g.facts("fight-goal-%")[0]!.value).toBe(value);
}, 60_000);

it("belongs to the fight whoever plays its heroes, is told to them and the narrator, and goes with a rewind", async () => {
  process.env.VELVET_SESSION_SECRET = "a-secret-for-this-test-only";
  let cookie: string | null = null;
  class TwoSeats extends LongrunGame {
    override async http(method: "GET" | "POST", url: string, payload?: unknown) {
      return this.app.inject({
        method,
        url,
        headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
        ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
      });
    }
  }
  const game = new TwoSeats();
  try {
    await game.start();
    const { campaignId, actorId: first } = game;
    const second = query<{ id: string }>(
      "SELECT id FROM campaign_actors WHERE campaign_id=? AND id<>?",
      campaignId,
      first,
    )[0]!.id;
    execute("INSERT INTO principals(id,display_name,is_local) VALUES('player-two','Second player',0)");
    execute("INSERT INTO campaign_memberships VALUES(?,'player-two','player',?)", campaignId, new Date().toISOString());
    execute("UPDATE campaign_actor_private_state SET controller_principal_id='player-two' WHERE actor_id=?", second);
    execute("UPDATE rpg_actor_resources SET current=200,max=200 WHERE name='health'");
    const play = (actorId: string, words: string, answers?: Record<string, unknown>) => {
      game.actorId = actorId;
      cookie = actorId === second ? createSessionCookie("player-two").split(";")[0]! : null;
      return game.play(words, {
        tag: "fight",
        ruling: { kind: "automatic", summary: "You try it", ...(answers ? { answers } : {}) },
      });
    };
    const post = async (path: string, payload: Record<string, unknown>) => {
      cookie = null;
      const response = await game.http("POST", `/api/rpg/v1/campaigns/${campaignId}/${path}`, {
        ...payload,
        expectedRevision: game.revision(),
        idempotencyKey: randomUUID(),
      });
      expect(response.statusCode, response.body).toBeLessThan(300);
      return response.json();
    };
    cookie = null;
    await game.play("I wave the bailiff over", {
      tag: "meet",
      ruling: {
        kind: "automatic",
        summary: "He comes over",
        onSuccess: () => [{ kind: "npc.introduce", name: "Bailiff Crane", about: "A heavy man with a cudgel" }],
      },
    });
    const timeline = query<{ id: string; revision: number }>(
      `SELECT timeline.id,timeline.revision FROM campaigns campaign JOIN campaign_timelines timeline
        ON timeline.id=campaign.active_timeline_id`,
    )[0]!;
    const { checkpoint } = await post("checkpoints", {
      timelineId: timeline.id,
      timelineRevision: timeline.revision,
      label: "before",
    });
    // Whoever's turn it is acts, whichever player that is.
    const up = () =>
      query<{ id: string }>(
        `SELECT combatant.actor_id id FROM encounter JOIN combatant ON combatant_id=current_turn_combatant_id
        WHERE encounter.status='active'`,
      )[0]!.id;
    await play(first, "I attack Bailiff Crane", {});
    const setter = up();
    const set = await play(setter, "I wedge the bench under the latch", goal({ rounds: 6 }));
    expect(set.outcome).toBe("done");
    const other = setter === first ? second : first;
    for (let turn = 0; turn < 4 && up() !== other; turn += 1) await play(up(), "I lean on the bench", {});
    expect(up()).toBe(other);
    await play(other, "I lean on the bench too", {});
    const ruled = game.providerRecords.filter((record) => record.tools.includes("submit_attempt_ruling")).at(-1)!;
    expect(ruled.text).toMatch(/Hold the door: round \d of 6/u);
    expect(ruled.text).not.toContain("fightGoal decides");
    const narrated = game.providerRecords.filter((record) => record.tools.includes("submit_adventure_narration"));
    expect(narrated.at(-1)!.text).toMatch(/Hold the door: round \d of 6/u);
    expect(
      query("SELECT 1 FROM world_facts WHERE predicate LIKE 'fight-goal-%' AND superseded_at IS NULL"),
    ).toHaveLength(1);
    const state = JSON.stringify(
      createRepository().getWorldStateForPrompt(OWNER, campaignId, game.sessionId, "gm", {
        locationId: null,
        actorId: null,
      }),
    );
    expect(state).not.toContain("fight-goal");

    await post("checkpoint-restores", { checkpointId: checkpoint.id });
    expect(query("SELECT 1 FROM world_facts WHERE predicate LIKE 'fight-goal-%' AND superseded_at IS NULL")).toEqual(
      [],
    );
    expect(query("SELECT 1 FROM encounter WHERE status='active'")).toEqual([]);
  } finally {
    delete process.env.VELVET_SESSION_SECRET;
    await settleAutopilotBackground();
    await game.app.close();
  }
}, 180_000);
