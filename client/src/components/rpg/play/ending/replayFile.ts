import type { StoryReplay, StoryReplayTurn } from "@velvet/contracts";
import { heroNumber, heroHues } from "../heroColors";
import { callName } from "../playWords";
import { readDetails } from "../scene/words";
import type { PageStory } from "./page/data";
import { gistOf, highlights } from "./storyDigest";

/** What the player leaves out. */
export interface LeftOut {
  /** Positions in `story.turns`. */
  turns: ReadonlySet<number>;
  /** Positions in `story.heroes`: their names become "a hero". */
  names: ReadonlySet<number>;
}
export const NOTHING_LEFT_OUT: LeftOut = { turns: new Set(), names: new Set() };

const MOST_CHAPTERS = 9;
const MOST_MOMENTS = 14;
const quoted = (words: string) => words.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** Replaces the names of the chosen heroes, long and short, wherever they stand. */
function nameless(heroes: readonly { name: string }[], names: ReadonlySet<number>): (text: string) => string {
  const words = [...names]
    .flatMap((index) => {
      const name = heroes[index]?.name.trim();
      if (!name) return [];
      const last = name.split(/\s+/u).at(-1)!;
      return [name, callName(name), ...(last.length > 2 ? [last] : [])];
    })
    .sort((a, b) => b.length - a.length);
  if (!words.length) return (text) => text;
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.map(quoted).join("|")})(?![\\p{L}\\p{N}])`, "gu");
  return (text) =>
    text.replace(pattern, (_, at: number) =>
      at === 0 || /[.!?:]["”]?\s+$|["“\n]\s*$/u.test(text.slice(0, at)) ? "A hero" : "a hero",
    );
}

/** Parts of the story, by where it takes place and on which day. */
function chaptersOf(story: StoryReplay, turns: readonly StoryReplayTurn[]): PageStory["chapters"] {
  const found: { title: string; turn: number; length: number }[] = [];
  const been = new Set<string>();
  let [place, day, dark]: [string | null, number, boolean] = [null, 0, false];
  for (const [index, turn] of turns.entries()) {
    const at = turn.heroes[turn.hero]?.place ?? null;
    const name: string | null = at === null ? place : story.places[at]!.name;
    const now = turn.time?.day ?? day;
    const night = turn.time?.phase === "night";
    if (name !== null && (name !== place || now !== day || (night && !dark))) {
      const again = been.has(name) && name !== place;
      const title = night && !dark ? `${name} by night` : again ? `Back at ${name}` : name;
      found.push({ title: now !== day && day > 0 && !night ? `Day ${now}, ${name}` : title, turn: index, length: 0 });
      been.add(name);
    }
    if (found.length) found.at(-1)!.length += 1;
    [place, day, dark] = [name, now, night];
  }
  // A long story has its shortest stops told along with what came before them.
  while (found.length > MOST_CHAPTERS) {
    const shortest = found.slice(1).reduce((least, one) => (one.length < least.length ? one : least));
    found[found.indexOf(shortest) - 1]!.length += shortest.length;
    found.splice(found.indexOf(shortest), 1);
  }
  if (found.length) found[0]!.turn = 0;
  return found.map(({ title, turn }) => ({ title, turn }));
}

/** The story as the file holds it: no ids, no accounts, no dates of the real world, and without what was left out. */
export function pageStory(story: StoryReplay, leftOut: LeftOut = NOTHING_LEFT_OUT): PageStory {
  const clean = nameless(story.heroes, leftOut.names);
  const hues = heroHues(story.heroes.map((hero) => hero.actorId));
  const turns = story.turns
    .filter((_, index) => !leftOut.turns.has(index))
    .map((turn): StoryReplayTurn => ({
      ...turn,
      say: clean(turn.say),
      told: clean(turn.told),
      changes: turn.changes.map((change) => ({ ...change, text: clean(change.text) })),
      fight: turn.fight && {
        ...turn.fight,
        units: turn.fight.units.map((unit) => ({
          ...unit,
          name: unit.hero !== null && leftOut.names.has(unit.hero) ? "A hero" : unit.name,
        })),
      },
    }));
  // Only places that the remaining turns lead through.
  const used = [...new Set(turns.flatMap((turn) => turn.heroes.flatMap(({ place }) => place ?? [])))].sort(
    (a, b) => a - b,
  );
  const fights = new Set(turns.flatMap((turn) => turn.fight?.id ?? []));
  return {
    title: clean(story.title),
    heroes: story.heroes.map(({ actorId, name }, index) => {
      const shown = leftOut.names.has(index) ? "A hero" : name;
      return { name: shown, letter: [...callName(shown)][0]?.toUpperCase() ?? "", color: heroNumber(hues, actorId) };
    }),
    places: used.map((index) => {
      const { name, look, description } = story.places[index]!;
      return { name: clean(name), look, details: readDetails(name, description ?? undefined) };
    }),
    maps: story.maps.filter((map) => fights.has(map.fight)),
    turns: turns.map(({ hero, say, told, roll, changes, time, heroes, fight }) => ({
      hero,
      say,
      told,
      roll,
      changes: changes.map(({ text }) => text),
      time,
      heroes: heroes.map(({ place, health }) => [
        place === null ? null : used.indexOf(place),
        health?.current ?? null,
        health?.max ?? null,
      ]),
      fight,
    })),
    chapters: chaptersOf(story, turns).map(({ title, turn }) => ({ title: clean(title), turn })),
    moments: highlights(turns, MOST_MOMENTS).map((turn) => ({ turn, title: gistOf(turns[turn]!, turns[turn - 1]) })),
    cut: story.cut,
  };
}

/** What makes the page work: built from page/page.ts and put into every file, so that it needs nothing else. */
export interface PageParts {
  script: string;
  style: string;
}

const inElement = (text: string) =>
  text.replace(/[<>&"]/gu, (sign) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[sign]!);

/** One page that opens from disk. Its own rules forbid it to ask any other address for anything. */
export function replayHtml(story: PageStory, { script, style }: PageParts): string {
  // JSON in a script element ends only at "</script": without "<" there is none.
  const data = JSON.stringify(story).replace(/</gu, "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<link rel="icon" href="data:,">
<title>${inElement(story.title)}</title>
<style>${style}</style>
</head>
<body>
<noscript>This replay needs a browser with JavaScript turned on.</noscript>
<script type="application/json" id="story">${data}</script>
<script>${script.replace(/<(?=\/script|!--)/giu, "\\x3c")}</script>
</body>
</html>
`;
}

/** "The Sintermark: Fire" becomes "the-sintermark-fire-replay.html". */
export const replayFileName = (title: string): string =>
  `${
    title
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, "-")
      .slice(0, 60)
      .replace(/^-+|-+$/gu, "") || "story"
  }-replay.html`;

/** Puts the finished file together. The parts are large and come only now. */
export async function buildReplay(story: StoryReplay, leftOut: LeftOut): Promise<{ name: string; file: Blob }> {
  const { script, style } = await import("virtual:replay-page");
  const page = pageStory(story, leftOut);
  return {
    name: replayFileName(page.title),
    file: new Blob([replayHtml(page, { script, style })], { type: "text/html" }),
  };
}
