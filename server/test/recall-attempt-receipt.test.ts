import { describe, expect, it } from "vitest";
import { dmFixture } from "./fixtures/dmCampaign.js";
import { useTmpDataDir } from "./helpers.js";
import type { CampaignRecallHit } from "../src/repo/campaign/campaignRecallReadRepo.js";

useTmpDataDir();
const OWNER = "local-owner";

type Fixture = Awaited<ReturnType<typeof dmFixture>>;

function attemptTurn(f: Fixture, declaration: string, key: string) {
  return f.repo.createAdventureTurn(OWNER, {
    campaignId: f.campaign.id,
    sessionId: f.session.id,
    timelineId: f.repo.getCampaign(OWNER, f.campaign.id)!.activeTimelineId,
    actorId: f.actorId,
    declaration,
    expectedCampaignRevision: f.repo.getCampaignAdministration(OWNER, f.campaign.id)!.revision,
    idempotencyKey: key,
  });
}

function commitAttempt(f: Fixture, turnId: string, result: unknown, effects: unknown[]) {
  f.repo.recordTurnAttemptRuling(OWNER, {
    campaignId: f.campaign.id,
    sessionId: f.session.id,
    actorId: f.actorId,
    turnId,
    ruling: { difficulty: 12 },
  });
  return f.repo.commitTurnAttempt(OWNER, turnId, () => ({ result, effects }) as never);
}

const checkResult = (summary: string) => ({
  summary,
  ruling: "check",
  check: {
    ability: "dexterity",
    skill: "sleight-of-hand",
    difficulty: "medium",
    dc: 12,
    total: 15,
    outcome: "success",
  },
});

function recall(f: Fixture, text: string) {
  return f.repo.getCampaignRecall(OWNER, {
    campaignId: f.campaign.id,
    sessionId: f.session.id,
    audience: { kind: "player", actorId: f.actorId },
    query: text,
    purpose: "public-narration",
  })!;
}

describe("campaign recall of committed turn attempts", () => {
  it("recalls a committed attempt by keyword with its check outcome and public effect summary", async () => {
    const f = await dmFixture(true);
    const turn = attemptTurn(f, "I pick the padlock on the chest", "lock-attempt");
    commitAttempt(f, turn.turnId, checkResult("The padlock springs open under your pick."), [
      { kind: "item.gain", label: "brass key", quantity: 1 },
    ]);
    const hits = recall(f, "padlock").hits.filter((hit) => hit.sourceKind === "attempt-receipt");
    expect(hits).toHaveLength(1);
    const hit = hits[0] as CampaignRecallHit;
    expect(hit).toMatchObject({
      sourceKind: "attempt-receipt",
      authority: "committed-outcome",
      rootTurnId: turn.turnId,
    });
    const receipt = JSON.parse(hit.text) as Record<string, unknown>;
    expect(receipt).toMatchObject({
      summary: "The padlock springs open under your pick.",
      ruling: "check",
      check: { outcome: "success", dc: 12, total: 15 },
    });
    expect(receipt.effects).toEqual([expect.stringContaining("brass key")]);
    expect(recall(f, "brass key").hits.some((value) => value.sourceKind === "attempt-receipt")).toBe(true);
  });

  it("never recalls gm-visibility effects carried by a committed attempt", async () => {
    const f = await dmFixture(true);
    const turn = attemptTurn(f, "I search the cellar for anything hidden", "cellar-attempt");
    commitAttempt(f, turn.turnId, checkResult("You turn up a loose board in the cellar."), [
      {
        kind: "fact.set",
        subjectKind: "actor",
        subjectId: f.actorId,
        predicate: "gm-cellar-note",
        value: "gmsecretvault",
        visibility: "gm",
        significance: "minor",
      },
      { kind: "item.gain", label: "tin whistle", quantity: 1 },
    ]);
    const player = recall(f, "cellar");
    const attempt = player.hits.find((hit) => hit.sourceKind === "attempt-receipt");
    expect(attempt).toBeDefined();
    expect(JSON.parse(attempt!.text).effects).toEqual([expect.stringContaining("tin whistle")]);
    expect(JSON.stringify(player).toLowerCase()).not.toContain("gmsecretvault");
    expect(recall(f, "gmsecretvault").hits).toEqual([]);
  });

  it("never recalls another campaign's committed attempts", async () => {
    const f = await dmFixture(true);
    const mine = attemptTurn(f, "I haul the barrel to the dock", "mine");
    commitAttempt(f, mine.turnId, checkResult("The barrel rolls onto the dock."), []);
    const other = await dmFixture(true);
    const foreign = attemptTurn(other, "I haul the barrel to the harbour", "foreign");
    commitAttempt(other, foreign.turnId, checkResult("The foreign barrel rolls into the harbour ember vault."), []);
    const hits = recall(f, "barrel").hits.filter((hit) => hit.sourceKind === "attempt-receipt");
    expect(hits.map((hit) => hit.sourceId)).not.toContain(foreign.turnId);
    expect(recall(f, "ember vault").hits).toEqual([]);
    expect(recall(f, "barrel").hits.some((hit) => hit.sourceKind === "attempt-receipt")).toBe(true);
  });
});
