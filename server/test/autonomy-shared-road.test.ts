/** Heroes of different players who walk the same road one turn after another arrive together. */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSessionCookie } from "../src/http/requestPrincipal.js";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { LongrunGame, OWNER, execute, query } from "./fixtures/longrunCampaign.js";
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

/** The table seen from two seats: whoever `seat` names declares the next turn. */
class TwoSeats extends LongrunGame {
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

async function start(level: "autopilot" | "assisted" = "autopilot") {
  const game = new TwoSeats();
  await game.start();
  const { campaignId, sessionId, actorId: first } = game;
  const second = query<{ id: string }>(
    "SELECT id FROM campaign_actors WHERE campaign_id=? AND id<>?",
    campaignId,
    first,
  )[0]!.id;
  execute("INSERT INTO principals(id,display_name,is_local) VALUES('player-two','Second player',0)");
  execute("INSERT INTO campaign_memberships VALUES(?,'player-two','player',?)", campaignId, new Date().toISOString());
  execute("UPDATE campaign_actor_private_state SET controller_principal_id='player-two' WHERE actor_id=?", second);
  if (level === "assisted") {
    const { revision } = createRepository().getCampaignAutonomy(OWNER, campaignId);
    createRepository().setCampaignAutonomy(OWNER, campaignId, {
      level,
      maxBeatsPerTurn: 0,
      expectedRevision: revision,
    });
  }
  const minutes = () =>
    query<{ m: number }>("SELECT COALESCE(max(elapsed_minutes),0) m FROM world_expeditions_v60")[0]!.m;
  const at = (actorId: string) =>
    query<{ id: string; name: string }>(
      `SELECT place.location_id id,place.public_name name FROM campaign_actor_locations_v28 here
      JOIN campaign_locations_v28 place USING(campaign_id,location_id) WHERE here.actor_id=?`,
      actorId,
    )[0]!;
  const next = (from: string, except: string[] = []) =>
    query<{ id: string; name: string }>(
      `SELECT place.location_id id,place.public_name name FROM campaign_location_connections_v28 road
      JOIN campaign_locations_v28 place ON place.location_id=road.to_location_id
      WHERE road.campaign_id=? AND road.from_location_id=? AND road.visibility<>'gm' ORDER BY road.connection_id`,
      campaignId,
      from,
    ).find((place) => !except.includes(place.id))!;
  /** Plays a turn for one hero and returns how long the world's clock moved. */
  const walk = async (actorId: string, words: string, effect?: string) => {
    game.actorId = actorId;
    game.cookie = actorId === second ? createSessionCookie("player-two").split(";")[0]! : null;
    const before = minutes();
    const turn = await game.play(words, {
      tag: "walk",
      ruling: effect
        ? {
            kind: "automatic",
            summary: "You set off",
            onSuccess: () => [{ kind: "party.travel", destination: effect }],
          }
        : { kind: "automatic", summary: "You do it" },
    });
    expect(turn.status).toBe(200);
    return { minutes: minutes() - before, turn };
  };
  const name = (actorId: string) =>
    query<{ name: string }>(
      `SELECT persona.name FROM campaign_actors actor JOIN campaign_characters character
        ON character.id=actor.campaign_character_id JOIN characters persona ON persona.id=character.character_id
      WHERE actor.id=?`,
      actorId,
    )[0]!.name;
  return { game, first, second, minutes, at, next, walk, name, campaignId, sessionId };
}

describe("the same road walked together", () => {
  it("counts the way once, and says that they arrive together", async () => {
    const f = await start();
    const there = f.next(f.at(f.first).id);
    expect(f.at(f.second)).toEqual(f.at(f.first));
    expect((await f.walk(f.first, `I go to ${there.name}`)).minutes).toBeGreaterThan(0);
    expect(f.at(f.second).id).not.toBe(there.id);
    const { minutes, turn } = await f.walk(f.second, `I go to ${there.name}`);
    expect(minutes).toBe(0);
    expect(f.at(f.second).id).toBe(there.id);
    expect(turn.narration).toContain(there.name);
    const transcript = JSON.stringify(
      query("SELECT result_json json FROM world_actor_journey_executions_v1 ORDER BY rowid DESC LIMIT 1"),
    );
    expect(transcript).toContain(`arrivedWith\\":\\"${f.name(f.first)}`);
    // Reading the receipt checks the journey against its own evidence.
    const command = query<{ id: string }>(
      "SELECT command_id id FROM world_actor_journey_executions_v1 ORDER BY rowid DESC LIMIT 1",
    )[0]!.id;
    expect(createRepository().getActorJourneyPublicReceipt(OWNER, f.campaignId, command)).toMatchObject({
      elapsedMinutes: 0,
      arrivedWith: f.name(f.first),
    });
    await f.game.app.close();
  }, 120_000);

  it("holds for a journey a ruling decides, over several roads too", async () => {
    const f = await start();
    const home = f.at(f.first);
    const middle = f.next(home.id);
    const near = new Set(
      query<{ id: string }>(
        "SELECT to_location_id id FROM campaign_location_connections_v28 WHERE from_location_id=?",
        home.id,
      ).map((row) => row.id),
    );
    const far = f.next(middle.id, [home.id, ...near]) ?? middle;
    const alone = (await f.walk(f.first, "I set off across town", far.name)).minutes;
    expect(alone).toBeGreaterThan(0);
    expect(f.at(f.first).id).toBe(far.id);
    expect((await f.walk(f.second, "I set off across town as well", far.name)).minutes).toBe(0);
    expect(f.at(f.second).id).toBe(far.id);
    const told = query<{ json: string }>(
      "SELECT result_json json FROM turn_attempt_executions WHERE state='committed' ORDER BY rowid DESC LIMIT 1",
    )[0]!.json;
    expect(told).toContain(`together with ${f.name(f.first)}`);
    await f.game.app.close();
  }, 120_000);

  it("takes its time for somebody who came later, goes elsewhere, or waits too long", async () => {
    const f = await start();
    const home = f.at(f.first);
    const there = f.next(home.id);
    const elsewhere = f.next(home.id, [there.id]);
    await f.walk(f.first, `I go to ${there.name}`);
    expect((await f.walk(f.second, `I go to ${elsewhere.name}`)).minutes).toBeGreaterThan(0);
    // Back home only after the other had left it, so this is a walk of their own.
    expect((await f.walk(f.second, `I go to ${home.name}`)).minutes).toBeGreaterThan(0);
    expect((await f.walk(f.second, `I go to ${there.name}`)).minutes).toBeGreaterThan(0);

    await f.walk(f.first, `I go to ${home.name}`);
    for (let turn = 0; turn < 6; turn += 1) await f.walk(f.first, `I kick a stone ${randomUUID()}`);
    expect((await f.walk(f.second, `I go to ${home.name}`)).minutes).toBeGreaterThan(0);
    await f.game.app.close();
  }, 180_000);

  it("forgets a journey that a rewind took back", async () => {
    const f = await start();
    const { game, campaignId } = f;
    f.game.cookie = null;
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
    const there = f.next(f.at(f.first).id);
    await f.walk(f.first, `I go to ${there.name}`);
    const back = await game.http("POST", `/api/rpg/v1/campaigns/${campaignId}/checkpoint-restores`, {
      checkpointId: made.json().checkpoint.id,
      expectedRevision: game.revision(),
      idempotencyKey: randomUUID(),
    });
    expect(back.statusCode, back.body).toBeLessThan(300);
    expect((await f.walk(f.second, `I go to ${there.name}`)).minutes).toBeGreaterThan(0);
    await game.app.close();
  }, 120_000);

  it("changes nothing in an assisted campaign", async () => {
    const f = await start("assisted");
    const there = f.next(f.at(f.first).id);
    await f.walk(f.first, `I go to ${there.name}`);
    expect((await f.walk(f.second, `I go to ${there.name}`)).minutes).toBeGreaterThan(0);
    await f.game.app.close();
  }, 120_000);
});
