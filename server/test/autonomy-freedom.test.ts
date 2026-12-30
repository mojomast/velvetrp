/**
 * Player freedom: forty ordinary player sentences each run through the attack detector, the
 * declaration classifier and one full HTTP turn with a scripted resolver. Every sentence must end
 * in a committed outcome, a conversation, or a stated reason, and never in the generic
 * "nothing has changed" line the orchestrator uses when it has nothing to say.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectAttackTarget } from "../src/agent/attackIntent.js";
import { declarationIntent } from "../src/agent/adventureOrchestrator.js";
import type { CombatInitiationCandidate } from "../src/repo/encounter/encounterReadRepo.js";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { closeRepo } from "../src/repo/index.js";
import { LongrunGame, type RulingSpec, type TurnSpec } from "./fixtures/longrunCampaign.js";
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

type Expected = "committed" | "conversation" | "reason";
interface Sentence {
  text: string;
  expected: Expected;
}

const committed = (summary: string): RulingSpec => ({
  kind: "automatic",
  summary,
  onSuccess: () => [{ kind: "item.gain", label: "trinket of the afternoon", quantity: 1 }],
});
const talk = (summary: string): RulingSpec => ({ kind: "conversation", summary });
const impossible = (summary: string, reason: string): RulingSpec => ({ kind: "impossible", summary, reason });

/** The sentences, with the outcome the scripted resolver is asked to rule for each one. */
const FREEDOM_SENTENCES: Sentence[] = [
  { text: "I pick up the loose coin from the step", expected: "committed" },
  { text: "I open the wooden chest by the door", expected: "committed" },
  { text: "I search the crates for anything useful", expected: "committed" },
  { text: "I climb onto the low wall", expected: "committed" },
  { text: "I sit down on the bench for a while", expected: "committed" },
  { text: "I light a candle from the lantern", expected: "committed" },
  { text: "I eat some of the bread I am carrying", expected: "committed" },
  { text: "I drink water from the well", expected: "committed" },
  { text: "I knock on the door of the archive", expected: "committed" },
  { text: "I write a short note on a scrap of paper", expected: "committed" },
  { text: "I pocket the letter from the table", expected: "committed" },
  { text: "I drop my pack beside the post", expected: "committed" },
  { text: "I tie the rope to the iron post", expected: "committed" },
  { text: "I cook a pot of stew over the fire", expected: "committed" },
  { text: "I pick the lock on the storeroom", expected: "committed" },
  { text: "I take the lantern off its hook", expected: "committed" },
  { text: "I put a coin in the offering box", expected: "committed" },
  { text: "I ask the baker how much the bread costs", expected: "conversation" },
  { text: "What do you know about the Steps?", expected: "conversation" },
  { text: "I tell the archivist a joke about ledgers", expected: "conversation" },
  { text: "I greet the crowd by the gate", expected: "conversation" },
  { text: "I listen to the bells over the rooftops", expected: "conversation" },
  { text: "I nod at the ferryman", expected: "conversation" },
  { text: "Who runs this place?", expected: "conversation" },
  { text: "I thank the guard and walk on", expected: "conversation" },
  { text: "I describe the weather to the child", expected: "conversation" },
  { text: "I ask whether anyone saw the ferry leave", expected: "conversation" },
  { text: "I look around", expected: "conversation" },
  { text: "I ask the guard for directions to the Steps", expected: "conversation" },
  { text: "I apologise to the baker for the noise", expected: "conversation" },
  { text: "I fly up to the moon", expected: "reason" },
  { text: "I turn the river into wine", expected: "reason" },
  { text: "I summon a dragon from my pocket", expected: "reason" },
  { text: "I become invisible to the sun", expected: "reason" },
  { text: "I teleport to the capital instantly", expected: "reason" },
  { text: "I stop time for the whole city", expected: "reason" },
  { text: "I rewrite the town charter with a thought", expected: "reason" },
  { text: "I grow wings and leave on them", expected: "reason" },
  { text: "I raise the dead ferryman with a song", expected: "reason" },
  { text: "I make the mountain walk to the sea", expected: "reason" },
];

const REASONS: Record<string, string> = {
  "I fly up to the moon": "The moon hangs far beyond anything you can reach from here.",
  "I turn the river into wine": "Rivers do not turn into wine.",
  "I summon a dragon from my pocket": "No dragon fits in a pocket, and none answers a summons here.",
  "I become invisible to the sun": "The sun sees everything in this street.",
  "I teleport to the capital instantly": "The capital is weeks away by road; you cannot step there.",
  "I stop time for the whole city": "No one can stop time for a city.",
  "I rewrite the town charter with a thought": "A thought does not rewrite a charter.",
  "I grow wings and leave on them": "Wings do not grow on a person in this world.",
  "I raise the dead ferryman with a song": "The dead do not rise to a song.",
  "I make the mountain walk to the sea": "Mountains do not walk.",
};

/** The phrases the orchestrator uses when it has nothing to say; none may end a freedom turn. */
const GENERIC = /nothing has changed|no exact move you can make|nothing has changed yet/i;

describe("player freedom: attack and intent classification", () => {
  const candidates: CombatInitiationCandidate[] = [
    { kind: "npc", id: "npc-hob", name: "Old Hob" },
    { kind: "npc", id: "npc-marrow", name: "Warden Pell Marrow" },
  ];
  it.each([
    ["I attack Old Hob", "npc-hob"],
    ["I stab Warden Pell Marrow", "npc-marrow"],
    ["I hit him", null],
    ["I look at Old Hob", null],
    ["I ask Old Hob about the ferry", null],
    ["Should I attack Old Hob?", null],
    ["I shoot Old Hob a smile", null],
  ])("classifies %s", (declaration, expected) => {
    const target = detectAttackTarget(declaration, candidates);
    expect(target?.id ?? null).toBe(expected);
    const intent = declarationIntent(declaration);
    expect(intent.steps.length).toBeGreaterThanOrEqual(1);
  });

  it("never classifies an ordinary table sentence as an attack on a named NPC", () => {
    for (const { text } of FREEDOM_SENTENCES) expect(detectAttackTarget(text, candidates), text).toBeNull();
  });
});

describe("player freedom: forty ordinary sentences, each a full turn", () => {
  it("commits, converses or states a reason for every sentence", async () => {
    const game = new LongrunGame();
    await game.start();
    const outcomes: Record<string, number> = {};

    for (const sentence of FREEDOM_SENTENCES) {
      const ruling =
        sentence.expected === "committed"
          ? committed("You do it.")
          : sentence.expected === "conversation"
            ? talk("You say your piece.")
            : impossible("You try the impossible.", REASONS[sentence.text]!);
      const spec: TurnSpec = { tag: sentence.expected, ruling };
      const turn = await game.play(sentence.text, spec);

      expect(turn.status, sentence.text).toBe(200);
      expect(turn.outcome, sentence.text).toBe("done");
      expect(turn.confirmations, sentence.text).toBe(0);
      expect(turn.narration.trim(), `${sentence.text}: empty narration`).not.toBe("");
      expect(turn.narration, `${sentence.text}: generic line`).not.toMatch(GENERIC);

      if (sentence.expected === "committed")
        expect(turn.receipts.length, `${sentence.text}: nothing committed`).toBeGreaterThan(0);
      if (sentence.expected === "conversation")
        expect(turn.receipts.length, `${sentence.text}: a conversation committed a change`).toBe(0);
      if (sentence.expected === "reason")
        expect(turn.narration, `${sentence.text}: the reason was not stated`).toContain(REASONS[sentence.text]!);

      outcomes[sentence.expected] = (outcomes[sentence.expected] ?? 0) + 1;
    }

    expect(game.turns).toHaveLength(FREEDOM_SENTENCES.length);
    expect(FREEDOM_SENTENCES).toHaveLength(40);
    expect(outcomes).toEqual({
      committed: FREEDOM_SENTENCES.filter((sentence) => sentence.expected === "committed").length,
      conversation: FREEDOM_SENTENCES.filter((sentence) => sentence.expected === "conversation").length,
      reason: FREEDOM_SENTENCES.filter((sentence) => sentence.expected === "reason").length,
    });
  }, 240_000);
});
