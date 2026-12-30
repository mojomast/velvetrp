/** Other people carry out plans of their own, and what a hero did earlier comes back to them. */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WorldEffect } from "@velvet/contracts";
import { parseAttemptRuling } from "../src/autonomy/attemptResolver.js";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { parsePlans } from "../src/autonomy/worldPlans.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import type { PlanningMaterial } from "../src/repo/worldState/plans.js";
import { turnChanges } from "../src/routes/rpg/v1/turnChanges.js";
import { LongrunGame, OWNER, call, query, type RulingSpec } from "./fixtures/longrunCampaign.js";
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

const SIGNS = [
  "The night watch finds the grain store unlocked and three sacks short.",
  "Two carters turn up beaten beside the road and will not say by whom.",
  "Bread doubles in price overnight, and one man alone has flour to sell.",
];
const DOES = ["Steals grain from the store", "Scares off the other carters", "Corners the flour trade"];
const PROMISE = "You promised the clerk half of whatever you find.";
const WON = { ability: "charisma", skill: "persuasion", difficulty: "very-easy", mode: "advantage" } as const;

/** A game whose master plans something for the first free person somewhere else, `places` steps apart. */
async function start(plan = true) {
  const game = new LongrunGame();
  await game.start();
  const asked: PlanningMaterial[] = [];
  if (plan)
    game.plans = (input) => {
      const material = JSON.parse(input.messages[1]!.content as string);
      asked.push(material);
      if (asked.length > 1) return call("submit_plans", { plans: [] });
      return call("submit_plans", {
        plans: [
          {
            npcId: material.people.at(-1).npcId,
            aim: "Own all the flour in town",
            steps: SIGNS.map((sign, index) => ({
              does: DOES[index],
              sign,
              at: index === 0 ? material.places.at(-1).locationId : null,
            })),
          },
        ],
      });
    };
  const act = (text: string, ruling: Partial<RulingSpec> = {}) =>
    game.play(text, { tag: "x", ruling: { kind: "automatic", summary: "Done.", ...ruling } });
  const told = () =>
    (
      JSON.parse(
        query<{ json: string }>(
          "SELECT result_json json FROM turn_attempt_executions WHERE state='committed' ORDER BY rowid DESC LIMIT 1",
        )[0]!.json,
      ) as { applied: { summary: string | null }[] }
    ).applied.flatMap((entry) => (entry.summary ? [entry.summary] : []));
  const turnId = () => query<{ id: string }>("SELECT id FROM adventure_turns ORDER BY rowid DESC LIMIT 1")[0]!.id;
  const moves = () => createRepository().getWorldMoves(OWNER, turnId());
  /** Turns until something is told that matches, or -1 within the limit. */
  const until = async (pattern: RegExp, limit = 9) => {
    for (let turn = 1; turn <= limit; turn += 1) {
      await act(`I kick a stone ${randomUUID()}`);
      if (told().some((line) => pattern.test(line))) return turn;
    }
    return -1;
  };
  return { game, asked, act, told, moves, turnId, until };
}

describe("plans of others", () => {
  it("are made after a turn, kept secret, and carried out step by step until they succeed", async () => {
    const f = await start();
    await f.act("I look about");
    const [plan] = f.moves().plans;
    expect(plan).toMatchObject({ aim: "Own all the flour in town", seen: [], next: DOES[0] });
    const { campaignId, sessionId } = f.game;
    const state = (audience: "player" | "gm") =>
      JSON.stringify(
        createRepository().getWorldStateForPrompt(OWNER, campaignId, sessionId, audience, {
          locationId: null,
          actorId: null,
        }),
      );
    expect(state("player")).not.toContain("plan-");
    expect(state("gm")).not.toContain("commandId");

    expect(await f.until(/three sacks short/)).toBe(6);
    expect(f.told().find((line) => line.startsWith("Meanwhile: "))).toContain(SIGNS[0]);
    // The one who rules on the heroes' acts knows what is behind it; a player reads only the sign.
    expect(state("player")).toContain("three sacks short");
    expect(state("player")).not.toContain(DOES[0]);
    expect(f.moves().plans[0]).toMatchObject({ seen: [SIGNS[0]], next: DOES[1] });
    const ruled = f.game.providerRecords.filter((record) => record.text.includes("CURRENT SCENE")).at(-1)!;
    expect(ruled.text).toContain("Own all the flour in town");

    expect(await f.until(/carters/)).toBe(6);
    expect(await f.until(/Bread doubles/)).toBe(6);
    expect(f.moves().plans).toEqual([]);
    expect(query("SELECT 1 FROM world_facts WHERE predicate LIKE 'news-bread%' AND significance='major'")).toHaveLength(
      1,
    );
    await f.game.app.close();
  }, 180_000);

  it("can be hindered, and are given up when hindered twice or beaten outright", async () => {
    const f = await start();
    await f.act("I look about");
    const { planId } = f.moves().plans[0]!;
    // Without a won roll nobody ends a plan at one stroke.
    await f.act("I bar the grain store", { plan: { planId, change: "stop" } });
    expect(f.told()).toEqual(["Somebody's plans suffer a setback"]);
    expect(await f.until(/Meanwhile/, 8)).toBe(-1);
    await f.act("I bar it again", { plan: { planId, change: "setback" } });
    expect(f.told()).toEqual(["Somebody's plans come to nothing"]);
    expect(f.moves().plans).toEqual([]);
    await f.act("I bar nothing", { plan: { planId, change: "setback" } });
    expect(f.told()).toEqual([]);
    await f.game.app.close();
  }, 120_000);

  it("move on when a hero helps, and end with whoever had them", async () => {
    const f = await start();
    await f.act("I look about");
    const { planId, who } = f.moves().plans[0]!;
    await f.act("I leave the store unlocked", { plan: { planId, change: "help" } });
    expect(f.told().join()).toContain(SIGNS[0]);
    const npcId = query<{ id: string }>("SELECT npc_id id FROM campaign_npcs_v28 WHERE public_name=?", who)[0]!.id;
    const { applied } = createRepository().applyWorldEffects(OWNER, {
      campaignId: f.game.campaignId,
      sessionId: f.game.sessionId,
      actorId: null,
      origin: "gm",
      sourceId: "test",
      idempotencyKey: randomUUID(),
      effects: [{ kind: "entity.status", entityKind: "npc", entityId: npcId, status: "captured" }],
    });
    expect(applied.map((entry) => entry.effect.kind)).toEqual(["entity.status", "plan.change"]);
    expect(f.moves().plans).toEqual([]);
    await f.game.app.close();
  }, 60_000);

  it("are taken back by a rewind together with the news of them", async () => {
    const f = await start();
    await f.act("I look about");
    const { game } = f;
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
    const { planId } = f.moves().plans[0]!;
    await f.act("I help", { plan: { planId, change: "help" }, mark: PROMISE });
    expect(f.moves().plans[0]!.seen).toHaveLength(1);
    const back = await game.http("POST", `/api/rpg/v1/campaigns/${game.campaignId}/checkpoint-restores`, {
      checkpointId: made.json().checkpoint.id,
      expectedRevision: game.revision(),
      idempotencyKey: randomUUID(),
    });
    expect(back.statusCode, back.body).toBeLessThan(300);
    expect(f.moves().plans[0]).toMatchObject({ planId, seen: [] });
    expect(query("SELECT 1 FROM world_facts WHERE predicate LIKE 'news-%' AND superseded_at IS NULL")).toEqual([]);
    for (let turn = 0; turn < 6; turn += 1) await f.act(`I wait ${turn}`);
    expect(f.moves().choice).toBeNull();
    await game.app.close();
  }, 120_000);

  it("are refused when they leak a hidden name, belong to nobody free or are not whole", () => {
    const material: PlanningMaterial = {
      people: [
        { npcId: "npc:a", name: "Ada", hidden: false, wants: "", at: null },
        { npcId: "npc:b", name: "Bo", hidden: false, wants: "", at: null },
      ],
      places: [{ locationId: "loc:1", name: "Mill" }],
      plans: [],
      companions: [],
    };
    const plan = (npcId: string, sign: string, steps = 2) => ({
      npcId,
      aim: "Something",
      steps: Array.from({ length: steps }, (_, index) => ({
        does: `Does ${index}`,
        sign: `${sign} ${index}`,
        at: "x",
      })),
    });
    const parse = (...plans: unknown[]) =>
      parsePlans(call("submit_plans", { plans }), material, (sign) => sign.includes("Mordax"));
    expect(parse(plan("npc:a", "Mordax was here"), plan("npc:z", "Noise"), plan("npc:b", "Noise", 1))).toEqual([]);
    const kept = parse(plan("npc:a", "Noise"), plan("npc:a", "Noise"), plan("npc:b", "Smoke")) as Extract<
      WorldEffect,
      { kind: "plan.create" }
    >[];
    expect(kept.map((effect) => effect.npcId)).toEqual(["npc:a", "npc:b"]);
    expect(kept[0]!.steps[0]!.locationId).toBeNull();
  });

  it("are never made or moved by a ruling's own effects", () => {
    const ruling = parseAttemptRuling(
      call("submit_attempt_ruling", {
        kind: "automatic",
        summary: "You try.",
        reason: "",
        check: null,
        effectsOnSuccess: [{ kind: "plan.change", planId: "plan-000000000000", change: "stop" }],
        effectsOnFailure: [],
        mark: "  ",
        comeback: 7,
        plan: { planId: "x", change: "explode" },
      }),
    )!;
    expect(ruling.effectsOnSuccess).toEqual([]);
    expect(ruling).toMatchObject({ mark: null, comeback: null, plan: null });
  });
});

describe("earlier choices", () => {
  it("come back once, some turns later, and wait when the moment is wrong", async () => {
    const f = await start(false);
    await f.act("I give the clerk my word", { mark: PROMISE });
    for (let turn = 1; turn < 5; turn += 1) {
      expect(f.moves().choice).toBeNull();
      await f.act(`I wait ${turn}`, { comeback: "Too early for this." });
      expect(f.told()).toEqual([]);
    }
    expect(f.moves().choice).toMatchObject({ text: PROMISE, turnsAgo: 5 });
    await f.act("I hide in a barrel");
    expect(f.moves().choice).toMatchObject({ turnsAgo: 6 });
    const back = "The clerk steps into your way and holds out a hand for his half.";
    await f.act("I walk on", { comeback: back });
    expect(f.told()).toEqual([`An earlier choice comes back: ${back}`]);
    expect(f.game.providerRecords.some((record) => record.text.includes("You promised the clerk half"))).toBe(true);
    for (let turn = 0; turn < 6; turn += 1) await f.act(`I walk ${turn}`, { comeback: back });
    expect(f.told()).toEqual([]);
    await f.game.app.close();
  }, 120_000);

  it("remember a deed the ruling said nothing about, and forget a promise nobody accepted", async () => {
    const f = await start(false);
    const stored = () =>
      query<{ mark: string | null }>(
        "SELECT json_extract(result_json,'$.result.mark') mark FROM turn_attempt_executions ORDER BY rowid DESC LIMIT 1",
      )[0]!.mark;
    await f.act("I pocket the seal", { summary: "You pocket the seal.", deed: { kind: "theft", npcId: null } });
    expect(stored()).toBe("You pocket the seal.");
    await f.act("I stroll about");
    expect(stored()).toBeNull();
    await f.act("I promise them the moon", {
      kind: "check",
      check: { ...WON, difficulty: "nearly-impossible", mode: "disadvantage" },
      mark: PROMISE,
    });
    expect(stored()).toBeNull();
    await f.game.app.close();
  }, 60_000);
});

describe("what changed", () => {
  it("is listed under each turn of the story, in words", async () => {
    const f = await start(false);
    await f.act("I head for the mill", {
      onSuccess: () => [{ kind: "party.travel", destination: "Old Mill", near: true }],
    });
    await f.act("I look about");
    const { campaignId, sessionId } = f.game;
    const url = `/api/rpg/v1/adventure-turns/transcript?campaignId=${campaignId}&sessionId=${sessionId}`;
    const { turns } = (await f.game.http("GET", url)).json();
    expect(turns[0].changes).toEqual([expect.stringContaining("Old Mill")]);
    expect(turns[1].changes).toBeUndefined();
    await f.game.app.close();
  }, 60_000);

  it("covers trade, belongings and quests, and leaves out what changes nothing", () => {
    expect(
      turnChanges([
        {
          kind: "commerce",
          action: "buy",
          quantity: 2,
          itemLabel: "Torch",
          currencyLabel: "Gold",
          balanceBefore: 9,
          balanceAfter: 7,
        },
        {
          kind: "inventory",
          action: "consume",
          quantity: 1,
          itemLabel: "Potion",
          healing: { healthBefore: 3, healthAfter: 9 },
        },
        { kind: "check", outcome: "success" },
        { kind: "attempt", effects: ["Mara trusts Ren more", "Mara trusts Ren more"] },
      ]),
    ).toEqual(["Bought 2 Torch", "Gold 9 → 7", "Used up Potion", "Health 3 → 9", "Mara trusts Ren more"]);
  });
});
