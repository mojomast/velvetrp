import type { TableView } from "@velvet/contracts";
import { expect, it } from "vitest";
import { FIRST_MOVES, firstMovesFor } from "./firstMoves";

const view = (over: Partial<TableView> = {}): TableView => ({
  scene: null,
  time: null,
  here: [],
  followers: [],
  party: [],
  aims: [],
  clocks: [],
  wanted: [],
  fight: null,
  ideas: [],
  at: "2030-01-01T00:00:00.000Z",
  ...over,
});
const person = (name: string, state: string[] = []) => ({
  name,
  about: null,
  attitude: "neutral" as const,
  afraid: false,
  state,
});

it("falls back to moves that fit every beginning", () => {
  expect(firstMovesFor(null)).toEqual(FIRST_MOVES);
  expect(firstMovesFor(view())).toEqual(FIRST_MOVES);
});

it("names the place and somebody awake who is here", () => {
  const moves = firstMovesFor(
    view({
      scene: { place: "Slake-Head", description: null, look: "town" },
      here: [person("Old Moll", ["asleep"]), person("Jory Rill")],
    }),
  );
  expect(moves.map(({ text }) => text)).toEqual([
    "I take a moment to look around Slake-Head. What stands out?",
    "I introduce myself to Jory Rill and ask what is happening.",
    FIRST_MOVES[2]!.text,
  ]);
});

it("puts the table's own moves first and keeps to three, one of each", () => {
  const ideas = [
    { label: "Talk to Jory", text: "I ask Jory Rill what happened here." },
    { label: "Look around", text: "I take a careful look around." },
  ];
  expect(firstMovesFor(view({ ideas }))).toEqual([...ideas, FIRST_MOVES[1]]);
});

it("offers only the table's moves in a fight", () => {
  const ideas = [{ label: "Strike Voss", text: "I strike at Rennick Voss." }];
  const fight = { round: 1, turnOf: null, yourTurn: true, goal: null };
  expect(firstMovesFor(view({ ideas, fight }))).toEqual(ideas);
});
