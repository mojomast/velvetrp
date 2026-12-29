/** A clue missed on a bad roll is kept, can be reached another way, and turns up by itself in the end. */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { AttemptClue, WorldEffect } from "@velvet/contracts";
import { parseAttemptRuling } from "../src/autonomy/attemptResolver.js";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { retells } from "../src/repo/worldState/clues.js";
import { LongrunGame, OWNER, call, execute, query, type RulingSpec } from "./fixtures/longrunCampaign.js";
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

const LEDGER = "The harbour ledger was signed twice in the same hand";

async function start() {
  const game = new LongrunGame();
  await game.start();
  const play = (text: string, ruling: Partial<RulingSpec>) =>
    game.play(text, { tag: "x", ruling: { kind: "automatic", summary: "You try it.", ...ruling } });
  // Difficulty 30 is out of reach for a starting hero, near miss included.
  const fail = (text: string, clue: AttemptClue | null, onSuccess: () => WorldEffect[] = () => []) =>
    play(text, {
      kind: "check",
      check: { ability: "wisdom", skill: "perception", difficulty: "nearly-impossible", mode: "normal" },
      clue,
      onSuccess,
    });
  const last = () =>
    JSON.parse(
      query<{ json: string }>(
        "SELECT result_json json FROM turn_attempt_executions WHERE state='committed' ORDER BY rowid DESC LIMIT 1",
      )[0]!.json,
    ) as { result: { missed?: { text: string } }; applied: { summary: string | null }[] };
  const told = () => last().applied.flatMap((entry) => (entry.summary ? [entry.summary] : []));
  const open = () =>
    createRepository().getOpenClues(
      OWNER,
      query<{ id: string }>("SELECT id FROM adventure_turns ORDER BY rowid DESC LIMIT 1")[0]!.id,
    );
  const missed = () => open().filter((clue) => clue.missed);
  return { game, play, fail, last, told, open, missed };
}

it("keeps a missed clue from the player and offers it again to the next approach", async () => {
  const f = await start();
  await f.fail("I search the desk", { clueId: null, text: LEDGER });
  expect(f.last().result.missed!.text).toBe(LEDGER);
  expect(f.told().join()).not.toContain("ledger");
  const turn = f.game.turns.at(-1)!;
  expect(JSON.stringify(turn.payload)).not.toContain("signed twice");
  const narrated = f.game.providerRecords.filter((record) => record.purpose === "narration");
  expect(narrated.some((record) => record.text.includes("signed twice"))).toBe(false);

  const [clue] = f.missed();
  expect(clue).toMatchObject({ text: LEDGER, missed: { turnsAgo: 0 } });
  await f.play("I ask the clerk about it", { clue: { clueId: clue!.clueId, text: null } });
  // The game master was shown the clue and that it was missed.
  expect(f.game.providerRecords.some((record) => record.text.includes(clue!.clueId))).toBe(true);
  expect(f.told()).toContain(`Clue found: ${LEDGER}`);
  expect(f.missed()).toEqual([]);
  const state = createRepository().getRoomWorldState(OWNER, f.game.campaignId, f.game.sessionId);
  expect(state.facts).toContainEqual(expect.objectContaining({ predicate: "clue", value: LEDGER }));
  await f.game.app.close();
}, 60_000);

it("brings a missed clue back by itself after four more turns, once", async () => {
  const f = await start();
  await f.fail("I search the desk", { clueId: null, text: LEDGER });
  for (let index = 0; index < 4; index += 1) {
    await f.play(`I walk about ${index}`, {});
    expect(f.told().join()).not.toContain("ledger");
  }
  await f.play("I kick a stone", {});
  expect(f.told()).toContain(`Something missed earlier comes to light: ${LEDGER}`);
  await f.play("I kick another stone", {});
  expect(f.told().join()).not.toContain("ledger");
  await f.game.app.close();
}, 90_000);

it("failing at the same clue again does not start the wait over, and even a failure lets it turn up", async () => {
  const f = await start();
  await f.fail("I search the desk", { clueId: null, text: LEDGER });
  for (let index = 0; index < 4; index += 1) {
    const [clue] = f.missed();
    await f.fail(`I search again ${index}`, { clueId: clue!.clueId, text: null });
    expect(f.missed()).toHaveLength(1);
  }
  await f.fail("I search one last time", { clueId: f.missed()[0]!.clueId, text: null });
  expect(f.told()).toContain(`Something missed earlier comes to light: ${LEDGER}`);
  expect(f.missed()).toEqual([]);
  await f.game.app.close();
}, 90_000);

it("offers the prepared story's own clues and marks a found one as discovered", async () => {
  const f = await start();
  await f.play("I look about", {});
  // Its scene is still shut, so the clue is offered only where it lies.
  expect(f.open()).toEqual([]);
  const { name } = query<{ name: string }>(
    `SELECT place.public_name name FROM campaign_generation_accepted_artifacts_v52 artifact
      JOIN campaign_locations_v28 place ON place.location_id=artifact.server_resource_id
      WHERE artifact.artifact_key='gasward-post'`,
  )[0]!;
  await f.play("I set off across town", { onSuccess: () => [{ kind: "party.travel", destination: name }] });
  const clue = f.open().find((entry) => entry.story);
  expect(clue).toMatchObject({ place: expect.any(String), text: expect.stringContaining("posted chart") });
  const discovered = () =>
    query("SELECT 1 FROM story_discoveries_v34 WHERE campaign_id=? AND clue_id=?", f.game.campaignId, clue!.clueId);
  await f.fail("I study the place", { clueId: clue!.clueId, text: null });
  expect(discovered()).toHaveLength(0);
  expect(f.missed().map((entry) => entry.clueId)).toEqual([clue!.clueId]);
  await f.play("I study it with fresh eyes", { clue: { clueId: clue!.clueId, text: null } });
  expect(f.told()).toContain(`Clue found: ${clue!.text}`);
  expect(discovered()).toHaveLength(1);
  expect(
    query("SELECT 1 FROM story_node_state_v34 WHERE node_id=? AND status='revealed'", clue!.story!.opens[0]),
  ).toHaveLength(1);
  expect(f.open().some((entry) => entry.clueId === clue!.clueId)).toBe(false);
  await f.game.app.close();
}, 60_000);

it("treats a clue written as a fact as the same clue, and tells it once", async () => {
  const f = await start();
  await f.fail("I search the desk", { clueId: null, text: LEDGER });
  await f.play("I ask the clerk", {
    onSuccess: () => [
      {
        kind: "fact.set",
        subjectKind: "campaign",
        subjectId: f.game.campaignId,
        predicate: "ledger",
        value: LEDGER,
        visibility: "public",
        significance: "minor",
      },
    ],
  });
  expect(f.told().filter((line) => line.includes("ledger"))).toEqual([`Clue found: ${LEDGER}`]);
  await f.game.app.close();
}, 60_000);

it("forgets a miss that a rewind undid, and gives back a clue whose finding was undone", async () => {
  const f = await start();
  await f.fail("I search the desk", { clueId: null, text: LEDGER });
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
  await f.play("I ask the clerk", { clue: { clueId: f.missed()[0]!.clueId, text: null } });
  await f.fail("I search the cellar", { clueId: null, text: "The cellar door was forced from inside" });
  expect(f.missed().map((clue) => clue.text)).toEqual(["The cellar door was forced from inside"]);
  const restored = await f.game.http("POST", `${campaign}/checkpoint-restores`, {
    checkpointId: saved.json().checkpoint.id,
    expectedRevision: f.game.revision(),
    idempotencyKey: randomUUID(),
  });
  expect(restored.statusCode, restored.body).toBe(201);
  expect(f.missed().map((clue) => clue.text)).toEqual([LEDGER]);
  execute("UPDATE campaign_autonomy SET level='assisted'");
  expect(f.open()).toEqual([]);
  await f.game.app.close();
}, 90_000);

it("reads a clue from a careless ruling without losing the ruling", () => {
  const read = (clue: unknown) =>
    parseAttemptRuling(
      call("submit_attempt_ruling", {
        kind: "automatic",
        summary: "You look.",
        reason: "",
        check: null,
        effectsOnSuccess: [],
        effectsOnFailure: [],
        clue,
      }),
    );
  expect(read({ text: " A torn sleeve " })!.clue).toEqual({ clueId: null, text: "A torn sleeve" });
  for (const junk of [null, "a sleeve", {}, { clueId: "", text: " " }, { clueId: "not an id!", text: null }])
    expect(read(junk)!.clue).toBeNull();
});

it("knows a reworded clue from a different one", () => {
  const clue =
    "The dish's rim has cracked fresh and the warm draught from the grate now runs crosswise toward the deep galleries — the beetles climbed up along that new pull.";
  const again =
    "Fresh cracks ring the subsidence dish and the grate's warm draught now runs crosswise, pulling toward the deep galleries — the beetles came up along that new pull";
  expect(retells(clue, again)).toBe(true);
  expect(retells(clue, "The clerk by the grate keeps two ledgers and hides the second one")).toBe(false);
  expect(retells("A torn sleeve", "A torn letter")).toBe(false);
});
