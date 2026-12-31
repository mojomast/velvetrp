import { fireEvent } from "@testing-library/react";
import type { ReactNode } from "react";
import type { PlaySheet, TableView } from "@velvet/contracts";
import { IntentProvider } from "./IntentProvider";
import { useSentenceBuilder, type SentenceBuilder } from "./useSentenceBuilder";

/** For tests: a play screen's worth of sentence around whatever is tested. */
export function IntentHarness({
  sheet = null,
  view = null,
  ready = true,
  actorId = "wren",
  onBuilder,
  children,
}: {
  sheet?: PlaySheet | null;
  view?: TableView | null;
  ready?: boolean;
  actorId?: string;
  onBuilder?: (builder: SentenceBuilder) => void;
  children: ReactNode;
}) {
  const builder = useSentenceBuilder({ campaignId: "c", sessionId: "s", actorId, sheet, view });
  onBuilder?.(builder);
  return (
    <IntentProvider builder={builder} ready={ready} hues={new Map()}>
      {children}
    </IntentProvider>
  );
}

/** Writes over everything in the input, as the browser would. */
export function writeWords(input: HTMLElement, words: string): void {
  input.focus();
  input.textContent = words;
  const range = document.createRange();
  range.selectNodeContents(input);
  range.collapse(false);
  document.getSelection()?.removeAllRanges();
  document.getSelection()?.addRange(range);
  fireEvent.input(input, { inputType: "insertText" });
}

const entry = (section: PlaySheet["skills"][number]["pick"]["reference"]["section"], key: string, label: string) => ({
  reference: { section, key },
  label,
  value: "known",
});

/** Wren: a shortsword in hand, a bow without arrows, one spell that is ready and one that is not, a potion. */
export const WREN: PlaySheet = {
  who: {
    actorId: "wren",
    name: "Wren Tallow",
    ancestry: "Halfling",
    background: "Urchin",
    level: 3,
    classes: [{ name: "Rogue", level: 3 }],
  },
  health: { current: 17, max: 19 },
  armour: 15,
  initiative: 4,
  speed: 25,
  abilities: [],
  skills: [
    {
      pick: entry("proficiencies", '["skill","acrobatics"]', "Acrobatics"),
      can: ["use", "trick", "mention"],
      id: "acrobatics",
      name: "Acrobatics",
      ability: "dexterity",
      bonus: 6,
      trained: true,
      hampered: false,
    },
  ],
  weapons: [
    {
      pick: entry("inventory", "item:sword", "Shortsword"),
      can: ["attack", "trick", "threaten", "show", "ask-about", "mention"],
      name: "Shortsword",
      quantity: 1,
      worth: 10,
      important: false,
      from: null,
      inHand: true,
      notNow: null,
      attackBonus: 6,
      damage: { dice: "1d6", bonus: 4, type: "piercing" },
      reachFeet: 5,
      range: null,
      twoHanded: false,
      ammunition: null,
    },
    {
      pick: entry("inventory", "item:bow", "Shortbow"),
      can: ["give", "drop", "mention"],
      name: "Shortbow",
      quantity: 1,
      worth: 25,
      important: false,
      from: null,
      inHand: false,
      notNow: "You have nothing left to shoot with it.",
      attackBonus: 6,
      damage: { dice: "1d6", bonus: 4, type: "piercing" },
      reachFeet: null,
      range: { normalFeet: 80, longFeet: 320 },
      twoHanded: true,
      ammunition: { left: 0 },
    },
  ],
  magic: {
    attackBonus: 5,
    saveDc: 13,
    slots: [{ level: 1, left: 1, max: 2 }],
    spells: [
      {
        pick: entry("powers", '["spell","p","1","frost"]', "Ray of Frost"),
        can: ["cast", "ask-about", "mention"],
        name: "Ray of Frost",
        level: 0,
        about: "A cold beam.",
        castingTime: "action",
        rangeFeet: 60,
        concentration: false,
        ready: true,
        notNow: null,
      },
      {
        pick: entry("powers", '["spell","p","1","shield"]', "Shield"),
        can: ["cast", "mention"],
        name: "Shield",
        level: 1,
        about: "A barrier.",
        castingTime: "reaction",
        rangeFeet: 0,
        concentration: false,
        ready: true,
        notNow: null,
      },
      {
        pick: entry("powers", '["spell","p","1","sleep"]', "Sleep"),
        can: ["ask-about", "mention"],
        name: "Sleep",
        level: 1,
        about: "They sleep.",
        castingTime: "action",
        rangeFeet: 90,
        concentration: false,
        ready: false,
        notNow: "no spell slot left; a rest brings them back",
      },
    ],
  },
  features: [],
  resources: [],
  things: [
    {
      pick: entry("inventory", "item:potion", "Healing potion"),
      can: ["use", "give", "drop", "show", "ask-about", "mention"],
      name: "Healing potion",
      quantity: 1,
      worth: 50,
      important: false,
      from: null,
      state: "carried",
      kind: "consumable",
    },
  ],
  conditions: [],
  money: null,
  aims: [],
  ties: [],
  known: [],
  at: "2026-10-01T10:00:00.000Z",
};

const member = (actorId: string, name: string, you = false): TableView["party"][number] => ({
  actorId,
  name,
  you,
  playedBy: null,
  place: "Rolling Furnace",
  health: { current: 10, max: 12 },
  conditions: [],
  acting: false,
  companion: null,
});
export const YARD: TableView = {
  scene: { place: "Rolling Furnace", description: null, look: "works" },
  time: null,
  here: [
    { name: "Carters at the rope", about: null, attitude: "neutral", afraid: false, state: [] },
    { name: "Rennick Voss", about: null, attitude: "hostile", afraid: false, state: ["on the ground"] },
  ],
  followers: [],
  party: [member("wren", "Wren Tallow", true), member("orra", "Orra Staple")],
  aims: [],
  clocks: [],
  wanted: [],
  fight: null,
  ideas: [],
  at: "2026-10-01T10:00:00.000Z",
};
export const YARD_FIGHT: TableView = {
  ...YARD,
  fight: { round: 2, turnOf: "Wren Tallow", yourTurn: true, goal: null },
};
