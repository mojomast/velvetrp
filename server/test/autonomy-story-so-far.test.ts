/** The recap a returning player reads: true, player-safe, free of model calls, and gone with a rewind. */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { StorySoFar, WorldEffect } from "@velvet/contracts";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { LongrunGame, OWNER, execute, query } from "./fixtures/longrunCampaign.js";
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

async function start() {
  const game = new LongrunGame();
  await game.start();
  const act = (text: string, effects: WorldEffect[] = []) =>
    game.play(text, { tag: "x", ruling: { kind: "automatic", summary: "Done.", onSuccess: () => effects } });
  const recap = async () => {
    const response = await game.http(
      "GET",
      `/api/rpg/v1/campaigns/${game.campaignId}/rooms/${game.sessionId}/story-so-far`,
    );
    expect(response.statusCode, response.body).toBe(200);
    return (response.json() as { story: StorySoFar | null }).story;
  };
  const summarize = (tier: "scene" | "arc", text: string) => {
    const { id } = query<{ id: string }>("SELECT id FROM adventure_turns ORDER BY rowid DESC LIMIT 1")[0]!;
    createRepository().insertSceneSummary(OWNER, {
      campaignId: game.campaignId,
      sessionId: game.sessionId,
      tier,
      firstTurnId: id,
      lastTurnId: id,
      turnCount: 1,
      text,
    });
  };
  return { game, act, recap, summarize };
}

it("tells what happened, what is open and nothing secret, without a model call", async () => {
  const f = await start();
  expect(await f.recap()).toBeNull();
  await f.act("I'm going to take over the docks", [
    { kind: "goal.set", title: "Take over the docks", steps: ["Win over the dockhands", "Drive out the boss"] },
  ]);
  const clock = (name: string, visibility: "public" | "gm"): WorldEffect => ({
    kind: "clock.create",
    name,
    segments: 4,
    visibility,
    minutesPerSegment: null,
    onCompleteText: "It ends.",
  });
  await f.act("I make enemies", [clock("The watch closes in", "public"), clock("The hidden knife", "gm")]);
  const calls = f.game.providerRecords.length;
  const story = (await f.recap())!;
  expect(f.game.providerRecords).toHaveLength(calls);
  expect(story.chapters).toEqual([]);
  expect(story.latest.map((turn) => turn.declaration)).toEqual(["I'm going to take over the docks", "I make enemies"]);
  expect(story.latest[0]!.changes[0]).toContain("takes on an aim");
  expect(story.heroes.flatMap((hero) => hero.aims)).toEqual([
    { title: "Take over the docks", open: ["Win over the dockhands", "Drive out the boss"] },
  ]);
  expect(story.heroes.every((hero) => hero.place)).toBe(true);
  expect(story.clocks).toEqual([{ name: "The watch closes in", segments: 4, filled: 0 }]);
  expect(JSON.stringify(story)).not.toContain("hidden knife");
  execute("UPDATE campaign_autonomy SET level='assisted'");
  expect(await f.recap()).toBeNull();
  await f.game.app.close();
}, 60_000);

it("keeps an arc and only the scenes after it, and forgets what a rewind undid", async () => {
  const f = await start();
  await f.act("I look about");
  f.summarize("scene", "Scene one.");
  await f.act("I look again");
  f.summarize("scene", "Scene two.");
  f.summarize("arc", "The first arc.");
  await f.act("I look once more");
  f.summarize("scene", "Scene three.");
  expect((await f.recap())!.chapters.map((chapter) => chapter.text)).toEqual(["The first arc.", "Scene three."]);

  const campaign = `/api/rpg/v1/campaigns/${f.game.campaignId}`;
  const saved = await f.game.http("POST", `${campaign}/checkpoints`, {
    ...query<{ timelineId: string; timelineRevision: number }>(
      `SELECT timeline.id timelineId,timeline.revision timelineRevision FROM campaigns campaign
      JOIN campaign_timelines timeline ON timeline.id=campaign.active_timeline_id WHERE campaign.id=?`,
      f.game.campaignId,
    )[0]!,
    label: "Here",
    expectedRevision: f.game.revision(),
    idempotencyKey: randomUUID(),
  });
  expect(saved.statusCode, saved.body).toBeLessThan(300);
  await f.act("I burn the bridge");
  f.summarize("scene", "The bridge burned.");
  expect(JSON.stringify(await f.recap())).toContain("bridge");
  const restored = await f.game.http("POST", `${campaign}/checkpoint-restores`, {
    checkpointId: saved.json().checkpoint.id,
    expectedRevision: f.game.revision(),
    idempotencyKey: randomUUID(),
  });
  expect(restored.statusCode, restored.body).toBe(201);
  const story = JSON.stringify(await f.recap());
  expect(story).not.toContain("bridge");
  expect(story).toContain("Scene three.");
  await f.game.app.close();
}, 90_000);
