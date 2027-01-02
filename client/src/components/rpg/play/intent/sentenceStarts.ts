import type { PlayIntent } from "@velvet/contracts";
import {
  joinSentences,
  pieceSentence,
  WANTS,
  type FilledPiece,
  type PieceKind,
  type Sentence,
  type Want,
} from "./sentence";

/** What can be done with something that is pressed: the acts the play sheet lists, and those that people and places add. */
export type IntentId = PlayIntent | "talk" | "help" | "follow" | "go" | "search";
/** The row under the input. */
export const ROW_ACTS = ["attack", "trick", "magic", "use", "talk", "sneak", "search", "help"] as const;
export type RowAct = (typeof ROW_ACTS)[number];

/**
 * Beginnings in the hero's words, all in this one file. {it} is what was pressed, {foe}, {thing} and so on are what
 * the player still has to say, and | is where the caret goes when nothing is open. They take turns, so that two blows
 * in a row do not read the same. The verbs are those the server knows an act by, so take care when changing one.
 */
type Starts = readonly [string, ...string[]];
const ATTACK_WITH: Starts = [
  "I attack {foe} with my {it}",
  "I swing my {it} at {foe}",
  "I strike {foe} with my {it}",
  "I charge {foe} with my {it}",
];
const SHOOT_WITH: Starts = ["I shoot {foe} with my {it}", "I attack {foe} with my {it}", "I shoot my {it} at {foe}"];

const THING: Partial<Record<IntentId, Starts>> = {
  trick: ["I use my {it} to {trick} {foe}", "I bring up my {it} to {trick} {foe}"],
  threaten: [
    "I threaten {foe} with my {it}",
    "I level my {it} at {foe} as a warning",
    "I point my {it} at {foe} and tell them to back away",
  ],
  give: ["I give my {it} to {person}", "I hand over my {it} to {person}", "I give {person} my {it}"],
  drop: ["I drop my {it}", "I put down my {it}"],
  wield: ["I draw my {it}", "I ready my {it}", "I take out my {it}"],
  stow: ["I put away my {it}", "I stow my {it}"],
  use: ["I use my {it}|", "I take out my {it} and use it|"],
  show: ["I show my {it} to {person}", "I hold out my {it} so that {person} can see it"],
  "ask-about": ["I ask {person} about my {it}", "I ask {person} what they know about my {it}"],
};
const PERSON: Partial<Record<IntentId, Starts>> = {
  talk: ['I say to {it}: "|"', 'I turn to {it}: "|"', 'I tell {it}: "|"'],
  attack: ["I attack {it} with my {weapon}", "I swing my {weapon} at {it}", "I strike {it} with my {weapon}"],
  trick: ["I try to {trick} {it}", "I move in to {trick} {it}"],
  threaten: ["I threaten {it}: |", "I step up close to {it} and warn them: |"],
  help: ["I help {it} |", "I go to {it} and help |"],
  give: ["I give my {thing} to {it}", "I hand over my {thing} to {it}"],
  "ask-about": ["I ask {person} about {it}", "I ask {person} what they know about {it}"],
  follow: ["I follow {it}|", "I keep close behind {it}|"],
};
const PLACE: Partial<Record<IntentId, Starts>> = {
  go: ["I go to {it}|", "I make my way to {it}|", "I head for {it}|"],
  search: ["I search {it} for |", "I look around {it} for |"],
  "ask-about": ["I ask {person} about {it}", "I ask {person} what they know about {it}"],
};
const HOW: Partial<Record<IntentId, Starts>> = {
  use: ["With {it}, I |", "I use {it} to |"],
  trick: ["With {it}, I {trick} {foe}", "I use {it} to {trick} {foe}"],
  threaten: ["With {it}, I threaten {foe}: |"],
};
const OTHERS: Partial<Record<PieceKind, Partial<Record<IntentId, Starts>>>> = {
  magic: { "ask-about": ["I ask {person} about {it}"] },
  feature: { use: ["I use {it}|", "I call on {it}|"], "ask-about": ["I ask {person} about {it}"] },
  trouble: { "ask-about": ["I tell {person} about my trouble: {it}", "I ask {person} for help with this: {it}"] },
  money: {
    give: ["I give {person} some of my {it}", "I hand over some of my {it} to {person}"],
    show: ["I show {person} my {it}"],
  },
  aim: { "ask-about": ["I ask {person} about this: {it}", "I want to know more from {person} about this: {it}"] },
};
/** A spell that reaches somebody is aimed; one that does not is simply cast. */
const CAST_AT: Starts = ["I cast {it} at {person}", "I speak the words and cast {it} at {person}"];
const CAST: Starts = ["I cast {it}|", "I speak the words and cast {it}|"];

const ROW: Record<RowAct, Starts> = {
  attack: ["I attack {foe} with my {weapon}", "I swing my {weapon} at {foe}", "I strike {foe} with my {weapon}"],
  trick: ["I try to {trick} {foe}", "I move in to {trick} {foe}"],
  magic: ["I cast {magic} at {person}"],
  use: ["I use my {thing}", "I take out my {thing} and use it"],
  talk: ['I say to {person}: "|"', 'I turn to {person}: "|"', 'I tell {person}: "|"'],
  sneak: ["I sneak |", "I keep low and move quietly |", "I stay in the shadows and slip |"],
  search: ["I search |", "I look closely at |", "I take my time and search |"],
  help: ["I help {friend} |", "I go to {friend} and help |"],
};
/** With nothing to hold, or nobody to aim at, the act is still a sentence. */
const ATTACK_BARE: Starts = ["I attack {foe}", "I throw a punch at {foe}"];
const CAST_BARE: Starts = ["I cast {magic}"];

const turns = new Map<Starts, number>();
/** Everybody's first sentence should not be the same one, so each list begins somewhere else. */
function nextOf(starts: Starts): string {
  const turn = turns.get(starts) ?? Math.floor(Math.random() * starts.length);
  turns.set(starts, turn + 1);
  return starts[turn % starts.length]!;
}

export interface Start {
  sentence: Sentence;
  /** Where to go on writing when nothing is open. */
  caret: number;
}
/** Fills in what is known; what is not stays open. */
export function renderStart(template: string, known: Partial<Record<Want | "it", FilledPiece>>): Start {
  const parts: (Sentence | string)[] = [];
  let caret: number | null = null;
  let length = 0;
  for (const part of template.split(/(\{[a-z]+\}|\|)/u)) {
    if (part === "|") {
      caret = length;
      continue;
    }
    const name = /^\{([a-z]+)\}$/u.exec(part)?.[1];
    if (!name) {
      parts.push(part);
      length += part.length;
      continue;
    }
    const piece = known[name as Want | "it"];
    parts.push(pieceSentence(piece ?? { kind: "open", want: WANTS.find((want) => want === name) ?? "any" }));
    length += 1;
  }
  return { sentence: joinSentences(...parts), caret: caret ?? length };
}

export interface StartFacts {
  /** For a weapon that only shoots, and a spell that reaches others. */
  shoots?: boolean;
  aimed?: boolean;
  known?: Partial<Record<Want, FilledPiece>>;
  /** Whether the hero has any weapon at all. */
  armed?: boolean;
  /** Whether there is anybody to do it to. */
  company?: boolean;
}

/** Null for "mention", which puts in the piece and nothing else. */
export function startFor(piece: FilledPiece, intent: IntentId, facts: StartFacts = {}): Start | null {
  const { shoots = false, aimed = false, armed = true, known = {} } = facts;
  const starts: Starts | undefined =
    piece.kind === "weapon" && intent === "attack"
      ? shoots
        ? SHOOT_WITH
        : ATTACK_WITH
      : piece.kind === "magic" && intent === "cast"
        ? aimed
          ? CAST_AT
          : CAST
        : piece.kind === "person"
          ? intent === "attack" && !armed
            ? ["I attack {it}|"]
            : PERSON[intent]
          : piece.kind === "place"
            ? PLACE[intent]
            : piece.kind === "skill" || piece.kind === "ability"
              ? HOW[intent]
              : (OTHERS[piece.kind]?.[intent] ?? THING[intent]);
  return starts ? renderStart(nextOf(starts), { ...known, it: piece }) : null;
}

export function startForRow(act: RowAct, { known = {}, armed = true, company = true }: StartFacts = {}): Start {
  const starts = act === "attack" && !armed ? ATTACK_BARE : act === "magic" && !company ? CAST_BARE : ROW[act];
  return renderStart(nextOf(starts), known);
}

/** Every beginning there is, for the tests. */
export const ALL_STARTS: readonly string[] = [
  ATTACK_WITH,
  SHOOT_WITH,
  CAST_AT,
  CAST,
  ATTACK_BARE,
  CAST_BARE,
  ...[THING, PERSON, PLACE, HOW, ...Object.values(OTHERS), ROW].flatMap((group) => Object.values(group) as Starts[]),
].flat();
