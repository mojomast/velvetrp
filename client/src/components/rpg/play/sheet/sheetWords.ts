import type { PlaySheet } from "@velvet/contracts";
import { spokenName } from "../intent/pickables";
import { sentence } from "../panelWords";

/** What the sheet says, kept apart from how it looks. */
type Weapon = PlaySheet["weapons"][number];
type Thing = PlaySheet["things"][number];
type Spell = NonNullable<PlaySheet["magic"]>["spells"][number];
type Feature = PlaySheet["features"][number];

const MINUS = "\u2212";
export const signed = (value: number): string => (value < 0 ? `${MINUS}${-value}` : `+${value}`);
export const stop = (text: string): string => (/[.!?]$/u.test(text.trim()) ? text.trim() : `${text.trim()}.`);
const joined = (...parts: (string | false | null | undefined)[]): string => parts.filter(Boolean).join(", ");
/** Whole sentences, one after the other; what is empty is left out. */
const sentences = (...parts: (string | false | null | undefined)[]): string =>
  parts.flatMap((part) => (part ? [stop(sentence(part))] : [])).join(" ");
const feet = (value: number) => `${value} feet`;

const COINS: Record<string, string> = { pp: "platinum", gp: "gold", ep: "electrum", sp: "silver", cp: "copper" };
export const coinWords = (currency: string): string => COINS[currency.toLowerCase()] ?? currency;

/** "Halfling rogue, level 3"; somebody of two callings has "Halfling rogue 2, wizard 1". */
export function whoLine({ ancestry, classes, level }: PlaySheet["who"]): string {
  const [first] = classes;
  if (classes.length > 1)
    return sentence(`${ancestry} ${classes.map((entry) => `${entry.name.toLowerCase()} ${entry.level}`).join(", ")}`);
  return `${sentence([ancestry, first?.name].filter(Boolean).join(" ").toLowerCase())}, level ${level}`;
}

export const ABILITY_USES: Record<string, string> = {
  strength: "Lift, break, climb and hit hard.",
  dexterity: "Move fast, keep your balance, aim well.",
  constitution: "Endure pain, poison, cold and long marches.",
  intelligence: "Remember, reason and work things out.",
  wisdom: "Notice things and read people.",
  charisma: "Charm, lead, lie and frighten.",
};
export const SKILL_USES: Record<string, string> = {
  athletics: "Climb, jump, swim, wrestle",
  acrobatics: "Tumble, balance, slip free",
  "sleight-of-hand": "Pick pockets, palm things",
  stealth: "Hide and move unheard",
  arcana: "Know spells and magic signs",
  history: "Know old wars, houses and ruins",
  investigation: "Search closely, find clues",
  nature: "Know plants, beasts and weather",
  religion: "Know gods, rites and orders",
  "animal-handling": "Calm and guide animals",
  insight: "Tell what somebody really means",
  medicine: "Treat wounds, name an illness",
  perception: "See, hear and smell what is there",
  survival: "Track, forage, find the way",
  deception: "Lie with a straight face",
  intimidation: "Frighten people into it",
  performance: "Sing, act, hold a crowd",
  persuasion: "Win people over fairly",
};

/** What somebody who has never played wants to know about the four numbers. */
export function vitalWords(sheet: PlaySheet): Record<"health" | "armour" | "initiative" | "speed", string> {
  const { health, armour, initiative, speed } = sheet;
  return {
    health: !health
      ? ""
      : health.current === 0
        ? "You are down and cannot act. Somebody has to help you."
        : `${health.temporary ? `The extra ${health.temporary} is lost first and is gone after the fight. ` : ""}At 0 you go down. Rest and healing bring it back.`,
    armour:
      armour === null
        ? "What you wear cannot be read just now."
        : `How hard you are to hit: whoever attacks you has to reach ${armour}.`,
    initiative: `When a fight begins, ${signed(initiative)} goes on the die that decides who acts first.`,
    speed: `You can walk ${feet(speed)} in one turn of a fight.`,
  };
}

const TIMES = (quantity: number) => quantity > 1 && `${quantity} of them`;
const worth = (value: number | null, coin: string) => value !== null && value > 0 && `Worth ${value} ${coin}`;
const KEPT = "It matters to you: you are asked before it is dropped";

/** Dice first, as they are thrown: "1d6 + 4". */
export function damageWords({ damage: { dice, bonus } }: Weapon): string {
  return bonus ? `${dice} ${bonus < 0 ? MINUS : "+"} ${Math.abs(bonus)}` : dice;
}
export const weaponLine = (weapon: Weapon): string =>
  sentence(weapon.notNow ?? (joined(weapon.inHand ? "in hand" : weapon.from, TIMES(weapon.quantity)) || "carried"));
export function weaponDetails(weapon: Weapon, coin: string): string {
  const { range, reachFeet, ammunition, attackBonus } = weapon;
  const reach =
    reachFeet === null
      ? range && `shoots ${feet(range.normalFeet)} well, ${range.longFeet} at most`
      : `reaches ${feet(reachFeet)}${range ? `, or throw it up to ${feet(range.longFeet)}` : ""}`;
  return sentences(
    `${signed(attackBonus)} on the die to hit, then ${damageWords(weapon)} ${weapon.damage.type}`,
    reach,
    weapon.twoHanded && "needs both hands",
    ammunition?.left != null && ammunition.left > 0 && `${ammunition.left} shots left`,
    worth(weapon.worth, coin),
    weapon.important && KEPT,
  );
}

const STATES: Record<Thing["state"], string | null> = { worn: "worn", held: "in hand", carried: null };
export const thingLine = (thing: Thing): string =>
  sentence(joined(STATES[thing.state], TIMES(thing.quantity), thing.from) || "carried");
export const thingDetails = (thing: Thing, coin: string): string =>
  sentences(
    worth(thing.worth, coin) && `${worth(thing.worth, coin)}${thing.quantity > 1 ? " each" : ""}`,
    thing.important && KEPT,
  );

/** The catalogue opens with what everybody can see: "A first-level Wizard spell that grants…" */
export const plainSpell = (about: string): string =>
  sentence(
    about.replace(/^An? [\w-]+ (?:\w+ )?(?:reaction )?spell(?: that|\.)\s*/iu, "").replace(/\bthe caster\b/gu, "you"),
  );
const spellReach = ({ rangeFeet }: Spell) =>
  rangeFeet === 0 ? "on yourself" : rangeFeet <= 5 ? "within reach" : feet(rangeFeet);
export const spellLine = (spell: Spell): string =>
  spell.notNow
    ? sentence(spell.notNow)
    : [sentence(spellReach(spell)), plainSpell(spell.about)].filter(Boolean).join(". ");
const aOr = (words: string) => (/^\d/u.test(words) ? words : `${/^[aeiou]/iu.test(words) ? "an" : "a"} ${words}`);
export const spellDetails = (spell: Spell): string =>
  sentences(
    `takes ${aOr(spell.castingTime)}`,
    spell.rangeFeet > 5 ? `reaches ${feet(spell.rangeFeet)}` : `works ${spellReach(spell)}`,
    spell.concentration && "lasts while you keep your mind on it",
  );

export const featureLine = ({ passive, notNow, uses, about }: Feature): string =>
  sentence(
    notNow ?? (passive ? about || "always at work" : uses ? `${uses.left} of ${uses.max} left` : about || "ready"),
  );

/** Spell slots stand with the magic, under whatever name a hero keeps them. */
export const countedThings = (sheet: PlaySheet): PlaySheet["resources"] =>
  sheet.resources.filter(
    ({ name }) =>
      !/\bslots?\b/iu.test(name) && !sheet.features.some((feature) => feature.uses && feature.name === name),
  );

export const nameOf = ({ name }: { name: string }): string => spokenName(name);

/** The blow a hero would strike comes first, unless their magic hits better than anything they hold. */
export const magicFirst = (sheet: PlaySheet): boolean =>
  Boolean(sheet.magic?.spells.some(({ ready }) => ready)) &&
  sheet.magic!.attackBonus > Math.max(-99, ...sheet.weapons.filter((one) => !one.notNow).map((one) => one.attackBonus));

const TO_HAND: Record<Thing["kind"], number> = { consumable: 0, keepsake: 1, tool: 2, gear: 3, armour: 9 };
export const thingsToHand = (sheet: PlaySheet): Thing[] =>
  sheet.things
    .filter(({ kind, state }) => kind !== "armour" && state !== "worn")
    .sort((one, other) => TO_HAND[one.kind] - TO_HAND[other.kind]);

/** The trained ones first, then by how well they do it. */
export const skillsInOrder = (sheet: PlaySheet): PlaySheet["skills"] =>
  [...sheet.skills].sort((one, other) => Number(other.trained) - Number(one.trained) || other.bonus - one.bonus);

export const TIE_WORDS: Record<PlaySheet["ties"][number]["kind"], string> = {
  goal: "What you want",
  ideal: "What you believe in",
  bond: "Who or what you hold dear",
  flaw: "Your weak spot",
};
