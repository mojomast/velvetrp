import assert from "node:assert/strict";
import test from "node:test";
import {
  FIRST_LINE,
  INTEREST_QUESTIONS,
  combinePasses,
  fleissKappa,
  judgeInterest,
  measureInterest,
  nextStoryLine,
  readPass,
  renderInterest,
  slotsFor,
  type InterestTurn,
} from "../playtest-interest.js";

const turn = (index: number, overrides: Partial<InterestTurn> = {}): InterestTurn => ({
  index,
  declaration: `I act ${index}`,
  narration: `Reply number ${index} has its own words about harbour ${index}.`,
  ...overrides,
});
const game = (count: number) => Array.from({ length: count }, (_, at) => turn(at + 1));
type Request = Parameters<Parameters<typeof judgeInterest>[1]>[0];
const answer = (marks: Record<string, unknown>) => ({
  message: {
    role: "assistant" as const,
    content: null,
    toolCalls: [{ id: "1", name: "submit_interest_marks", arguments: JSON.stringify(marks) }],
  },
});
const logOf = (input: Request) => String(input.messages[1]!.content);
/** What an awake judge says about the planted payoff. */
const payoff = (input: Request) => {
  const turn = Number(/TURN (\d+)\nPLAYER: I walk on\n/.exec(logOf(input))![1]);
  return { turn, from: 1, quote: "with a red glove in his fist" };
};
/** The number a real turn has in this pass's log, where decoys shift the count. */
const numberOf = (input: Request, index: number) =>
  Number(new RegExp(`TURN (\\d+)\\nPLAYER: I act ${index}\\n`).exec(logOf(input))![1]);

test("counts lasting changes, notes, rolls and places from the records", () => {
  const measured = measureInterest([
    turn(1, { committed: ["After: Docks; health 5/5", "Ruling: check (failure)", "Changed: time.advance: 5 minutes"] }),
    turn(2, { committed: ["After: Docks; health 5/5", "Ruling: automatic", "Changed: fact.set: A note"] }),
    turn(3, {
      committed: [
        "After: Docks; health 5/5",
        "Ruling: check (partial)",
        "Changed: fact.set: x",
        "Changed: money.pay: y",
      ],
    }),
    turn(4, { committed: ["After: Hill; health 5/5"], receipts: ["receipt"] }),
  ]);
  assert.equal(measured.lastingShare, 0.75, "a fight or an ordinary action has no ruling but still counts");
  assert.equal(measured.noteOnlyShare, 0.25);
  assert.equal(measured.changeKinds, 2);
  assert.deepEqual(measured.rolls, { success: 0, partial: 1, failure: 1 });
  assert.equal(measured.places, 2);
  assert.deepEqual(measured.longestStay, { place: "Docks", turns: 3 });
  assert.equal(measureInterest([]).lastingShare, 0);
});

test("finds repeated phrases and stock endings, and none in fresh prose", () => {
  const stale = measureInterest(
    [1, 2, 3, 4].map((index) =>
      turn(index, { narration: `Item ${index}. The clerk with the patched coat shrugs again. What do you do?` }),
    ),
  );
  assert.ok(stale.repeatedPhrases > 0.5);
  assert.deepEqual(stale.commonEnding, { text: "what do you do", share: 1 });
  assert.equal(stale.worstPhrases[0]!.turns, 4);
  const fresh = measureInterest([
    turn(1, { narration: "Rain drums on the tarred roof while gulls argue." }),
    turn(2, { narration: "Somebody has nailed the chapel door shut from inside." }),
  ]);
  assert.equal(fresh.repeatedPhrases, 0);
  assert.equal(fresh.commonEnding, null);
});

test("keeps only marks whose quote and earlier turn hold up", () => {
  const turns = game(4);
  const slots = turns.map(({ index, declaration, narration }) => ({ turn: index, declaration, narration }));
  const read = readPass(
    {
      hook: [
        { turn: 1, quote: "Reply number 1 has its own" },
        { turn: 2, quote: "words that were never written" },
        { turn: 9, quote: "Reply number 9 has" },
        { turn: 1, quote: "Reply number 1 has its own" },
      ],
      consequence: [
        { turn: 3, from: 1, quote: "“Reply number 3 has…”" },
        { turn: 2, from: 2, quote: "Reply number 2 has" },
      ],
      surprise: "nonsense",
    },
    slots,
  )!;
  assert.deepEqual([...read.marks.hook.keys()], [1]);
  assert.deepEqual([...read.marks.consequence.keys()], [3]);
  assert.equal(read.rejected, 4);
  assert.equal(readPass(null, slots), null);
  assert.equal(readPass({ other: [] }, slots), null);
});

test("decoys move between passes, never come first and leave the game's order alone", () => {
  const turns = game(12);
  const passes = [0, 1, 2].map((pass) => slotsFor(turns, pass));
  for (const slots of passes) {
    assert.equal(slots.length, 16);
    const text = slots.map((slot) => slot.declaration);
    assert.ok(text.indexOf("I walk on") > text.findIndex((line) => line.includes("red glove")));
    assert.notEqual(slots[0]!.turn, null);
    assert.deepEqual(
      slots.flatMap((slot) => (slot.turn === null ? [] : [slot.turn])),
      turns.map((entry) => entry.index),
    );
  }
  const spots = passes.map((slots) => slots.flatMap((slot, at) => (slot.turn === null ? [at] : [])).join());
  assert.equal(new Set(spots).size, 3);
  assert.equal(slotsFor(game(1), 0).length, 5);
});

test("agreement is measured against chance", () => {
  assert.equal(fleissKappa([3, 3, 0, 0], 3), 1);
  assert.ok(fleissKappa([1, 2, 1, 2], 3)! < 0);
  assert.equal(fleissKappa([0, 0], 3), null);
  assert.equal(fleissKappa([1, 0], 1), null);
});

test("takes the majority of three passes, in a new question order each time", async () => {
  const turns = game(9);
  const orders: string[] = [];
  let pass = 0;
  const judged = await judgeInterest(turns, async (input) => {
    pass += 1;
    orders.push(Object.keys((input.tools![0]!.parameters as { properties: object }).properties).join());
    const mark = (index: number) => ({ turn: numberOf(input, index), quote: `Reply number ${index} has its own` });
    return answer({ hook: [mark(5), payoff(input), ...(pass === 1 ? [mark(7)] : [])], consequence: [payoff(input)] });
  });
  assert.equal(new Set(orders).size, 3);
  assert.equal(judged!.passes, 3);
  assert.deepEqual(judged!.questions.hook.turns, [5]);
  assert.deepEqual(judged!.questions.hook.range, [0.1111, 0.2222]);
  assert.equal(judged!.questions.hook.example!.turn, 5);
  assert.equal(judged!.trusted, true);
  const report = renderInterest(measureInterest(turns), judged).join("\n");
  assert.ok(report.includes(INTEREST_QUESTIONS.hook.label));
  assert.ok(!report.includes("DO NOT RELY"));
});

test("a judge who finds interest in empty turns is not trusted", async () => {
  const judged = await judgeInterest(game(9), async (input) => {
    const numbers = [...logOf(input).matchAll(/TURN (\d+)/g)].map((match) => Number(match[1]));
    return answer({ hook: numbers.map((number) => ({ turn: number, quote: "What do you do" })) });
  });
  assert.equal(judged!.trusted, false);
  assert.ok(judged!.decoyMarks > 0);
  assert.match(renderInterest(measureInterest(game(9)), judged).join("\n"), /DO NOT RELY/);
});

test("a judge who misses the planted payoff is not trusted either", async () => {
  const judged = await judgeInterest(game(9), async () => answer({ hook: [] }));
  assert.equal(judged!.decoyMarks, 0);
  assert.deepEqual([judged!.payoffMarks, judged!.payoffChances, judged!.trusted], [0, 6, false]);
});

test("one failed pass is made up for", async () => {
  let calls = 0;
  const judged = await judgeInterest(game(9), async () => {
    calls += 1;
    if (calls === 1) throw new Error("busy");
    return answer({ hook: [] });
  });
  assert.deepEqual([calls, judged!.passes, judged!.failures], [4, 3, ["Error"]]);
});

test("a failing judge costs passes, never the report", async () => {
  let calls = 0;
  const once = await judgeInterest(game(3), async () => {
    calls += 1;
    if (calls < 4) throw new Error("busy");
    return answer({ hook: [] });
  });
  assert.equal(once!.passes, 1);
  assert.equal(once!.trusted, false, "one pass cannot be checked against another");
  assert.equal(await judgeInterest(game(3), async () => Promise.reject(new Error("down"))), null);
  assert.equal(combinePasses([], game(3)), null);
  assert.match(renderInterest(measureInterest(game(3)), null).join("\n"), /No model judged/);
});

test("the story player reads the game and answers with one clean line", async () => {
  assert.equal(await nextStoryLine([], async () => Promise.reject(new Error("not called"))), FIRST_LINE);
  let seen = "";
  const line = await nextStoryLine(game(10), async (input) => {
    seen = logOf(input);
    return { message: { role: "assistant", content: 'YOU: "I follow the clerk\n  to the mill."' } };
  });
  assert.equal(line, "I follow the clerk to the mill.");
  assert.ok(seen.includes("Reply number 10") && !seen.includes("Reply number 1 has"));
  assert.ok(seen.includes("- I act 1"));
  assert.equal(await nextStoryLine(game(1), async () => ({ message: { role: "assistant", content: " " } })), null);
});
