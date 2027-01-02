/** The story and the map agree about where a hero is, with the lines of a live game in which they did not. */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WorldEffect } from "@velvet/contracts";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { narrationDetailRequest, recordNarrationDetails } from "../src/autonomy/reconcileNarration.js";
import { isCorner, placeInProse } from "../src/autonomy/whereabouts.js";
import { createSessionCookie } from "../src/http/requestPrincipal.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { getRepositoryDatabase } from "../src/repo/repoContext.js";
import type { ProviderCompletionInput, ProviderCompletionResult } from "../src/provider/index.js";
import { LongrunGame, OWNER, call, execute, query, type RulingSpec } from "./fixtures/longrunCampaign.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();
const FLAGS = ["CAMPAIGN", "MECHANICS", "COMBAT"];
beforeEach(() => {
  for (const flag of FLAGS) process.env[`FEATURE_RPG_${flag}`] = "true";
  process.env.VELVET_SESSION_SECRET = "a-secret-for-this-test-only";
});
afterEach(async () => {
  await settleAutopilotBackground();
  for (const flag of FLAGS) delete process.env[`FEATURE_RPG_${flag}`];
  delete process.env.VELVET_SESSION_SECRET;
  closeRepo();
});

const HOME = "Slake-Head";
const VENT = "old vent run";
const COME_UP =
  "Keep the count exactly where it is, and then come up with me — I want you to hear that knock again and point the man out. Crane's counting-house owes Slake-Head an answer, and I'll be the one asking.";
const BELL_POST =
  'I put my back to the bell-post where he can see it and say, "Wait for that knock. When you hear it, don\'t point — just say the coat colour." Then I ask the surveyor to fetch Orra up from the gallery.';
const TO_THE_CART =
  'I stay easy against the bell-post and murmur, "That the knock?" — then I step out to the cart and ask the man in charcoal, friendly, who signs for Crane\'s coin on this rim.';
const COMES_UP =
  "“Up, then.” He climbs ahead of you through the throat of the vent. The two of you come up into morning at Slake-Head — warm stone, coal smoke, boiled wool.";

/** The second seat is played by somebody else once they have signed in. */
class Table extends LongrunGame {
  cookie: string | null = null;
  override async http(method: "GET" | "POST", url: string, payload?: unknown) {
    return this.app.inject({
      method,
      url,
      headers: { "content-type": "application/json", ...(this.cookie ? { cookie: this.cookie } : {}) },
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });
  }
}

async function start() {
  const game = new Table();
  await game.start();
  const act = (text: string, endsAt: string | null, ruling: Partial<RulingSpec> = {}, effects: WorldEffect[] = []) =>
    game.play(text, {
      tag: "x",
      ruling: {
        kind: "automatic",
        summary: "You do it.",
        onSuccess: () => effects,
        scene: { endsAt: endsAt && { name: endsAt, near: true }, people: [] },
        ...ruling,
      },
    });
  const last = () =>
    JSON.parse(
      query<{ json: string }>(
        "SELECT result_json json FROM turn_attempt_executions WHERE state='committed' ORDER BY rowid DESC LIMIT 1",
      )[0]!.json,
    ) as { applied: { effect: WorldEffect; summary: string | null }[]; rejected: { reason: string }[] };
  const turnId = () => query<{ id: string }>("SELECT id FROM adventure_turns ORDER BY rowid DESC LIMIT 1")[0]!.id;
  const context = () => createRepository().getAttemptContext(OWNER, turnId())!;
  const at = (actorId = game.actorId) =>
    query<{ name: string }>(
      `SELECT place.public_name name FROM campaign_actor_locations_v28 here
      JOIN campaign_locations_v28 place USING(campaign_id,location_id) WHERE here.actor_id=?`,
      actorId,
    )[0]!.name;
  const whereIs = (npc: string) =>
    query<{ name: string }>(
      `SELECT place.public_name name FROM campaign_npc_presence_v43 here
      JOIN campaign_locations_v28 place USING(campaign_id,location_id)
      JOIN campaign_npcs_v28 npc ON npc.npc_id=here.npc_id WHERE npc.public_name=? AND here.state='present'`,
      npc,
    )[0]?.name;
  const minutes = () =>
    query<{ m: number }>("SELECT COALESCE(max(elapsed_minutes),0) m FROM world_expeditions_v60")[0]!.m;
  const other = query<{ id: string }>("SELECT id FROM campaign_actors WHERE id<>?", game.actorId)[0]!.id;
  const places = () => query<{ n: number }>("SELECT count(*) n FROM campaign_locations_v28")[0]!.n;
  /** Down where the live game lost its hero, with the vent-hand who holds the rod. */
  const goDown = async () => {
    await act("I step toward the old vent run", VENT, {
      scene: {
        endsAt: { name: VENT, near: true },
        people: [{ name: "rod-setter", about: "A wiry vent-hand in a scorched apron" }],
      },
    });
    expect(at()).toBe(VENT);
    expect(whereIs("rod-setter")).toBe(VENT);
  };
  const move = (npcId: string, locationId: string): WorldEffect => ({ kind: "npc.move", npcId, locationId });
  return { game, act, last, turnId, context, at, whereIs, minutes, other, places, goDown, move };
}

describe("the live game's walk", () => {
  it("takes the hero up with the vent-hand, though the ruling moved only him", async () => {
    const f = await start();
    await f.goDown();
    const before = f.minutes();
    await f.act(COME_UP, VENT, {}, [f.move("rod-setter", HOME), { kind: "time.advance", minutes: 5 }]);
    expect(f.last().rejected).toEqual([]);
    expect(f.at()).toBe(HOME);
    // Whom nobody plays walks along, and one walk is counted once.
    expect(f.at(f.other)).toBe(HOME);
    expect(f.whereIs("rod-setter")).toBe(HOME);
    expect(f.minutes() - before).toBe(10);
    // The narrator is told where that leaves them.
    expect(f.game.lastPrompt("adventure-narration-v1")!.text).toContain(`the character is at ${HOME}`);
    const known = f.places();
    await f.act(BELL_POST, "bell-post");
    await f.act(TO_THE_CART, "the cart by the rim");
    await f.act("I wait by the gate", "gate");
    expect(f.at()).toBe(HOME);
    expect(f.places()).toBe(known);
    expect(f.last().applied).toEqual([]);
    await f.game.app.close();
  }, 120_000);

  it("brings the vent-hand when the ruling moved only the hero", async () => {
    const f = await start();
    await f.goDown();
    await f.act(COME_UP, HOME);
    expect(f.last().rejected).toEqual([]);
    expect(f.at()).toBe(HOME);
    expect(f.whereIs("rod-setter")).toBe(HOME);
    await f.game.app.close();
  }, 90_000);

  it("finds a hero who speaks from the bell-post, whatever the ruling calls it", async () => {
    const f = await start();
    await f.goDown();
    await f.act(BELL_POST, VENT);
    expect(f.at()).toBe(HOME);
    await f.act("I go down again", VENT);
    await f.act("I set myself where he can see me", "bell-post");
    expect(f.at()).toBe(HOME);
    await f.act("I go down again", VENT);
    await f.act("I step out to the cart by the rim", HOME);
    expect(f.at()).toBe(HOME);
    await f.game.app.close();
  }, 120_000);
});

describe("staying put", () => {
  it("leaves the hero where they are when somebody else is sent, spoken of or asked about", async () => {
    const f = await start();
    await f.goDown();
    await f.act("I send him up to fetch the surveyor", VENT, {}, [f.move("rod-setter", HOME)]);
    expect(f.whereIs("rod-setter")).toBe(HOME);
    for (const words of [
      "I look back at the bell-post and think",
      'I mutter, "back at the bell-post I felt safe"',
      "I want to be back at the bell-post, so I hurry the work",
      "I tell him to wait at the bell-post",
      "I sit on the cold stone",
      `I trace ${HOME} on the wall`,
    ])
      await f.act(words, VENT);
    expect(f.at()).toBe(VENT);
    await f.game.app.close();
  }, 150_000);

  it("goes nowhere when the act fails or no way is open, and nobody goes ahead", async () => {
    const f = await start();
    await f.goDown();
    await f.act(COME_UP, HOME, {
      kind: "check",
      check: { ability: "charisma", skill: "persuasion", difficulty: "nearly-impossible", mode: "disadvantage" },
    });
    expect(f.at()).toBe(VENT);
    execute("UPDATE campaign_location_connections_v28 SET route_state='closed'");
    await f.act(COME_UP, VENT, {}, [f.move("rod-setter", HOME)]);
    expect(f.at()).toBe(VENT);
    expect(f.whereIs("rod-setter")).toBe(VENT);
    expect(JSON.stringify(f.last().rejected)).toContain(`still at ${VENT}`);
    await f.game.app.close();
  }, 90_000);

  it("knows a corner from a place", () => {
    for (const corner of ["the cart by the rim", "bell-post", "the gate", "Cart", "wooden bench", "the door"])
      expect(isCorner(corner), corner).toBe(true);
    for (const place of ["Cold Glass gate", "Concord Hall side doors", "Gasward Post", "timber yard", "old arch"])
      expect(isCorner(place), place).toBe(false);
  });
});

describe("the narration", () => {
  it("is followed when it walks the hero to a known place all the same", async () => {
    const f = await start();
    await f.goDown();
    await f.act("I nod to him", VENT);
    const turn = createRepository().getAdventureTurn(OWNER, f.turnId()) as never;
    recordNarrationDetails(createRepository(), turn, [], COMES_UP);
    expect(f.at()).toBe(HOME);
    // Settled once, whatever is recorded again.
    recordNarrationDetails(createRepository(), turn, [], "You climb down to the old vent run.");
    expect(f.at()).toBe(HOME);
    await f.game.app.close();
  }, 90_000);

  it("is followed on a real turn, even when the answer lists no details", async () => {
    const f = await start();
    await f.goDown();
    const game = f.game as unknown as { respond(input: ProviderCompletionInput): ProviderCompletionResult };
    const answer = game.respond.bind(f.game);
    game.respond = (input) => {
      const result = answer(input);
      return result.message.toolCalls?.[0]?.name === "submit_adventure_narration"
        ? call("submit_adventure_narration", { narration: COMES_UP })
        : result;
    };
    const calls = f.game.providerRecords.length;
    const turn = await f.act("I nod to him", VENT);
    expect(turn.narration).toContain("morning at Slake-Head");
    expect(f.at()).toBe(HOME);
    // One planning call with its ruling, and the narration. An arrival calls the Director in, as every arrival does.
    const purposes = f.game.providerRecords.slice(calls).map(({ purpose }) => purpose);
    expect(purposes.filter((purpose) => !purpose.startsWith("director"))).toEqual(["planning", "narration"]);
    // The next turn starts from there without a hitch.
    expect((await f.act("I wait", HOME)).status).toBe(200);
    expect(f.at()).toBe(HOME);
    await f.game.app.close();
  }, 90_000);

  it("moves nobody for a glance, a wish, a sign or another's walk", async () => {
    const f = await start();
    await f.goDown();
    const room = { db: getRepositoryDatabase(), campaignId: f.game.campaignId, here: f.context().currentLocation! };
    expect(placeInProse(room, COMES_UP)).toBe(HOME);
    expect(placeInProse(room, "You take the lantern and climb back to Slake-Head.")).toBe(HOME);
    for (const prose of [
      "You look up toward Slake-Head.",
      "You watch him turn and walk to Slake-Head.",
      "He walks to Slake-Head while you wait.",
      "You step onto the road to Slake-Head.",
      "You would come to Slake-Head by noon.",
      "“You come up to Slake-Head with me,” he says.",
      "You reach Slake-Head's clerk by voice alone.",
      "You come up to Slake-Head. Then you climb down to the old vent run.",
    ])
      expect(placeInProse(room, prose), prose).toBeNull();
    await f.game.app.close();
  }, 90_000);

  it("adds nothing and moves nobody in an assisted campaign", async () => {
    const f = await start();
    await f.goDown();
    const repository = createRepository();
    repository.setCampaignAutonomy(OWNER, f.game.campaignId, {
      level: "assisted",
      maxBeatsPerTurn: 0,
      expectedRevision: repository.getCampaignAutonomy(OWNER, f.game.campaignId).revision,
    });
    const turn = repository.getAdventureTurn(OWNER, f.turnId()) as never;
    expect(narrationDetailRequest(repository, turn, [])).toBeNull();
    recordNarrationDetails(repository, turn, [], COMES_UP);
    expect(f.at()).toBe(VENT);
    await f.game.app.close();
  }, 90_000);
});

it("moves only one's own hero when another player holds the second", async () => {
  const f = await start();
  await f.goDown();
  execute("INSERT INTO principals(id,display_name,is_local) VALUES('player-two','Second player',0)");
  execute(
    "INSERT INTO campaign_memberships VALUES(?,'player-two','player',?)",
    f.game.campaignId,
    new Date().toISOString(),
  );
  execute("UPDATE campaign_actor_private_state SET controller_principal_id='player-two' WHERE actor_id=?", f.other);
  await f.act(COME_UP, VENT, {}, [f.move("rod-setter", HOME)]);
  expect(f.at()).toBe(HOME);
  expect(f.at(f.other)).toBe(VENT);
  const first = f.game.actorId;
  f.game.actorId = f.other;
  f.game.cookie = createSessionCookie("player-two").split(";")[0]!;
  await f.act(BELL_POST, VENT);
  expect(f.at(f.other)).toBe(HOME);
  expect(f.at(first)).toBe(HOME);
  await f.game.app.close();
}, 120_000);

it("is undone by a rewind", async () => {
  const f = await start();
  await f.goDown();
  const campaign = `/api/rpg/v1/campaigns/${f.game.campaignId}`;
  const saved = await f.game.http("POST", `${campaign}/checkpoints`, {
    ...query<{ timelineId: string; timelineRevision: number }>(
      `SELECT timeline.id timelineId,timeline.revision timelineRevision FROM campaigns campaign
      JOIN campaign_timelines timeline ON timeline.id=campaign.active_timeline_id WHERE campaign.id=?`,
      f.game.campaignId,
    )[0]!,
    label: "Down here",
    expectedRevision: f.game.revision(),
    idempotencyKey: randomUUID(),
  });
  expect(saved.statusCode, saved.body).toBeLessThan(300);
  await f.act(COME_UP, VENT, {}, [f.move("rod-setter", HOME)]);
  expect(f.at()).toBe(HOME);
  const restored = await f.game.http("POST", `${campaign}/checkpoint-restores`, {
    checkpointId: saved.json().checkpoint.id,
    expectedRevision: f.game.revision(),
    idempotencyKey: randomUUID(),
  });
  expect(restored.statusCode, restored.body).toBe(201);
  expect(f.at()).toBe(VENT);
  await f.act(COME_UP, HOME);
  expect(f.at()).toBe(HOME);
  await f.game.app.close();
}, 120_000);
