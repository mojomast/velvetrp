import { skillReference, type PlaySheet, type SheetReference, type TableView } from "@velvet/contracts";
import { YARD } from "./intentFixtureData";

/** Heroes to try the character sheet with, for its tests, its development page and its pictures. */
const pick = (section: SheetReference["section"], key: string, label: string, value = "known") => ({
  reference: { section, key },
  label,
  value,
});
const ABILITIES = ["Strength", "Dexterity", "Constitution", "Intelligence", "Wisdom", "Charisma"];
const abilities = (modifiers: readonly number[], hampered: readonly string[] = []): PlaySheet["abilities"] =>
  ABILITIES.map((name, index) => ({
    pick: pick("attributes", name.toLowerCase(), name),
    can: ["use", "mention"],
    id: name.toLowerCase(),
    name,
    short: name.slice(0, 3),
    score: 10 + modifiers[index]! * 2,
    modifier: modifiers[index]!,
    hampered: hampered.includes(name.toLowerCase()),
  }));
const SKILLS: readonly [string, number][] = [
  ["Athletics", 0],
  ["Acrobatics", 1],
  ["Sleight of Hand", 1],
  ["Stealth", 1],
  ["Arcana", 3],
  ["History", 3],
  ["Investigation", 3],
  ["Nature", 3],
  ["Religion", 3],
  ["Animal Handling", 4],
  ["Insight", 4],
  ["Medicine", 4],
  ["Perception", 4],
  ["Survival", 4],
  ["Deception", 5],
  ["Intimidation", 5],
  ["Performance", 5],
  ["Persuasion", 5],
];
const skills = (modifiers: readonly number[], trained: readonly string[], hampered = false): PlaySheet["skills"] =>
  SKILLS.map(([name, ability]) => {
    const id = name.toLowerCase().replaceAll(" ", "-");
    return {
      pick: { reference: skillReference(id), label: name, value: "known" },
      can: ["use", "mention"],
      id,
      name,
      ability: ABILITIES[ability]!.toLowerCase(),
      bonus: modifiers[ability]! + (trained.includes(name) ? 2 : 0),
      trained: trained.includes(name),
      hampered,
    };
  });
const weapon = (
  name: string,
  attackBonus: number,
  dice: string,
  bonus: number,
  type: string,
  more: Partial<PlaySheet["weapons"][number]> = {},
): PlaySheet["weapons"][number] => ({
  pick: pick("inventory", `item:${name}`, name),
  can: more.notNow
    ? ["give", "drop", "ask-about", "mention"]
    : more.inHand
      ? ["attack", "trick", "threaten", "stow", "show", "ask-about", "mention"]
      : ["attack", "trick", "threaten", "wield", "give", "drop", "mention"],
  name,
  quantity: 1,
  worth: 10,
  important: false,
  from: null,
  inHand: false,
  notNow: null,
  attackBonus,
  damage: { dice, bonus, type },
  reachFeet: 5,
  range: null,
  twoHanded: false,
  ammunition: null,
  ...more,
});
const thing = (
  name: string,
  kind: PlaySheet["things"][number]["kind"],
  more: Partial<PlaySheet["things"][number]> = {},
): PlaySheet["things"][number] => ({
  pick: pick("inventory", `item:${name}`, name),
  can: more.state === "worn" ? ["show", "mention"] : ["use", "give", "drop", "show", "ask-about", "mention"],
  name,
  quantity: 1,
  worth: null,
  important: false,
  from: null,
  state: "carried",
  kind,
  ...more,
});
const feature = (
  name: string,
  about: string,
  more: Partial<PlaySheet["features"][number]> = {},
): PlaySheet["features"][number] => ({
  pick: pick("powers", JSON.stringify(["feature", "p", "1", name]), name),
  can: more.passive || more.ready === false ? ["ask-about", "mention"] : ["use", "ask-about", "mention"],
  name,
  about,
  uses: null,
  passive: false,
  ready: true,
  notNow: null,
  ...more,
});
const spell = (
  name: string,
  level: number,
  rangeFeet: number,
  about: string,
  more: Partial<NonNullable<PlaySheet["magic"]>["spells"][number]> = {},
): NonNullable<PlaySheet["magic"]>["spells"][number] => ({
  pick: pick("powers", JSON.stringify(["spell", "p", "1", name]), name),
  can: more.ready === false ? ["ask-about", "mention"] : ["cast", "ask-about", "mention"],
  name,
  level,
  about,
  castingTime: "action",
  rangeFeet,
  concentration: false,
  ready: true,
  notNow: null,
  ...more,
});
const money = (amount: number): PlaySheet["money"] => ({
  pick: pick("resources", "money", "Money"),
  can: ["give", "show", "mention"],
  amount,
  currency: "gp",
});
const tie = (kind: PlaySheet["ties"][number]["kind"], text: string): PlaySheet["ties"][number] => ({
  pick: pick("story", `tie:${kind}`, kind),
  can: ["mention"],
  kind,
  text,
});
const aim = (id: string, title: string, steps: [string, boolean][] = []): PlaySheet["aims"][number] => ({
  pick: pick("story", `aim:${id}`, title),
  can: ["ask-about", "mention"],
  title,
  steps: steps.map(([text, done]) => ({ text, done })),
});
const AT = "2026-10-01T10:00:00.000Z";
const FURNACE = aim("furnace", "Put the Rolling Furnace in the crews' hands", [
  ["Win the carriers of the Slake", true],
  ["Break the Wardens' posted numbers", false],
]);

const THIEF = [-1, 4, 1, 1, 1, 3] as const;
export const THIEF_SHEET: PlaySheet = {
  who: {
    actorId: "wren",
    name: "Wren Tallow",
    ancestry: "Halfling",
    background: "Urchin",
    level: 2,
    classes: [{ name: "Rogue", level: 2 }],
    progress: { from: 300, now: 640, next: 900 },
  },
  health: { current: 17, max: 19 },
  armour: 15,
  initiative: 4,
  speed: 25,
  abilities: abilities(THIEF),
  skills: skills(THIEF, ["Sleight of Hand", "Stealth", "Acrobatics", "Deception", "Investigation"]),
  weapons: [
    weapon("Shortsword", 6, "1d6", 4, "piercing", { inHand: true }),
    weapon("Dagger", 6, "1d4", 4, "piercing", {
      from: "Taken from Rennick Voss",
      range: { normalFeet: 20, longFeet: 60 },
      worth: 2,
    }),
    weapon("Shortbow", 6, "1d6", 4, "piercing", {
      notNow: "You have nothing left to shoot with it.",
      reachFeet: null,
      range: { normalFeet: 80, longFeet: 320 },
      twoHanded: true,
      ammunition: { left: 0 },
    }),
  ],
  magic: null,
  features: [
    feature("Cunning Action", "You think and move fast: in a fight you can run, slip away or hide besides striking."),
    feature(
      "Sneak Attack",
      "You know where to strike a foe who does not see it coming. Once in a turn you deal an extra 1d6 of damage when you have the better of them, or when a friend stands beside them and keeps them busy.",
      { passive: true },
    ),
    feature("Thieves' Cant", "Signs and turns of speech that only those of your trade understand.", { passive: true }),
  ],
  resources: [{ pick: pick("resources", "hit-dice", "Hit Dice"), can: ["mention"], name: "Hit Dice", left: 1, max: 2 }],
  things: [
    thing("Leather Armor", "armour", { state: "worn", worth: 10 }),
    thing("Potion of Healing", "consumable", { worth: 50 }),
    thing("Thieves' Tools", "tool", { important: true, worth: 25 }),
    thing("Damper log", "keepsake", { from: "Taken from Rennick Voss" }),
    thing("Rope, Hempen (50 feet)", "gear", { worth: 1 }),
    thing("Torch", "gear", { quantity: 4 }),
  ],
  conditions: [],
  money: money(42),
  aims: [FURNACE, aim("debt", "Pay back what Mother Slake is owed")],
  ties: [
    tie("goal", "See the crews paid what the Register took from them."),
    tie("bond", "Brannoch hid me from the bell-wardens when I was nine."),
    tie("flaw", "I cannot leave a lock alone."),
  ],
  known: ["She climbed the bell-post in full daylight to read the Wardens' numbers."],
  at: AT,
};

const WIZARD = [-1, 2, 1, 4, 1, 0] as const;
export const WIZARD_SHEET: PlaySheet = {
  ...THIEF_SHEET,
  who: {
    actorId: "wren",
    name: "Tessel Venn",
    ancestry: "High Elf",
    background: "Sage",
    level: 3,
    classes: [{ name: "Wizard", level: 3 }],
  },
  health: { current: 15, max: 15 },
  armour: 12,
  initiative: 2,
  speed: 30,
  abilities: abilities(WIZARD),
  skills: skills(WIZARD, ["Arcana", "History", "Investigation", "Insight"]),
  weapons: [weapon("Quarterstaff", 1, "1d6", -1, "bludgeoning", { inHand: true, important: true })],
  magic: {
    attackBonus: 6,
    saveDc: 14,
    slots: [
      { level: 1, left: 3, max: 4 },
      { level: 2, left: 0, max: 2 },
    ],
    spells: [
      spell("Fire Bolt", 0, 120, "A mote of fire flies at one creature or thing and burns it for 1d10."),
      spell("Mage Hand", 0, 30, "A ghostly hand opens doors, carries small things and pulls levers for you."),
      spell("Magic Missile", 1, 120, "Three darts of light that never miss. Each does 1d4 + 1."),
      spell("Shield", 1, 0, "An unseen wall stops the blow that was about to land.", {
        castingTime: "reaction",
        ready: false,
        notNow: "it only answers what somebody else does",
      }),
      spell("Web", 2, 60, "Thick, sticky webs fill a space of 20 feet and hold fast whoever is in it.", {
        concentration: true,
        ready: false,
        notNow: "no spell slot left; a rest brings them back",
      }),
    ],
  },
  features: [
    feature("Arcane Recovery", "Once a day, a short rest gives you back a little of your magic.", {
      uses: { left: 1, max: 1 },
    }),
    feature("Darkvision", "You see in the dark as others do at dusk.", { passive: true }),
  ],
  resources: [
    { pick: pick("resources", "slot-1", "Slot 1"), can: ["mention"], name: "Slot 1", left: 3, max: 4 },
    { pick: pick("resources", "spell-1", "Spell Slot 1"), can: ["mention"], name: "Spell Slot 1", left: 3, max: 4 },
  ],
  things: [
    thing("Spellbook", "gear", { important: true, worth: 50 }),
    thing("Component Pouch", "gear", { important: true, worth: 25 }),
    thing("Potion of Healing", "consumable", { quantity: 2, worth: 50 }),
    thing("Cartographer's Tools", "tool"),
    ...["Vent log", "Brass gauge", "Survey of the Slake", "Red thread"].map((name) => thing(name, "keepsake")),
    ...["Lantern, Hooded", "Oil (flask)", "Chalk", "Rations (1 day)", "Blanket"].map((name) => thing(name, "gear")),
  ],
};

const FIGHTER = [4, 1, 3, 0, 1, -1] as const;
/** Hurt, poisoned, with a bad leg and a little borrowed health. */
export const FIGHTER_SHEET: PlaySheet = {
  ...THIEF_SHEET,
  who: {
    actorId: "wren",
    name: "Brannoch Oake",
    ancestry: "Human",
    background: "Soldier",
    level: 3,
    classes: [{ name: "Fighter", level: 3 }],
  },
  health: { current: 6, max: 28, temporary: 5 },
  armour: 18,
  initiative: 1,
  speed: 15,
  abilities: abilities(FIGHTER, ["strength", "dexterity"]),
  skills: skills(FIGHTER, ["Athletics", "Intimidation", "Perception"], true),
  weapons: [
    weapon("Longsword", 6, "1d8", 4, "slashing", { inHand: true, important: true }),
    weapon("Handaxe", 6, "1d6", 4, "slashing", { quantity: 2, range: { normalFeet: 20, longFeet: 60 } }),
  ],
  features: [
    feature("Second Wind", "Take a breath in the middle of a fight and win back 1d10 + 3 health.", {
      uses: { left: 1, max: 1 },
    }),
    feature("Action Surge", "Do one thing more in this turn.", {
      uses: { left: 0, max: 1 },
      ready: false,
      notNow: "used up; a rest brings it back",
    }),
  ],
  resources: [],
  things: [
    thing("Chain Mail", "armour", { state: "worn" }),
    thing("Shield", "armour", { state: "held" }),
    thing("Potion of Healing", "consumable"),
  ],
  conditions: [
    {
      pick: pick("effects", "condition:poisoned", "Poisoned"),
      can: ["ask-about", "mention"],
      name: "poisoned",
      harder: "Every roll, and every blow you strike",
    },
    {
      pick: pick("effects", "condition:injured-leg", "Injured leg"),
      can: ["ask-about", "mention"],
      name: "injured leg",
      harder: "Strength and Dexterity rolls; you move at half speed in a fight",
    },
  ],
  money: money(3),
};

/** Somebody whose rules have no numbers for abilities, skills and weapons. */
export const PLAIN_SHEET: PlaySheet = {
  ...THIEF_SHEET,
  who: {
    actorId: "wren",
    name: "Orra Staple",
    ancestry: "Human",
    background: "Carter",
    level: 1,
    classes: [{ name: "Wayfarer", level: 1 }],
  },
  health: { current: 12, max: 12 },
  armour: null,
  initiative: 0,
  speed: 30,
  abilities: [],
  skills: [],
  weapons: [],
  features: [],
  resources: [],
  things: [thing("Carter's coat", "gear", { state: "worn" }), thing("Bell token", "keepsake")],
  money: null,
};

export const SHEETS: Record<string, PlaySheet> = {
  thief: THIEF_SHEET,
  wizard: WIZARD_SHEET,
  fighter: FIGHTER_SHEET,
  plain: PLAIN_SHEET,
};
export const SHEET_VIEW: TableView = {
  ...YARD,
  followers: [
    {
      name: "Nessa Pell",
      feeling: "devoted",
      principles: ["Will not have anyone left behind"],
    },
  ],
  wanted: [{ around: "Slake-Head", fine: 25, crimes: "violence", currency: "gp" }],
};
