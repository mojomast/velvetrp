import { createContext, useContext, type CSSProperties } from "react";
import { speakerHue } from "./ConversationText";

/**
 * The hue of --hero-1 to --hero-8 in tokens.css. The first five lie far apart, so that a party of five or fewer never
 * has two colours that could be taken for each other; the last three stand between them.
 */
const HERO_HUES = [20, 193, 262, 98, 338, 50, 221, 165] as const;
const FAR_APART = 5;

/**
 * One hue for each hero. Everybody starts from the place their identity gives them; where that is taken at this table,
 * the later one moves on to the next free place. The order they are given in does not matter, so every part of the
 * screen, and every visit, comes to the same answer for the same party.
 */
export function heroHues(actorIds: Iterable<string>): ReadonlyMap<string, number> {
  const hues = new Map<string, number>();
  for (const [index, id] of [...new Set(actorIds)].sort().entries()) {
    let place = speakerHue(id) % FAR_APART;
    if (index >= FAR_APART) place = index % HERO_HUES.length;
    else while ([...hues.values()].includes(HERO_HUES[place]!)) place = (place + 1) % FAR_APART;
    hues.set(id, HERO_HUES[place]!);
  }
  return hues;
}

export const HeroHuesContext = createContext<ReadonlyMap<string, number>>(new Map());

/** Which of --hero-1 to --hero-8 is this hero's. */
export function heroNumber(hues: ReadonlyMap<string, number>, identity: string): number {
  const hue = hues.get(identity);
  const place = HERO_HUES.findIndex((known) => known === hue);
  return (place < 0 ? speakerHue(identity) % HERO_HUES.length : place) + 1;
}

/** Which of the eight colours belongs to somebody at this table, as a value for `--hero`. */
export function heroColor(hues: ReadonlyMap<string, number>, identity: string): string {
  return `var(--hero-${heroNumber(hues, identity)})`;
}

/** Sets `--hero`, the hero's colour for words and lines, in every theme. */
export function useHeroStyle(identity: string): CSSProperties {
  return { "--hero": heroColor(useContext(HeroHuesContext), identity) } as CSSProperties;
}
