/** Companions stand for something: they speak up, warn before they leave, lend a hand and ask for help. */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PrincipleTag, WorldEffect } from "@velvet/contracts";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { parseCompanions } from "../src/autonomy/worldPlans.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import {
  companionCards,
  companionsBeside,
  principleTags,
  TOGETHER_BEFORE_ASKING,
} from "../src/repo/worldState/companions.js";
import type { DeedInput } from "../src/repo/worldState/deeds.js";
import { travellingParty } from "../src/repo/worldState/partyTravel.js";
import type { PlanningMaterial } from "../src/repo/worldState/plans.js";
import { getRepositoryDatabase } from "../src/repo/repoContext.js";
import { LongrunGame, OWNER, call, execute, query, type RulingSpec } from "./fixtures/longrunCampaign.js";
import { releaseSkirmishes, skirmish } from "./fixtures/skirmish.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();
releaseSkirmishes();
beforeEach(() => {
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) process.env[`FEATURE_RPG_${flag}`] = "true";
});
afterEach(async () => {
  await settleAutopilotBackground();
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) delete process.env[`FEATURE_RPG_${flag}`];
  closeRepo();
});

const ROB = "will not have you rob people";
const MERCY = "will not have you kill the helpless";
const WANT = "find a missing brother";
const PRINCIPLES = [
  { line: ROB, for: ["kindness"], against: ["theft"] },
  { line: MERCY, for: ["sparing"], against: ["killing"] },
];
const SURE = { ability: "wisdom", skill: "perception", difficulty: "very-easy", mode: "normal" } as const;

/** A Quick Adventure in which one person has joined the hero and the game master has thought them through. */
async function start(describeThem = true) {
  const game = new LongrunGame();
  await game.start();
  const asked: PlanningMaterial[] = [];
  game.plans = (input) => {
    const material = JSON.parse(input.messages[1]!.content as string);
    asked.push(material);
    return call("submit_plans", {
      plans: [],
      companions: describeThem
        ? // The adventure's second hero is a companion too; these tests leave her undescribed.
          (material.companions ?? [])
            .filter((who: { companionKind: string }) => who.companionKind === "npc")
            .map((who: { companionId: string }) => ({
              companionId: who.companionId,
              principles: PRINCIPLES,
              want: WANT,
              skills: ["perception"],
            }))
        : [],
    });
  };
  const act = (text: string, ruling: Partial<RulingSpec> = {}) =>
    game.play(text, { tag: "x", ruling: { kind: "automatic", summary: "Done.", ...ruling } });
  const stored = () =>
    JSON.parse(
      query<{ json: string }>(
        "SELECT result_json json FROM turn_attempt_executions WHERE state='committed' ORDER BY rowid DESC LIMIT 1",
      )[0]!.json,
    ) as { applied: { summary: string | null }[]; result: { check: { outcome: string } | null } };
  const told = () => stored().applied.flatMap((entry) => (entry.summary ? [entry.summary] : []));
  const [first, second] = query<{ id: string; name: string }>(
    `SELECT npc_id id,public_name name FROM campaign_npcs_v28 WHERE campaign_id=? AND public_name NOT LIKE 'passer%'
    ORDER BY rowid`,
    game.campaignId,
  );
  const { campaignId, sessionId, actorId } = game;
  const apply = (effects: WorldEffect[], deed?: DeedInput) =>
    createRepository().applyWorldEffects(OWNER, {
      campaignId,
      sessionId,
      actorId,
      origin: "gm",
      sourceId: "test",
      idempotencyKey: randomUUID(),
      effects,
      ...(deed ? { deed } : {}),
    });
  const place = query<{ id: string }>(
    "SELECT location_id id FROM campaign_actor_locations_v28 WHERE campaign_id=? AND actor_id=?",
    campaignId,
    actorId,
  )[0]!.id;
  const bring = (npcId: string) => {
    const there = query(
      "SELECT 1 FROM campaign_npc_presence_v43 WHERE npc_id=? AND state='present' AND location_id=?",
      npcId,
      place,
    ).length;
    if (!there) apply([{ kind: "npc.move", npcId, locationId: place }]);
  };
  bring(first!.id);
  bring(second!.id);
  await act(`I ask ${first!.name} to come with us`, { onSuccess: () => [{ kind: "npc.join", npcId: first!.id }] });
  const trust = () =>
    query<{ trust: number }>(
      "SELECT trust FROM campaign_npc_relationships_v32 WHERE npc_id=? AND actor_id=?",
      first!.id,
      actorId,
    )[0]?.trust ?? 0;
  const rob = () => act(`I pocket what is lying about ${randomUUID()}`, { deed: { kind: "theft", npcId: null } });
  const cards = () => companionCards(getRepositoryDatabase(), campaignId, sessionId, actorId);
  const card = () => cards().find((value) => value.name === first!.name);
  const prompt = (audience: "player" | "gm") =>
    JSON.stringify(
      createRepository().getWorldStateForPrompt(OWNER, campaignId, sessionId, audience, {
        locationId: null,
        actorId: null,
      }),
    );
  return { game, asked, act, stored, told, apply, trust, rob, cards, card, prompt, who: first!, other: second! };
}

describe("a companion's principles", () => {
  it("come with the plans call, stay secret, and are voiced now and then until the last warning", async () => {
    const f = await start();
    const { name } = f.who;
    // Both the recruit and the adventure's second hero, whom nobody plays.
    expect(f.asked[0]!.companions.map((who) => who.companionKind).sort()).toEqual(["actor", "npc"]);
    for (const audience of ["player", "gm"] as const) {
      expect(f.prompt(audience)).not.toContain(ROB);
      expect(f.prompt(audience)).not.toContain(WANT);
      expect(f.prompt(audience)).not.toContain("companion-");
    }
    expect(f.card()).toEqual({ name, feeling: "friendly", principles: [] });
    // The players' page gets the same card, seen from the hero who is played.
    const page = await f.game.http(
      "GET",
      `/api/rpg/v1/campaigns/${f.game.campaignId}/rooms/${f.game.sessionId}/world-state`,
    );
    expect(page.json().companions).toContainEqual({ name, feeling: "friendly", principles: [] });

    const before = f.trust();
    await f.rob();
    expect(f.told()[0]).toBe(`${name} ${ROB}`);
    // More than the eight a mere witness takes away.
    expect(before - f.trust()).toBe(16);
    expect(f.card()).toEqual({ name, feeling: "close to leaving", principles: [ROB] });
    expect(f.prompt("player")).toContain(ROB);
    expect(f.told().join()).toContain(`${name} is close to leaving`);

    // Already past the point of leaving after this one, but the warning came first.
    await f.rob();
    expect(f.told()).not.toContain(`${name} ${ROB}`);
    expect(f.told().join()).toMatch(new RegExp(`${name} no longer travels with .*: ${name} ${ROB}`));
    expect(f.card()).toBeUndefined();
    await f.game.app.close();
  }, 240_000);

  it("speak at most once in three turns", async () => {
    const f = await start();
    const { name } = f.who;
    f.apply([{ kind: "npc.attitude", npcId: f.who.id, actorId: f.game.actorId, affinity: 0, trust: 20, fear: 0 }]);
    f.apply([{ kind: "npc.attitude", npcId: f.who.id, actorId: f.game.actorId, affinity: 0, trust: 20, fear: 0 }]);
    const voiced: boolean[] = [];
    for (let turn = 0; turn < 4; turn += 1) {
      await f.rob();
      voiced.push(f.told().includes(`${name} ${ROB}`));
    }
    expect(voiced).toEqual([true, false, false, true]);

    await f.game.app.close();
  }, 240_000);

  it("never walk off without a warning, however hard the blow", async () => {
    const f = await start();
    const blow = () =>
      f
        .apply([{ kind: "npc.attitude", npcId: f.who.id, actorId: f.game.actorId, affinity: 0, trust: -20, fear: 0 }])
        .applied.map((entry) => entry.summary)
        .join();
    const first = blow();
    expect(first).toContain("close to leaving");
    expect(first).not.toContain("no longer travels");
    expect(blow()).toContain("no longer travels");
    await f.game.app.close();
  }, 240_000);

  it("are guessed from the first deed seen while nobody has described them", async () => {
    const f = await start(false);
    await f.rob();
    expect(f.told().join()).not.toContain("will not have you");
    await f.rob();
    expect(f.told()).toContain(`${f.who.name} will not have you steal`);
    await f.game.app.close();
  }, 240_000);

  it("make them object before a killing in cold blood, once, and the hero decides", async () => {
    const f = await start();
    const { name } = f.who;
    const kill = `I cut down ${f.other.name}`;
    const ruling: Partial<RulingSpec> = {
      kind: "check",
      check: { ...SURE },
      onSuccess: () => [{ kind: "entity.status", entityKind: "npc", entityId: f.other.id, status: "dead" }],
    };
    const dead = () => query("SELECT 1 FROM world_entity_status WHERE entity_id=? AND status='dead'", f.other.id);
    const before = f.trust();
    const warned = await f.act(kill, ruling);
    expect(JSON.stringify(warned.payload)).toContain(`${name} objects: ${name} ${MERCY}.`);
    expect(dead()).toEqual([]);
    expect(f.trust()).toBe(before);
    expect(f.card()!.principles).toEqual([MERCY]);
    await f.act("go ahead", { kind: "conversation" });
    expect(dead()).toHaveLength(1);
    expect(f.trust()).toBeLessThan(before - 12);
    await f.game.app.close();
  }, 240_000);

  it("earn a hand with one roll a day once the companion is devoted", async () => {
    const f = await start();
    const { name } = f.who;
    const help = `${name} helps without being asked: advantage on the roll`;
    await f.act("I search the ground", { kind: "check", check: { ...SURE } });
    expect(f.told()).not.toContain(help);
    for (let step = 0; step < 2; step += 1)
      f.apply([{ kind: "npc.attitude", npcId: f.who.id, actorId: f.game.actorId, affinity: 0, trust: 15, fear: 0 }]);
    expect(f.card()!.feeling).toBe("devoted");
    // Nothing they know about.
    await f.act("I haul on the rope", { kind: "check", check: { ...SURE, ability: "strength", skill: "athletics" } });
    expect(f.told()).not.toContain(help);
    await f.act("I search the ditch", { kind: "check", check: { ...SURE } });
    expect(f.told()).toContain(help);
    await f.act("I search the hedge", { kind: "check", check: { ...SURE } });
    expect(f.told()).not.toContain(help);
    await f.act("I sleep a day away", { onSuccess: () => [{ kind: "time.advance", minutes: 1440 }] });
    await f.act("I search the wall", { kind: "check", check: { ...SURE } });
    expect(f.told()).toContain(help);
    await f.game.app.close();
  }, 240_000);

  it("lead them to ask for help after ten turns, and remember it", async () => {
    const f = await start();
    const { name } = f.who;
    const moves = () =>
      createRepository().getWorldMoves(
        OWNER,
        query<{ id: string }>("SELECT id FROM adventure_turns ORDER BY rowid DESC LIMIT 1")[0]!.id,
      );
    for (let turn = 1; turn < TOGETHER_BEFORE_ASKING - 1; turn += 1) await f.act(`I kick a stone ${turn}`);
    expect(moves().choice).toBeNull();
    await f.act("I kick the last stone");
    expect(moves().choice?.text).toContain(`${name} has travelled with you a while and wants to ${WANT}`);
    await f.act("I make camp", { comeback: `${name} asks you to help find a brother.` });
    expect(f.told().join()).toContain(`takes on an aim: Help ${name} ${WANT}`);
    expect(f.told().join()).not.toContain("An earlier choice");
    expect(moves().choice).toBeNull();

    const [aim] = createRepository().getAttemptContext(
      OWNER,
      query<{ id: string }>("SELECT id FROM adventure_turns ORDER BY rowid DESC LIMIT 1")[0]!.id,
    )!.actor.aims;
    const before = f.trust();
    await f.act("I bring the brother home", {
      kind: "check",
      check: { ...SURE },
      onSuccess: () => [{ kind: "goal.step", goalId: aim!.id, stepId: aim!.steps[0]!.id }],
    });
    expect(f.told()).toContain(`${name} will not forget that you helped`);
    expect(f.trust()).toBe(before + 20);
    await f.game.app.close();
  }, 240_000);

  it("are taken back by a rewind, and do not exist in an assisted campaign", async () => {
    const f = await start();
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
    const before = f.trust();
    await f.rob();
    expect(f.card()!.principles).toEqual([ROB]);
    const back = await game.http("POST", `/api/rpg/v1/campaigns/${game.campaignId}/checkpoint-restores`, {
      checkpointId: made.json().checkpoint.id,
      expectedRevision: game.revision(),
      idempotencyKey: randomUUID(),
    });
    expect(back.statusCode, back.body).toBeLessThan(300);
    expect(f.card()).toEqual({ name: f.who.name, feeling: "friendly", principles: [] });
    expect(f.trust()).toBe(before);

    execute("UPDATE campaign_autonomy SET level='assisted' WHERE campaign_id=?", game.campaignId);
    expect(f.cards()).toEqual([]);
    const lines = f
      .apply([], { actorId: game.actorId, kind: "theft", npcId: null })
      .applied.map((entry) => entry.summary)
      .join();
    expect(lines).not.toContain(ROB);
    await game.app.close();
  }, 240_000);
});

describe("a hero nobody plays", () => {
  function company() {
    const f = skirmish(["goblin"]);
    const db = getRepositoryDatabase();
    const [leader, ally] = f.actors;
    for (const [index, name] of ["The Ford", "The Mill"].entries())
      execute(
        "INSERT INTO campaign_locations_v28 VALUES(?,?,NULL,?,'','public',?)",
        `place-${index}`,
        f.campaign.id,
        name,
        "2036-01-01T00:00:00.000Z",
      );
    for (const actorId of f.actors)
      execute(
        "INSERT OR REPLACE INTO campaign_actor_locations_v28 VALUES(?,?,'place-0',?,0,?)",
        f.campaign.id,
        actorId,
        f.room,
        "2036-01-01T00:00:00.000Z",
      );
    const apply = (effects: WorldEffect[], tags?: PrincipleTag[]) =>
      f.repo.applyWorldEffects(OWNER, {
        campaignId: f.campaign.id,
        sessionId: f.room,
        actorId: leader!,
        origin: "gm",
        sourceId: "test",
        idempotencyKey: randomUUID(),
        effects,
        ...(tags ? { deed: { actorId: leader!, kind: null, npcId: null, tags } } : {}),
      });
    const beside = () => companionsBeside(db, f.campaign.id, f.room, leader!).map((who) => who.name);
    return { ...f, db, leader: leader!, ally: ally!, apply, beside };
  }

  it("has principles too, and stays behind after a warning", () => {
    const f = company();
    expect(f.beside()).toEqual(["Brenna"]);
    f.apply([
      {
        kind: "companion.change",
        does: "learn",
        companionKind: "actor",
        companionId: f.ally,
        principles: [{ line: "will not have you break your word", for: [], against: ["promise-breaking"] }],
      },
    ]);
    const betray = () =>
      f
        .apply([], ["promise-breaking"])
        .applied.map((entry) => entry.summary)
        .join();
    // They object, then warn, and only then stay behind.
    const first = betray();
    expect(first).toContain("Brenna will not have you break your word");
    expect(first).not.toContain("close to leaving");
    expect(betray()).toContain("Brenna is close to leaving. Brenna will not have you break your word");
    const party = () => travellingParty(f.db, f.campaign.id, f.room, f.leader);
    expect(party()).toContain(f.ally);
    expect(betray()).toContain("Brenna will not travel on with you: Brenna will not have you break your word");
    expect(party()).toEqual([f.leader]);
    expect(companionCards(f.db, f.campaign.id, f.room, f.leader)).toEqual([]);
  });

  it("is a person, not a companion, when another player controls them", () => {
    const f = company();
    execute("INSERT INTO principals VALUES('somebody-else','Sam',0)");
    execute(
      "INSERT INTO campaign_memberships(campaign_id,principal_id,role,created_at) VALUES(?,'somebody-else','player','2038-06-01T00:00:00.000Z')",
      f.campaign.id,
    );
    execute(
      "UPDATE campaign_actor_private_state SET controller_principal_id=? WHERE campaign_id=? AND actor_id=?",
      "somebody-else",
      f.campaign.id,
      f.ally,
    );
    expect(f.beside()).toEqual([]);
  });
});

describe("what the server reads for itself", () => {
  it("knows a broken promise and a spared enemy", () => {
    const ruling = { fate: null } as never;
    expect(principleTags(ruling, "I break my promise to the miller", false)).toEqual(["promise-breaking"]);
    expect(principleTags(ruling, "I betray them", false)).toEqual(["promise-breaking"]);
    expect(principleTags(ruling, "I will not break my word", false)).toEqual([]);
    expect(principleTags(ruling, "I break the door", false)).toEqual([]);
    expect(principleTags({ fate: { npcId: "x", does: "release" } } as never, "Go", false)).toEqual(["sparing"]);
    expect(principleTags(ruling, "I betray them", true)).toEqual([]);
  });

  it("keeps only whole descriptions that give nothing away", () => {
    const material = {
      people: [],
      places: [],
      plans: [],
      companions: [{ companionKind: "npc", companionId: "npc:a", name: "Ada", about: "", saw: [] }],
    } as PlanningMaterial;
    const parse = (entry: unknown) =>
      parseCompanions(call("submit_plans", { plans: [], companions: [entry] }), material, (text) =>
        text.includes("Mordax"),
      );
    expect(parse({ companionId: "npc:z", principles: PRINCIPLES })).toEqual([]);
    expect(parse({ companionId: "npc:a", principles: [{ line: "hates Mordax", against: ["theft"] }] })).toEqual([]);
    expect(parse({ companionId: "npc:a", principles: [{ line: "likes soup", for: ["soup"] }] })).toEqual([]);
    expect(parse({ companionId: "npc:a", principles: PRINCIPLES, want: "to see Mordax." })[0]).toEqual({
      kind: "companion.change",
      does: "learn",
      companionKind: "npc",
      companionId: "npc:a",
      principles: PRINCIPLES,
      skills: [],
    });
  });
});
