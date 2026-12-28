/** Aims the player sets become quests of the hero's own, and what a hero cares about reaches the game master. */
import { afterEach, beforeEach, expect, it } from "vitest";
import path from "node:path";
import DatabaseDriver from "better-sqlite3";
import type { WorldEffect } from "@velvet/contracts";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { statesConcreteAction } from "../src/agent/declarationAttempt.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { AIM_XP, MAX_AIMS, STEP_XP } from "../src/repo/worldState/heroGoals.js";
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

const SURE: CheckSpec = { ability: "intelligence", skill: "arcana", difficulty: "very-easy", mode: "advantage" };
const DOCKS: WorldEffect = {
  kind: "goal.set",
  title: "Take over the docks",
  steps: ["Win over the dockhands", "Learn who pays the harbour watch", "Drive out the dock boss"],
};

async function start() {
  const game = new LongrunGame();
  await game.start();
  const act = async (text: string, onSuccess: WorldEffect[], check?: CheckSpec, onFailure?: WorldEffect[]) => {
    const turn = await game.play(text, {
      tag: "x",
      ruling: {
        kind: check ? "check" : "automatic",
        summary: "You try it.",
        ...(check ? { check } : {}),
        onSuccess: () => onSuccess,
        onFailure: () => onFailure ?? onSuccess,
      },
    });
    const row = query<{ json: string }>(
      "SELECT result_json json FROM turn_attempt_executions ORDER BY rowid DESC LIMIT 1",
    )[0]!;
    const result = JSON.parse(row.json) as {
      applied: { summary: string | null }[];
      rejected: { reason: string }[];
      result: { check: { outcome: string } | null };
    };
    return {
      turn,
      outcome: result.result.check?.outcome ?? null,
      told: result.applied.map((entry) => entry.summary ?? ""),
      refused: result.rejected.map((entry) => entry.reason),
    };
  };
  const journal = () => createRepository().listCampaignQuests(OWNER, game.campaignId)!;
  const aims = () => {
    const { quests, objectives } = journal();
    return quests
      .filter((quest) => quest.questId.startsWith("aim:"))
      .map((quest) => ({ ...quest, steps: objectives.filter((step) => step.questId === quest.questId) }));
  };
  const step = (aim: number, index: number): WorldEffect => ({
    kind: "goal.step",
    goalId: aims()[aim]!.questId,
    stepId: aims()[aim]!.steps[index]!.objectiveId,
  });
  const xp = () =>
    query<{ n: number }>("SELECT total_xp n FROM character_progression_v23 WHERE actor_id=?", game.actorId)[0]!.n;
  /** Rewards grow with the hero. */
  const level = query<{ n: number }>("SELECT level n FROM character_progression_v23 WHERE actor_id=?", game.actorId)[0]!
    .n;
  return { game, act, aims, step, xp, level };
}

it("knows a commitment from small talk", () => {
  for (const text of [
    "I'm going to take over the docks",
    "I tell Orra my goal is to rebuild the bridge",
    "I swear to find my sister",
  ])
    expect(statesConcreteAction(text), text).toBe(true);
  expect(statesConcreteAction("I tell Orra about the bridge")).toBe(false);
});

it("an aim becomes a quest, its steps pay experience, and finishing it completes the quest", async () => {
  const f = await start();
  const set = await f.act("I'm going to take over the docks", [DOCKS]);
  expect(set.refused).toEqual([]);
  expect(set.told[0]).toContain("takes on an aim: Take over the docks");
  expect(f.aims()).toMatchObject([
    { title: "Take over the docks", status: "active", steps: [{ progress: 0 }, { progress: 0 }, { progress: 0 }] },
  ]);
  const xp = f.xp();

  // Two steps in one ruling both count, but only one of them pays.
  const [first, second, last] = [f.step(0, 0), f.step(0, 1), f.step(0, 2)];
  const won = await f.act("I win over the dockhands", [first, second], SURE);
  expect(won.refused).toEqual([]);
  expect(f.xp()).toBe(xp + f.level * STEP_XP);
  expect(won.told[0]).toContain(`+${f.level * STEP_XP} experience`);
  expect((await f.act("I win them over again", [first], SURE)).refused).toEqual(["that step is already done"]);

  const done = await f.act("I drive out the dock boss", [last], SURE);
  expect(done.told[0]).toContain("achieves an aim: Take over the docks");
  expect(f.xp()).toBe(xp + f.level * (STEP_XP + STEP_XP + AIM_XP));
  expect(f.aims()[0]!.status).toBe("completed");
  expect((await f.act("I take them again", [last], SURE)).refused).toEqual(["the character has no such aim"]);
  await f.game.app.close();
}, 90_000);

it("what takes no risk moves an aim along but earns nothing", async () => {
  const f = await start();
  await f.act("I'm going to take over the docks", [DOCKS]);
  const xp = f.xp();
  expect((await f.act("I buy everyone a drink", [f.step(0, 0)])).refused).toEqual([]);
  expect(f.aims()[0]!.steps[0]!.progress).toBe(1);
  expect(f.xp()).toBe(xp);
  await f.game.app.close();
}, 60_000);

it("keeps an aim whatever the dice say, but no step on a failure", async () => {
  const f = await start();
  const hard: CheckSpec = { ...SURE, difficulty: "nearly-impossible", mode: "disadvantage" };
  await f.act("I'm going to take over the docks", [DOCKS]);
  const other: WorldEffect = { kind: "goal.set", title: "Learn to fly", steps: ["Find a teacher"] };
  const failed = await f.act("I leap and vow to learn to fly", [f.step(0, 0), other], hard, [f.step(0, 1)]);
  expect(failed.outcome).toBe("failure");
  expect(f.aims().map((aim) => aim.title)).toEqual(expect.arrayContaining(["Take over the docks", "Learn to fly"]));
  expect(f.aims().flatMap((aim) => aim.steps.map((step) => step.progress))).toEqual([0, 0, 0, 0]);
  await f.game.app.close();
}, 60_000);

it("limits aims, refuses repeats and lets the player give one up", async () => {
  const f = await start();
  const aim = (title: string): WorldEffect => ({ kind: "goal.set", title, steps: ["Begin"] });
  for (let index = 0; index < MAX_AIMS; index += 1) await f.act(`I vow to do deed ${index}`, [aim(`Deed ${index}`)]);
  expect((await f.act("I vow to do deed 0", [aim("deed 0")])).refused).toEqual(["the character already has that aim"]);
  expect((await f.act("I vow one more", [aim("One more")])).refused).toEqual(["the character has enough aims"]);
  const given = f.aims().find((entry) => entry.title === "Deed 1")!;
  expect((await f.act("I give up on deed 1", [{ kind: "goal.drop", goalId: given.questId }])).refused).toEqual([]);
  expect(f.aims().find((entry) => entry.title === "Deed 1")!.status).toBe("abandoned");
  expect((await f.act("I vow one more", [aim("One more")])).refused).toEqual([]);
  await f.game.app.close();
}, 90_000);

it("tells the ruling, the narrator and the Director who the hero is, and no assisted campaign", async () => {
  const f = await start();
  await f.act("I'm going to take over the docks", [DOCKS]);
  await f.act("I kick a stone", []);
  const ruling = f.game.lastPrompt("adventure-planning-v1")!.text;
  expect(ruling).toContain("Measure the Longfire");
  expect(ruling).toContain("Win over the dockhands");
  expect(f.game.lastPrompt("adventure-narration-v1")!.text).toContain("heroTies");
  const repository = createRepository();
  const ties = repository.getHeroTies(OWNER, f.game.campaignId, f.game.actorId);
  expect(ties?.background.bond).toContain("Orra");
  expect(ties?.aims[0]?.steps).toHaveLength(3);
  // A hero's own aim is moved by rulings only: no exact tool may tick a step for free.
  const candidates = repository.getAttemptContext(
    OWNER,
    query<{ id: string }>("SELECT id FROM adventure_turns ORDER BY rowid DESC LIMIT 1")[0]!.id,
  );
  expect(candidates?.actor.aims).toHaveLength(1);
  execute("UPDATE campaign_autonomy SET level='assisted'");
  expect(repository.getHeroTies(OWNER, f.game.campaignId, f.game.actorId)).toBeNull();
  await f.game.app.close();
}, 60_000);

it("works in a campaign without a storyline to hang the aim on", async () => {
  const f = await start();
  stage("quest_storylines", "UPDATE quest_storylines SET status='completed' WHERE campaign_id=?", f.game.campaignId);
  expect((await f.act("I'm going to take over the docks", [DOCKS])).refused).toEqual([]);
  expect(f.aims()).toHaveLength(1);
  await f.game.app.close();
}, 60_000);
