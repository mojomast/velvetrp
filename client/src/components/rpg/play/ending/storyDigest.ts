import type { StoryReplay, StoryReplayTurn } from "@velvet/contracts";
import { listed } from "../playWords";

/** A longer break than this ends a sitting. */
const BREAK_MS = 4 * 60 * 60 * 1000;

/** The turns since the players last sat down together. */
export function lastSitting(turns: readonly StoryReplayTurn[]): StoryReplayTurn[] {
  let from = turns.length - 1;
  while (from > 0 && Date.parse(turns[from]!.at) - Date.parse(turns[from - 1]!.at) < BREAK_MS) from -= 1;
  return turns.slice(Math.max(0, from));
}

const foesOf = (turn: StoryReplayTurn): string =>
  listed([...new Set(turn.fight!.units.filter((unit) => unit.foe).map((unit) => unit.name))].slice(0, 3)) || "somebody";
const startsFight = (turn: StoryReplayTurn, before?: StoryReplayTurn) =>
  turn.fight !== null && before?.fight?.id !== turn.fight.id;
const endsFight = (turn: StoryReplayTurn, before?: StoryReplayTurn) =>
  Boolean(turn.fight?.over) && !(before?.fight?.id === turn.fight!.id && before.fight.over);

/** The best single line for what a turn came to, in words the players were already told. */
export function gistOf(turn: StoryReplayTurn, before?: StoryReplayTurn): string {
  if (endsFight(turn, before)) return `The fight with ${foesOf(turn)} is over.`;
  if (startsFight(turn, before)) return `A fight with ${foesOf(turn)} begins.`;
  const change = (["clue", "aim", "companion", "world", "person", "law", "item", "place", "wound", "money"] as const)
    .map((kind) => turn.changes.find((line) => line.kind === kind))
    .find(Boolean);
  const words = (change?.text ?? /^[^.!?]*[.!?]?["”]?/u.exec(turn.say)![0])
    .replace(/^Clue found: /u, "")
    .replace(/\. Steps: .*$/su, "")
    .trim();
  const short = words.length > 170 ? `${words.slice(0, 168).replace(/\s+\S*$/u, "")}…` : words;
  return /[.!?…"”]$/u.test(short) ? short : `${short}.`;
}

/** How much a turn mattered, judged from what it changed and never from its words. */
export function weightOf(turn: StoryReplayTurn, before?: StoryReplayTurn): number {
  const kinds = new Set(turn.changes.map((line) => line.kind));
  const low = turn.heroes[turn.hero]?.health;
  return (
    (turn.major ? 3 : 0) +
    (endsFight(turn, before) ? 4 : startsFight(turn, before) ? 3 : 0) +
    (kinds.has("aim") ? 3 : 0) +
    (kinds.has("companion") ? 2 : 0) +
    (kinds.has("law") ? 2 : 0) +
    (["person", "clue", "item"] as const).filter((kind) => kinds.has(kind)).length +
    (low && kinds.has("wound") && low.current * 4 <= low.max ? 2 : 0)
  );
}

/** Positions of the turns that mattered most, in the order they happened; of equals, how it came out goes first. */
export function highlights(turns: readonly StoryReplayTurn[], most: number, least = 3): number[] {
  return turns
    .map((turn, index) => ({ index, weight: weightOf(turn, turns[index - 1]) }))
    .filter(({ weight }) => weight >= least)
    .sort((a, b) => b.weight - a.weight || b.index - a.index)
    .slice(0, most)
    .map(({ index }) => index)
    .sort((a, b) => a - b);
}

/** Something a hero said that is long enough to mean something and short enough to remember. */
export function bestLine(turns: readonly StoryReplayTurn[]): { hero: number; words: string } | null {
  let best: { hero: number; words: string } | null = null;
  for (const turn of turns)
    for (const [, plain, curly] of turn.say.matchAll(/"([^"\n]+)"|“([^”\n]+)”/gu)) {
      const words = (plain ?? curly ?? "").trim();
      if (words.length >= 12 && words.length <= 160 && words.length > (best?.words.length ?? 0))
        best = { hero: turn.hero, words };
    }
  return best;
}

export interface Digest {
  /** False when the last sitting is some time ago. */
  today: boolean;
  turns: number;
  lines: string[];
  people: string[];
  won: number;
  lost: number;
  open: StoryReplay["aims"];
  best: { hero: string; words: string } | null;
}

/** One sitting on a page: nothing here is written for the occasion, all of it was recorded while playing. */
export function digestOf(story: StoryReplay, now = Date.now()): Digest {
  const turns = lastSitting(story.turns);
  const before = story.turns[story.turns.length - turns.length - 1];
  const all = before ? [before, ...turns] : turns;
  const shift = before ? 1 : 0;
  const ended = new Set(turns.flatMap((turn) => (turn.fight?.over ? turn.fight.id : [])));
  const lines = highlights(all, all.length, 2)
    .filter((index) => {
      const { fight } = all[index]!;
      // Of a fight that is over, how it began need not be told.
      return index >= shift && !(fight && !fight.over && ended.has(fight.id));
    })
    .map((index) => ({ index, weight: weightOf(all[index]!, all[index - 1]) }))
    .sort((a, b) => b.weight - a.weight || b.index - a.index)
    .slice(0, 6)
    .sort((a, b) => a.index - b.index)
    .map(({ index }) => gistOf(all[index]!, all[index - 1]));
  const rolls = turns.flatMap((turn) => turn.roll ?? []);
  const best = bestLine(turns);
  return {
    today: turns.length > 0 && now - Date.parse(turns.at(-1)!.at) < 12 * 60 * 60 * 1000,
    turns: turns.length,
    lines: [...new Set(lines.length ? lines : turns.slice(-3).map((turn) => gistOf(turn)))],
    // A name begins with a capital; "a carter" was nobody in particular.
    people: [...new Set(turns.flatMap((turn) => turn.people))].filter((name) => /^\p{Lu}/u.test(name)).slice(0, 12),
    won: rolls.filter((roll) => roll.outcome !== "failure").length,
    lost: rolls.filter((roll) => roll.outcome === "failure").length,
    open: story.aims.filter((aim) => aim.open.length > 0),
    best: best && { hero: story.heroes[best.hero]?.name ?? "", words: best.words },
  };
}
