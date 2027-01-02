import type { PlaceLook, TurnRoll, WorldTime } from "@velvet/contracts";
import type { Details } from "../../scene/words";

/** Everything the saved page knows. It is written into the file as it stands, so nothing private may be added. */
export interface PageStory {
  title: string;
  heroes: { name: string; letter: string; color: number }[];
  places: { name: string; look: PlaceLook; details: Details }[];
  maps: { fight: number; rows: string[] }[];
  turns: PageTurn[];
  chapters: { title: string; turn: number }[];
  /** Turns that mattered, with what they came to. */
  moments: { turn: number; title: string }[];
  /** The beginning was too long ago to be in here. */
  cut: boolean;
}
export interface PageTurn {
  hero: number;
  say: string;
  told: string;
  roll: TurnRoll | null;
  changes: string[];
  time: WorldTime | null;
  /** Place, health and most health of each hero. */
  heroes: [place: number | null, health: number | null, most: number | null][];
  fight: {
    id: number;
    round: number;
    over: boolean;
    units: {
      name: string;
      hero: number | null;
      foe: boolean;
      state: string;
      out: boolean;
      at: [number, number] | null;
    }[];
  } | null;
}
