import { createContext, useContext, type CSSProperties } from "react";
import { hueColor, speakerHue } from "./ConversationText";

/** Closer than this, two heroes at the same table look the same. */
const APART = 60;
const distance = (a: number, b: number) => Math.min((a - b + 360) % 360, (b - a + 360) % 360);

/**
 * One hue for each hero. Everybody keeps the hue their identity gives them, as in the other views, except where two at
 * this table would look alike: then the later one moves on to the next free place. The order they are given in does
 * not matter, so every part of the screen, and every visit, comes to the same answer for the same party.
 */
export function heroHues(actorIds: Iterable<string>): ReadonlyMap<string, number> {
  const hues = new Map<string, number>();
  const ids = [...new Set(actorIds)].sort();
  const apart = Math.min(APART, Math.floor(360 / (ids.length + 1)));
  for (const id of ids) {
    let hue = speakerHue(id);
    for (let step = 0; step < 360 && [...hues.values()].some((taken) => distance(taken, hue) < apart); step += 1)
      hue = (hue + 1) % 360;
    hues.set(id, hue);
  }
  return hues;
}

export const HeroHuesContext = createContext<ReadonlyMap<string, number>>(new Map());

/** Sets `--hero`, the hero's colour for words and lines, in the light and the dark theme. */
export function useHeroStyle(identity: string): CSSProperties {
  const hue = useContext(HeroHuesContext).get(identity) ?? speakerHue(identity);
  return { "--hero": `light-dark(${hueColor(hue, true)}, ${hueColor(hue)})` } as CSSProperties;
}
