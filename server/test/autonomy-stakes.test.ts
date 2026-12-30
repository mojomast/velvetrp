/** Danger is named before the dice, a near miss works at a price, and failing always changes something. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttemptRuling, WorldEffect } from "@velvet/contracts";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import {
  failureEffects,
  goesAhead,
  isNearMiss,
  narrowSuccessEffects,
  stakesWarning,
} from "../src/autonomy/rollStakes.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { LongrunGame, OWNER, execute, query, type CheckSpec } from "./fixtures/longrunCampaign.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();
beforeEach(() => {
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) process.env[`FEATURE_RPG_${flag}`] = "true";
});
afterEach(async () => {
  vi.restoreAllMocks();
  await settleAutopilotBackground();
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) delete process.env[`FEATURE_RPG_${flag}`];
  closeRepo();
});

const harm = (severity: "minor" | "moderate" | "serious" | "deadly"): WorldEffect => ({ kind: "actor.harm", severity });
const mark: WorldEffect = {
  kind: "fact.set",
  subjectKind: "campaign",
  subjectId: "campaign",
  predicate: "leapt",
  value: "The hero made the leap",
  visibility: "public",
  significance: "minor",
};
const ruling = (patch: Partial<AttemptRuling> = {}): AttemptRuling => ({
  kind: "check",
  summary: "You leap.",
  reason: "",
  check: { ability: "dexterity", skill: "acrobatics", difficulty: "hard", mode: "normal" },
  effectsOnSuccess: [mark],
  effectsOnFailure: [harm("serious")],
  ...patch,
});
const healthy = { current: 15, max: 15 };

describe("what is at stake", () => {
  it("warns of a grave danger in plain words", () => {
    const text = stakesWarning(ruling(), "I leap off the tower", healthy, []);
    expect(text).toContain("hard acrobatics check");
    expect(text).toContain("a serious wound");
    expect(text).toContain("15 of 15 health");
  });
  it("does not stop anyone over a scrape, unless a scrape could finish them", () => {
    const scrape = ruling({ effectsOnFailure: [harm("moderate")] });
    expect(stakesWarning(scrape, "I vault the fence", healthy, [])).toBeNull();
    expect(stakesWarning(scrape, "I vault the fence", { current: 3, max: 15 }, [])).not.toBeNull();
    // Somebody badly hurt who has just gone ahead is not stopped at every step, only before something grave.
    expect(stakesWarning(scrape, "I vault the fence", { current: 3, max: 15 }, [], true)).toBeNull();
    expect(stakesWarning(ruling(), "I leap off the tower", { current: 3, max: 15 }, [], true)).not.toBeNull();
  });
  it("respects a player who has already made up their mind", () => {
    expect(stakesWarning(ruling(), "I leap off the tower no matter the cost", healthy, [])).toBeNull();
  });
  it("never names somebody the player cannot see", () => {
    const text = stakesWarning(
      ruling({ effectsOnFailure: [harm("serious"), { kind: "encounter.start", npcId: "hidden" }] }),
      "I leap",
      healthy,
      [{ id: "guard", name: "Guard" }],
    );
    expect(text).toContain("a fight.");
    expect(text).not.toContain("hidden");
  });
  it.each(["yes", "Go ahead.", "yes, do it", "I'll risk it", "ok go for it", "I do it anyway", "I leap!"])(
    "%s accepts the danger",
    (text) => expect(goesAhead(text, "I leap")).toBe(true),
  );
  it.each(["no", "never mind", "yes, but first I tie a rope", "I go ahead to the market", "...", "I climb down"])(
    "%s does not",
    (text) => expect(goesAhead(text, "I leap")).toBe(false),
  );
});

describe("near misses", () => {
  it("counts only a close call, and never one that would decide a life or a fight", () => {
    expect(isNearMiss(ruling(), { total: 17, dc: 20 })).toBe(true);
    expect(isNearMiss(ruling(), { total: 16, dc: 20 })).toBe(false);
    expect(isNearMiss(ruling(), { total: 20, dc: 20 })).toBe(false);
    const kill: WorldEffect = { kind: "entity.status", entityKind: "npc", entityId: "x", status: "dead" };
    expect(isNearMiss(ruling({ effectsOnSuccess: [kill] }), { total: 19, dc: 20 })).toBe(false);
  });
  it("pays the named price, else a softened failure, else time", () => {
    const lost: WorldEffect = { kind: "time.advance", minutes: 30 };
    expect(narrowSuccessEffects(ruling({ cost: [lost] }))).toEqual([mark, lost]);
    expect(narrowSuccessEffects(ruling())).toEqual([mark, harm("moderate")]);
    expect(narrowSuccessEffects(ruling({ effectsOnFailure: [] }))).toEqual([
      mark,
      { kind: "time.advance", minutes: 10 },
    ]);
  });
  it("makes an empty failure cost some time", () => {
    expect(failureEffects(ruling({ effectsOnFailure: [] }))).toEqual([{ kind: "time.advance", minutes: 10 }]);
  });
});

async function start() {
  const game = new LongrunGame();
  await game.start();
  const check: CheckSpec = { ability: "dexterity", skill: "acrobatics", difficulty: "medium", mode: "normal" };
  const fact = (): WorldEffect => ({ ...mark, subjectId: game.campaignId }) as WorldEffect;
  const leap = (text: string, onFailure: WorldEffect[] = [harm("serious")]) =>
    game.play(text, {
      tag: "x",
      ruling: { kind: "check", summary: "You leap.", check, onSuccess: () => [fact()], onFailure: () => onFailure },
    });
  const attempts = () =>
    query<{ state: string; result: string | null }>(
      "SELECT state,result_json result FROM turn_attempt_executions ORDER BY rowid",
    );
  const last = () =>
    JSON.parse(attempts().at(-1)!.result!) as { result: { check: { outcome: string; total: number; dc: number } } };
  return { game, leap, attempts, last };
}

it("names the danger first and rolls the same ruling once the player goes ahead", async () => {
  const f = await start();
  const warned = await f.leap("I leap off the bell tower");
  expect(warned.receipts).toEqual([]);
  expect(warned.narration).toContain("a serious wound");
  expect(warned.payload).toMatchObject({ narrationStatus: { holdReason: "attempt-stakes" } });
  expect(f.attempts()).toEqual([{ state: "ruled", result: null }]);
  const calls = f.game.providerRecords.filter((record) => record.purpose !== "narration").length;
  // The script would answer a second ruling request with something else; none may be made.
  const done = await f.game.play("Go ahead", { tag: "x" });
  expect(done.receipts).toHaveLength(1);
  expect(f.attempts().map((row) => row.state)).toEqual(["ruled", "committed"]);
  const planned = f.game.providerRecords.filter((record) => record.promptVersion === "adventure-planning-v1");
  expect(planned.filter((record) => record.turn === 2)).toEqual([]);
  expect(calls).toBeGreaterThan(0);
  await f.game.app.close();
}, 60_000);

it("forgets the warning once the player does something else", async () => {
  const f = await start();
  await f.leap("I leap off the bell tower");
  await f.leap("I hop over a puddle", []);
  await f.game.play("yes", { tag: "x" });
  expect(f.attempts().filter((row) => row.state === "committed")).toHaveLength(1);
  await f.game.app.close();
}, 60_000);

it("does not stop to ask when the campaign is fully autonomous", async () => {
  const f = await start();
  execute("UPDATE campaign_autonomy SET level='full'");
  const turn = await f.leap("I leap off the bell tower");
  expect(turn.receipts).toHaveLength(1);
  await f.game.app.close();
}, 60_000);

it("a near miss succeeds and costs something, and a bare failure costs time", async () => {
  const f = await start();
  const seen = new Set<string>();
  for (let round = 0; round < 60 && seen.size < 3; round += 1) {
    await f.leap(`I vault fence number ${round}`, []);
    const { check } = f.last().result;
    const row = JSON.parse(f.attempts().at(-1)!.result!) as { applied: { effect: WorldEffect }[] };
    const kinds = row.applied.map((entry) => entry.effect.kind);
    const expected = check.total >= check.dc ? "success" : check.total >= check.dc - 3 ? "partial" : "failure";
    expect(check.outcome).toBe(expected);
    if (expected === "success") expect(kinds).toEqual(["fact.set"]);
    if (expected === "partial") {
      expect(f.game.lastPrompt("adventure-narration-v1")?.text).toMatch(/outcome\\+":\\+"success at a cost/);
      const { command } = query<{ command: string }>(
        "SELECT command_id command FROM turn_attempt_executions ORDER BY rowid DESC LIMIT 1",
      )[0]!;
      const shown = await f.game.http("GET", `/api/rpg/v1/campaigns/${f.game.campaignId}/commands/${command}/receipt`);
      expect(shown.statusCode, shown.body).toBe(200);
      expect(shown.body).toContain('"partial"');
    }
    if (expected === "partial") expect(kinds).toEqual(["fact.set", "time.advance"]);
    if (expected === "failure") expect(kinds).toEqual(["time.advance"]);
    seen.add(expected);
  }
  expect([...seen].sort()).toEqual(["failure", "partial", "success"]);
  await f.game.app.close();
}, 240_000);

it("tells the standalone ruling about the player's limits", async () => {
  const f = await start();
  const current = createRepository().getSessionZeroSafetyPolicy(OWNER, f.game.campaignId)!;
  createRepository().updateSessionZeroSafetyPolicy(OWNER, f.game.campaignId, {
    hardLimits: ["Spiders"],
    veils: [],
    pvpPolicy: current.pvpPolicy,
    romancePolicy: current.romancePolicy,
    lethalityPolicy: current.lethalityPolicy,
    expectedRevision: current.revision,
    idempotencyKey: "limits",
  });
  await f.game.play("I kick the door down", {
    tag: "x",
    ruling: { kind: "conversation", summary: "x" },
    retry: { kind: "automatic", summary: "You kick." },
  });
  const asked = f.game.lastPrompt("attempt-ruling-v1");
  expect(asked?.text).toContain("Spiders");
  await f.game.app.close();
}, 60_000);
