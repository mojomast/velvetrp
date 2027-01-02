import type { TableView } from "@velvet/contracts";

export type FirstMove = TableView["ideas"][number];

/** How to play, in three lines. The welcome and the player's guide both say it this way. */
export const HOW_TO_PLAY: readonly string[] = [
  "Say what your hero does, in your own words.",
  "Press a name, item or skill to add it.",
  "The story answers, and rolls happen for you.",
];

/** Moves that fit every beginning. */
export const FIRST_MOVES: readonly FirstMove[] = [
  { label: "Look around", text: "I take a moment to look around. What stands out?" },
  { label: "Introduce myself", text: "I introduce myself to the people here and ask what is happening." },
  { label: "Find a lead", text: "I look for a clue about where to go next." },
];

/**
 * Three moves for this moment: the table's own first, then the ones that fit every beginning, made to name who is
 * here and where when the table says so. Never more than three, and never one label twice.
 */
export function firstMovesFor(view: TableView | null | undefined): FirstMove[] {
  const person = view?.here.find((entry) => !entry.state.some((state) => /asleep|out cold|captive/u.test(state)));
  const place = view?.scene?.place;
  const fallback: FirstMove[] = [
    {
      label: "Look around",
      text: place
        ? `I take a moment to look around ${place}. What stands out?`
        : "I take a moment to look around. What stands out?",
    },
    person
      ? { label: "Introduce myself", text: `I introduce myself to ${person.name} and ask what is happening.` }
      : FIRST_MOVES[1]!,
    FIRST_MOVES[2]!,
  ];
  // In a fight the table's moves are the only ones that fit.
  const all = view?.fight ? [...view.ideas] : [...(view?.ideas ?? []), ...fallback];
  return all.filter((move, at) => all.findIndex((other) => other.label === move.label) === at).slice(0, 3);
}
