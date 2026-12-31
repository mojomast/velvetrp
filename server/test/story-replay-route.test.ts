/** The read behind the closing page and the saved replay: the story as one player lived it, and nothing more. */
import path from "node:path";
import DatabaseDriver from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_REPLAY_TURNS, storyReplaySchema, type StoryReplay } from "@velvet/contracts";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { createSessionCookie } from "../src/http/requestPrincipal.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { readStoryReplay, type StoryReplayHttpRepository } from "../src/routes/rpg/v1/storyReplay.js";
import { LongrunGame, OWNER, query, tableCounts } from "./fixtures/longrunCampaign.js";
import { REPLAY_BEATS, playReplayStory } from "./fixtures/replayStory.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();
beforeEach(() => {
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) process.env[`FEATURE_RPG_${flag}`] = "true";
  process.env.VELVET_SESSION_SECRET = "story-replay-secret";
});
afterEach(async () => {
  await settleAutopilotBackground();
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) delete process.env[`FEATURE_RPG_${flag}`];
  delete process.env.VELVET_SESSION_SECRET;
  closeRepo();
});

/** Rewrites rows that production never changes this way. */
function stage(sql: string, ...values: unknown[]): void {
  const db = new DatabaseDriver(path.join(process.env.VELVET_DATA_DIR!, "velvet.sqlite"));
  try {
    db.pragma("foreign_keys=OFF");
    const table = /(?:UPDATE|INTO)\s+(\w+)/i.exec(sql)![1];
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
const url = (game: LongrunGame) => `/api/rpg/v1/campaigns/${game.campaignId}/rooms/${game.sessionId}/replay`;
const get = (game: LongrunGame, principal?: string, at = url(game)) =>
  game.app.inject({
    method: "GET",
    url: at,
    ...(principal ? { headers: { cookie: createSessionCookie(principal).split(";")[0]! } } : {}),
  });
async function replay(game: LongrunGame, principal?: string): Promise<StoryReplay> {
  const response = await get(game, principal);
  expect(response.statusCode, response.body).toBe(200);
  return storyReplaySchema.parse(response.json());
}
function join(game: LongrunGame, principal: string, hero: string | null) {
  stage("INSERT INTO principals(id,display_name,is_local) VALUES(?,?,0)", principal, `Account ${principal}`);
  stage(
    "INSERT INTO campaign_memberships(campaign_id,principal_id,role,created_at) VALUES(?,?,'player',?)",
    game.campaignId,
    principal,
    new Date().toISOString(),
  );
  if (hero)
    stage("UPDATE campaign_actor_private_state SET controller_principal_id=? WHERE actor_id=?", principal, hero);
}
const placeOf = (story: StoryReplay, turn: number, hero: number) => {
  const place = story.turns[turn]!.heroes[hero]!.place;
  return place === null ? null : story.places[place]!.name;
};

describe("story replay", () => {
  it("tells where everybody was, how they fared and what hour it was, to each player their own side", async () => {
    const game = new LongrunGame();
    await game.start();
    const { first, second } = await playReplayStory(game);
    const before = tableCounts();
    const story = await replay(game);
    expect(tableCounts()).toEqual(before);
    expect(story.heroes.map(({ actorId }) => actorId)).toEqual([first, second]);
    expect(story.turns.length).toBeGreaterThanOrEqual(20);
    expect(story.cut).toBe(false);
    expect(story.turns.map(({ say }) => say).slice(0, 3)).toEqual(REPLAY_BEATS.slice(0, 3).map(({ say }) => say));

    // Places follow the journeys, also for the hero who only came along.
    const went = story.turns.findIndex(({ say }) => say === "I go to Gasward Post.");
    expect([placeOf(story, 0, 0), placeOf(story, went - 1, 1)]).toEqual(["Slake-Head", "Slake-Head"]);
    expect([placeOf(story, went, 0), placeOf(story, went, 1)]).toEqual(["Gasward Post", "Gasward Post"]);
    expect(placeOf(story, story.turns.length - 1, 0)).toBe("Slake-Head");
    // The clock never runs back, night comes, and the last turn agrees with the play screen.
    const minutes = story.turns.map(({ time }) => time!.day * 1440 + Number(time!.clock.slice(0, 2)) * 60);
    expect(minutes).toEqual([...minutes].sort((a, b) => a - b));
    expect(story.turns[0]!.time).toMatchObject({ day: 1, clock: "08:15" });
    expect(story.turns.map(({ time }) => time!.phase)).toContain("night");
    const view = createRepository().getTableView(OWNER, game.campaignId, game.sessionId, first)!;
    expect(story.turns.at(-1)!.time).toEqual(view.time);
    expect(story.turns.at(-1)!.heroes.map(({ health }) => health)).toEqual(view.party.map(({ health }) => health));
    expect(story.turns[0]!.heroes[0]!.health).toEqual({ current: 34, max: 34 });
    const rolled = story.turns.filter(({ roll }) => roll);
    expect(rolled.length).toBeGreaterThanOrEqual(4);
    expect(story.turns[0]).toMatchObject({ major: true, changes: [{ kind: "clue" }, { kind: "time" }] });
    expect(story.aims).toEqual([
      expect.objectContaining({ hero: story.heroes[0]!.name, title: "Bring up the four who went below" }),
    ]);

    // The fight: a map, the hurt in words, and an end.
    const fights = story.turns.flatMap(({ fight }) => fight ?? []);
    expect(fights.length).toBeGreaterThanOrEqual(2);
    expect(fights[0]!.over).toBe(false);
    expect(fights.at(-1)!.over).toBe(true);
    // The dice decide how it ends for him: beaten, gone, or giving up while he can still stand.
    const rival = fights.at(-1)!.units.find(({ foe }) => foe)!;
    expect(rival.name).toBe("Rennick Voss");
    expect(rival.out ? ["dead", "down", "gone", "gave up"] : ["unhurt", "hurt", "badly hurt"]).toContain(rival.state);
    expect(story.maps).toHaveLength(1);
    for (const unit of fights.at(-1)!.units) {
      expect(unit.at).not.toBeNull();
      expect(story.maps[0]!.rows[unit.at![1]]![unit.at![0]]).not.toBe(" ");
    }

    // Another player gets the turns they may read, and no account name; a stranger and an idle member get nothing.
    join(game, "player-orra", second);
    join(game, "player-idle", null);
    const theirs = await replay(game, "player-orra");
    const readable = createRepository().getAdventureTurnTranscript("player-orra", game.campaignId, game.sessionId);
    expect(theirs.turns.map(({ say }) => say)).toEqual(readable.map(({ declaration }) => declaration));
    expect(theirs.turns.length).toBeGreaterThan(0);
    expect(theirs.aims).toEqual([]);
    expect(JSON.stringify(theirs)).not.toMatch(/Account |Local owner|player-orra/u);
    for (const refused of [
      await get(game, "player-idle"),
      await get(game, "nobody-at-all"),
      await get(game, undefined, url(game).replace(game.campaignId, "nope")),
      await get(game, undefined, url(game).replace(game.sessionId, "nope")),
    ])
      expect([refused.statusCode, refused.json().code]).toEqual([404, "RPG_CAMPAIGN_NOT_FOUND"]);
    expect((await get(game, undefined, `${url(game)}?as=gm`)).statusCode).toBe(400);

    // What is hidden stays hidden, even from whoever runs the game: the file is made to be passed on.
    stage("UPDATE campaign_locations_v28 SET visibility='gm' WHERE public_name='Cold Kiln'");
    stage(
      `UPDATE campaign_generation_accepted_artifacts_v52 SET visibility='gm' WHERE server_resource_id=
      (SELECT npc_id FROM campaign_npcs_v28 WHERE public_name='Rennick Voss')`,
    );
    stage("UPDATE tactical_map_exploration_v58 SET x=x+100 WHERE x>8");
    const guarded = await replay(game);
    expect(guarded.places.map(({ name }) => name)).not.toContain("Cold Kiln");
    expect(guarded.turns.some(({ heroes }) => heroes[0]!.place === null)).toBe(true);
    expect(guarded.turns.flatMap(({ people }) => people)).not.toContain("Rennick Voss");
    expect(guarded.turns.flatMap(({ fight }) => fight?.units.map(({ name }) => name) ?? [])).not.toContain(
      "Rennick Voss",
    );
    expect(guarded.maps[0]!.rows.every((row) => row.slice(9).trim() === "")).toBe(true);

    // At a game master's table there is no clock and there are no aims, and the story is still a story.
    const repo = createRepository();
    repo.setCampaignAutonomy(OWNER, game.campaignId, {
      level: "assisted",
      maxBeatsPerTurn: 1,
      expectedRevision: repo.getCampaignAutonomy(OWNER, game.campaignId).revision,
    });
    const assisted = await replay(game);
    expect(assisted.turns).toHaveLength(story.turns.length);
    expect(assisted.turns.every(({ time }) => time === null)).toBe(true);
    expect(assisted.aims).toEqual([]);
  }, 200_000);

  it("forgets what was rewound", async () => {
    const game = new LongrunGame();
    await game.start();
    const wait = (say: string, minutes: number) =>
      game.play(say, {
        tag: "wait",
        ruling: { kind: "automatic", summary: "You wait", onSuccess: () => [{ kind: "time.advance", minutes }] },
      });
    await wait("I sit down on the kerb.", 30);
    const timeline = query<{ id: string; revision: number }>(
      `SELECT timeline.id,timeline.revision FROM campaigns campaign JOIN campaign_timelines timeline
      ON timeline.id=campaign.active_timeline_id WHERE campaign.id=?`,
      game.campaignId,
    )[0]!;
    const saved = await game.http("POST", `/api/rpg/v1/campaigns/${game.campaignId}/checkpoints`, {
      timelineId: timeline.id,
      timelineRevision: timeline.revision,
      label: "Before the trouble",
      expectedRevision: game.revision(),
      idempotencyKey: "saved",
    });
    expect(saved.statusCode, saved.body).toBe(201);
    const checkpointId = saved.json().checkpoint.id;
    await game.play("I go to Gasward Post.", {
      tag: "go",
      ruling: {
        kind: "automatic",
        summary: "You go",
        onSuccess: () => [{ kind: "party.travel", destination: "Gasward Post" }],
      },
    });
    expect((await replay(game)).places).toHaveLength(2);
    const restored = await game.http("POST", `/api/rpg/v1/campaigns/${game.campaignId}/checkpoint-restores`, {
      checkpointId,
      expectedRevision: game.revision(),
      idempotencyKey: "rewind",
    });
    expect(restored.statusCode, restored.body).toBe(201);
    await wait("I stay where I am after all.", 60);
    const story = await replay(game);
    expect(story.turns.map(({ say }) => say)).toEqual(["I sit down on the kerb.", "I stay where I am after all."]);
    expect(story.turns.map(({ time }) => time!.clock)).toEqual(["08:30", "09:30"]);
    expect(story.places.map(({ name }) => name)).toEqual(["Slake-Head"]);
  }, 200_000);

  it("keeps the latest turns of a very long story and says that it was cut", async () => {
    const turns = Array.from({ length: MAX_REPLAY_TURNS + 1 }, (_, index) => ({
      turnId: `turn-${index}`,
      actorId: "hero",
      declaration: `Turn ${index}`,
      narration: "So it was.",
      completedAt: "2038-06-01T00:00:00.000Z",
    }));
    const repo = {
      getAdventureTurnTranscript: () => turns,
      getAdventureTurn: () => null,
      getStoryRecord: (_p: string, _c: string, _s: string, told: { turnId: string }[]) => ({
        title: "Long",
        heroes: [{ actorId: "hero", name: "Ada" }],
        places: [],
        maps: [],
        aims: [],
        turns: told.map(({ turnId }) => ({
          turnId,
          hero: 0,
          major: false,
          people: [],
          time: null,
          heroes: [{ place: null, health: null }],
          fight: null,
        })),
      }),
    } as unknown as StoryReplayHttpRepository;
    const story = storyReplaySchema.parse(await readStoryReplay(repo, OWNER, "campaign", "room"));
    expect(story.cut).toBe(true);
    expect(story.turns).toHaveLength(MAX_REPLAY_TURNS);
    expect([story.turns[0]!.say, story.turns.at(-1)!.say]).toEqual(["Turn 1", `Turn ${MAX_REPLAY_TURNS}`]);
  });
});
