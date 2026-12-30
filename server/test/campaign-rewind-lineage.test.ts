/**
 * A rewound campaign still remembers what happened before its checkpoint, and nothing after it.
 * Plays a Quick Adventure over the real turn stream, rewinds, and reads the story back.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { completedTurnCount } from "../src/repo/autopilotReadRepo.js";
import { getRepositoryDatabase } from "../src/repo/repoContext.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { LongrunGame, OWNER, query, type RulingSpec } from "./fixtures/longrunCampaign.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();

beforeEach(() => {
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) process.env[`FEATURE_RPG_${flag}`] = "true";
});
afterEach(async () => {
  vi.useRealTimers();
  await settleAutopilotBackground();
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) delete process.env[`FEATURE_RPG_${flag}`];
  closeRepo();
});

const automatic: RulingSpec = { kind: "automatic", summary: "It is done." };
const play = async (game: LongrunGame, declaration: string) => {
  const turn = await game.play(declaration, { tag: "deed", ruling: automatic });
  expect(turn.outcome, declaration).toBe("done");
  return turn;
};

function checkpoint(game: LongrunGame): string {
  const timeline = query<{ id: string; revision: number }>(
    `SELECT timeline.id,timeline.revision FROM campaigns campaign JOIN campaign_timelines timeline
      ON timeline.id=campaign.active_timeline_id WHERE campaign.id=?`,
    game.campaignId,
  )[0]!;
  return createRepository().createCampaignCheckpoint(OWNER, game.campaignId, {
    timelineId: timeline.id,
    timelineRevision: timeline.revision,
    label: "Here",
    expectedRevision: game.revision(),
    idempotencyKey: `cp-${randomUUID()}`,
  }).value.id;
}

const rewind = (game: LongrunGame, checkpointId: string) =>
  createRepository().restoreCampaignCheckpoint(OWNER, game.campaignId, {
    checkpointId,
    expectedRevision: game.revision(),
    idempotencyKey: `rewind-${randomUUID()}`,
  });

const transcript = async (game: LongrunGame): Promise<{ turnId: string; declaration: string }[]> => {
  const response = await game.http(
    "GET",
    `/api/rpg/v1/adventure-turns/transcript?campaignId=${game.campaignId}&sessionId=${game.sessionId}`,
  );
  expect(response.statusCode, response.body).toBe(200);
  return response.json().turns;
};
const declarations = async (game: LongrunGame) => (await transcript(game)).map((turn) => turn.declaration);

const recalled = (game: LongrunGame, words: string) =>
  JSON.stringify(
    createRepository().getCampaignRecall(OWNER, {
      campaignId: game.campaignId,
      sessionId: game.sessionId,
      audience: { kind: "player", actorId: game.actorId },
      query: words,
      purpose: "adventure-planning",
    })!.hits,
  );

/** A scene summary of the named transcript turns, as the background writer would record one. */
async function summarize(game: LongrunGame, text: string): Promise<void> {
  const turns = await transcript(game);
  createRepository().insertSceneSummary(OWNER, {
    campaignId: game.campaignId,
    sessionId: game.sessionId,
    tier: "scene",
    firstTurnId: turns[0]!.turnId,
    lastTurnId: turns.at(-1)!.turnId,
    turnCount: turns.length,
    text,
  });
}
const summaries = (game: LongrunGame) =>
  createRepository()
    .listSceneSummaries(OWNER, game.campaignId, game.sessionId)
    .map((summary) => summary.text);

const completed = (game: LongrunGame) => {
  createRepository();
  return completedTurnCount(getRepositoryDatabase(), game.campaignId, game.sessionId);
};

describe("history after a rewind", () => {
  it("keeps what led to the checkpoint and forgets what came after, even within one millisecond", async () => {
    const game = new LongrunGame();
    await game.start();
    await play(game, "I find the amber lantern under the well.");
    await summarize(game, "SUMMARY-BEFORE: the lantern was found.");
    // Everything from here to the rewind happens in the same millisecond as the checkpoint.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    await play(game, "I wipe the amber lantern clean.");
    const saved = checkpoint(game);
    const directed = () =>
      createRepository()
        .getDmHistory(OWNER, game.campaignId, game.sessionId)
        .runs.filter((run) => run.narration)
        .map((run) => run.runId);
    const directedBefore = directed();
    expect(directedBefore.length).toBeGreaterThan(0);
    await play(game, "I burn the cobalt warehouse.");
    await summarize(game, "SUMMARY-AFTER: the warehouse burned.");
    expect(summaries(game)).toHaveLength(2);
    const abandoned = (await transcript(game)).at(-1)!;
    expect(recalled(game, "cobalt warehouse")).toContain("cobalt");

    rewind(game, saved);

    expect(await declarations(game)).toEqual([
      "I find the amber lantern under the well.",
      "I wipe the amber lantern clean.",
    ]);
    expect(directed()).toEqual(directedBefore);
    vi.useRealTimers();
    expect(recalled(game, "amber lantern well")).toContain("amber lantern under the well");
    expect(recalled(game, "cobalt warehouse")).not.toContain("cobalt");
    expect(summaries(game)).toEqual(["SUMMARY-BEFORE: the lantern was found."]);
    expect(completed(game)).toBe(2);

    // Inherited turns are history only: no retry or swipe of them, and no new rows from trying.
    const inherited = (await transcript(game))[0]!;
    for (const turn of [inherited, abandoned]) {
      const before = query("SELECT id FROM adventure_turns").length;
      const retry = await game.http("POST", "/api/rpg/v1/adventure-turns/stream", {
        campaignId: game.campaignId,
        sessionId: game.sessionId,
        actorId: game.actorId,
        priorTurnId: turn.turnId,
        variant: "narration-retry",
        expectedRevision: game.revision(),
        idempotencyKey: `retry-${randomUUID()}`,
      });
      expect(retry.statusCode, retry.body).toBe(409);
      expect(query("SELECT id FROM adventure_turns")).toHaveLength(before);
    }

    const next = await play(game, "I carry the amber lantern onward.");
    expect(await declarations(game)).toEqual([
      "I find the amber lantern under the well.",
      "I wipe the amber lantern clean.",
      "I carry the amber lantern onward.",
    ]);
    expect(completed(game)).toBe(3);
    const planning = game.providerRecords.filter(
      (record) => record.turn === next.index && record.purpose === "planning",
    );
    expect(planning.length).toBeGreaterThan(0);
    const prompt = planning.map((record) => record.text).join("");
    expect(prompt).toContain("amber lantern under the well");
    expect(prompt).not.toContain("cobalt");
    expect(prompt).not.toContain("SUMMARY-AFTER");
  }, 240_000);

  it("follows the lineage through nested rewinds", async () => {
    const game = new LongrunGame();
    await game.start();
    await play(game, "I plant the first oak.");
    const first = checkpoint(game);
    await play(game, "I fell the doomed birch.");
    rewind(game, first);
    await play(game, "I plant the second rowan.");
    const second = checkpoint(game);
    await play(game, "I fell the doomed willow.");
    rewind(game, second);
    await play(game, "I plant the third yew.");

    expect(await declarations(game)).toEqual([
      "I plant the first oak.",
      "I plant the second rowan.",
      "I plant the third yew.",
    ]);
    const memory = recalled(game, "plant fell oak birch rowan willow yew");
    for (const word of ["oak", "rowan", "yew"]) expect(memory).toContain(word);
    expect(memory).not.toContain("doomed");

    // Going back past the second branch forgets it as well.
    rewind(game, first);
    expect(await declarations(game)).toEqual(["I plant the first oak."]);
    expect(recalled(game, "rowan yew oak")).not.toMatch(/rowan|yew/);
  }, 240_000);
});

describe("what a rewind undoes", () => {
  it("returns a claimed reward, clue, faction standing and superseded fact, and waits for turns", async () => {
    const game = new LongrunGame();
    await game.start();
    const { campaignId, actorId, sessionId } = game;
    const repo = createRepository();
    const one = (sql: string) => query<{ value: number }>(sql, campaignId)[0]?.value ?? 0;
    const storyRevision = () => one("SELECT revision value FROM story_campaign_revisions_v34 WHERE campaign_id=?");
    const questRevision = () => one("SELECT revision value FROM quest_domain_revisions_v33 WHERE campaign_id=?");
    const factionRevision = () => one("SELECT revision value FROM world_narrative_revisions_v32 WHERE campaign_id=?");

    repo.createCampaignStorylineGraph(OWNER, campaignId, {
      storyline: {
        storylineId: "rewind-story",
        title: "Story",
        summary: null,
        nodes: [{ nodeId: "rewind-node", title: "Door", description: null, gmNotes: "n", revealThreshold: 0 }],
        edges: [],
        plotPoints: [],
        clues: [
          {
            clueId: "rewind-clue",
            title: "Scratch",
            content: "A scratch",
            truth: "A key",
            gmNotes: "n",
            revealThreshold: 1,
            sources: [{ sourceId: "rewind-source", kind: "node", targetId: "rewind-node" }],
          },
        ],
      },
      expectedRevision: storyRevision(),
      idempotencyKey: "rewind-story",
    });
    repo.createCampaignQuest(OWNER, campaignId, {
      quest: {
        questId: "rewind-quest",
        storylineId: "rewind-story",
        title: "Errand",
        description: "Public",
        visibility: "public",
        journalText: "Begins.",
        objectives: [
          {
            objectiveId: "step",
            description: "Step",
            targetProgress: 1,
            dependencyObjectiveIds: [],
            visibility: "public",
          },
        ],
        rewards: [{ rewardId: "purse", kind: "currency", amount: 30, label: "Gold", visibility: "public" }],
      },
      expectedRevision: questRevision(),
      idempotencyKey: "rewind-quest",
    });
    const command = (body: Record<string, unknown>, key: string) =>
      repo.executeQuestCommand(OWNER, "rewind-quest", {
        ...body,
        expectedRevision: questRevision(),
        idempotencyKey: key,
      } as never);
    command({ kind: "accept" }, "accept");
    command({ kind: "advance-objective", objectiveId: "step" }, "advance");

    const faction = (name: string) =>
      repo.createCampaignFaction(OWNER, campaignId, {
        name,
        publicState: { description: name },
        privateState: { gmNotes: "", visibility: "public" },
        expectedRevision: factionRevision(),
        idempotencyKey: `faction-${randomUUID()}`,
      }).faction.factionId;
    const wardens = faction("Rewind Wardens");
    const tides = faction("Rewind Tides");
    const relate = (disposition: "allied" | "hostile") =>
      repo.setFactionRelation(OWNER, wardens, {
        toFactionId: tides,
        disposition,
        expectedRevision: factionRevision(),
        idempotencyKey: `relate-${randomUUID()}`,
      });
    const renown = (delta: number) =>
      repo.changeFactionReputation(OWNER, wardens, {
        subjectActorId: actorId,
        delta,
        reason: "deed",
        expectedRevision: factionRevision(),
        idempotencyKey: `renown-${randomUUID()}`,
      });
    relate("allied");
    renown(5);
    const place = query<{ id: string }>(
      "SELECT location_id id FROM campaign_actor_locations_v28 WHERE actor_id=?",
      actorId,
    )[0]!.id;
    const assert = (value: string) =>
      repo.applyWorldEffects(OWNER, {
        campaignId,
        sessionId,
        actorId,
        origin: "gm",
        sourceId: `fact-${randomUUID()}`,
        idempotencyKey: `fact-${randomUUID()}`,
        effects: [
          {
            kind: "fact.set",
            subjectKind: "location",
            subjectId: place,
            predicate: "gate",
            value,
            visibility: "public",
            significance: "major",
          },
        ],
      });
    assert("sealed");

    const state = () => ({
      wallet: query(
        "SELECT currency_code,balance_minor FROM rpg_wallets_v25 WHERE actor_id=? AND balance_minor<>0",
        actorId,
      ),
      claims: query("SELECT reward_id FROM quest_reward_claims_v33 WHERE quest_id='rewind-quest'"),
      clues: query("SELECT clue_id FROM story_discoveries_v34 WHERE storyline_id='rewind-story'"),
      node: query("SELECT status FROM story_node_state_v34 WHERE storyline_id='rewind-story'"),
      relation: query("SELECT relation FROM campaign_faction_relations_v32 WHERE from_faction_id=?", wardens),
      renown: query("SELECT sum(delta) total FROM campaign_faction_reputation_v32 WHERE faction_id=?", wardens),
      gate: query("SELECT value_text FROM world_facts WHERE predicate='gate' AND superseded_at IS NULL"),
    });
    const saved = checkpoint(game);
    const then = state();

    const claim = (key: string) => command({ kind: "claim-reward", actorId, rewardId: "purse" }, key);
    claim("claim-first");
    for (const [kind, targetId] of [
      ["reveal-node", "rewind-node"],
      ["reveal-clue", "rewind-clue"],
    ] as const)
      repo.executeStorylineCommand(OWNER, "rewind-story", {
        kind,
        targetId,
        data: {},
        expectedRevision: storyRevision(),
        idempotencyKey: kind,
      });
    relate("hostile");
    renown(7);
    assert("open");
    const after = state();
    for (const key of Object.keys(then) as (keyof typeof then)[])
      expect(after[key], `${key} did not change`).not.toEqual(then[key]);

    rewind(game, saved);
    expect(state()).toEqual(then);

    // The reward can be claimed again, exactly once.
    claim("claim-again");
    expect(state().wallet).toEqual(after.wallet);
    expect(() => claim("claim-twice")).toThrow();
    expect(state().wallet).toEqual(after.wallet);
    // The superseded value can be asserted anew.
    assert("open");
    expect(state().gate).toEqual([{ value_text: "open" }]);

    // A declared turn would commit into whichever timeline is active when it finishes.
    const now = state();
    repo.createAdventureTurn(OWNER, {
      campaignId,
      timelineId: query<{ id: string }>("SELECT active_timeline_id id FROM campaigns WHERE id=?", campaignId)[0]!.id,
      sessionId,
      actorId,
      declaration: "I hesitate.",
      expectedCampaignRevision: game.revision(),
      idempotencyKey: "outstanding",
    });
    expect(() => rewind(game, saved)).toThrow(/turn is outstanding/);
    expect(state()).toEqual(now);
  }, 240_000);
});
