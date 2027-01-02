import { ABILITY_USES, signed } from "../../play/sheet/sheetWords";
import type { StudioPreviewEntry, StudioStepId } from "./studioTypes";

/**
 * Everything the character studio says, kept apart from how it looks. Words only: every number shown beside them comes
 * from the game's own preview of the draft, never from here.
 */
export interface OptionWords {
  /** One plain sentence about the option. */
  line: string;
  /** What kind of player enjoys it, after "Good if you like". */
  goodIf: string;
  /** A part of it this game cannot choose yet. */
  later?: string;
}

/** Ancestries, callings and pasts of the SRD starter book and Velvet's own, by definition id. */
export const OPTION_WORDS: Readonly<Record<string, OptionWords>> = {
  "srd-5.1:race:human": {
    line: "Ordinary people with a little talent for everything.",
    goodIf: "a hero who can turn a hand to anything",
  },
  "srd-5.1:race:dwarf": {
    line: "Short, stubborn folk of stone halls who shrug off hardship.",
    goodIf: "a tough hero who keeps standing",
  },
  "srd-5.1:race:hill-dwarf": {
    line: "Dwarves of the hills, hardy and unusually wise.",
    goodIf: "a steady healer or a hero who is hard to knock down",
  },
  "srd-5.1:race:elf": {
    line: "Graceful, long-lived people with sharp eyes and quick feet.",
    goodIf: "moving lightly and spotting what others miss",
  },
  "srd-5.1:race:high-elf": {
    line: "Elves raised among old magic and long study.",
    goodIf: "a clever hero with a touch of magic",
    later: "You'll choose its extra spell and language with your GM later.",
  },
  "srd-5.1:race:halfling": {
    line: "Small, cheerful folk who are braver and luckier than they look.",
    goodIf: "a nimble hero with luck on their side",
  },
  "srd-5.1:race:lightfoot-halfling": {
    line: "Halflings who slip through crowds and make friends fast.",
    goodIf: "sneaking, charm and staying out of sight",
  },
  "srd-5.1:race:dragonborn": {
    line: "Proud people with dragon blood who can breathe out a blast.",
    goodIf: "a bold hero who stands out in a crowd",
  },
  "srd-5.1:race:gnome": {
    line: "Small, curious tinkerers with a lively, inventive mind.",
    goodIf: "puzzles, gadgets and clever answers",
  },
  "srd-5.1:race:rock-gnome": {
    line: "Gnomes who love to build small clockwork toys and devices.",
    goodIf: "tinkering and knowing how things work",
  },
  "srd-5.1:race:half-orc": {
    line: "Strong and fierce, with the will to get back up when hurt.",
    goodIf: "hitting hard and refusing to fall",
  },
  "srd-5.1:race:half-elf": {
    line: "At home in two worlds, charming and adaptable.",
    goodIf: "talking your way through and fitting in anywhere",
    later: "You'll choose its two extra skills and gifts with your GM later.",
  },
  "srd-5.1:race:tiefling": {
    line: "People with a fiendish bloodline, quick-witted and hard to burn.",
    goodIf: "a striking outsider with a dark gift",
  },
  "srd-5.1:class:barbarian": {
    line: "A fierce warrior who fights with raw fury.",
    goodIf: "charging in and taking the hits",
  },
  "srd-5.1:class:bard": {
    line: "A performer whose music and words work real magic.",
    goodIf: "talking, helping friends and a bit of everything",
  },
  "srd-5.1:class:cleric": {
    line: "A servant of a god who heals friends and wards off harm.",
    goodIf: "keeping the group alive and standing firm",
  },
  "srd-5.1:class:druid": {
    line: "A keeper of the wild who draws power from nature.",
    goodIf: "animals, plants and the outdoors",
  },
  "srd-5.1:class:fighter": {
    line: "A trained warrior, skilled with every weapon and armour.",
    goodIf: "a simple, reliable hero in a fight",
  },
  "srd-5.1:class:monk": {
    line: "A disciplined fighter who strikes fast with bare hands.",
    goodIf: "speed, agility and unarmed fighting",
  },
  "srd-5.1:class:paladin": {
    line: "A holy knight bound by an oath to protect and punish.",
    goodIf: "standing up for others with sword and faith",
  },
  "srd-5.1:class:ranger": {
    line: "A hunter and tracker at home far from any road.",
    goodIf: "bows, tracking and exploring the wild",
  },
  "srd-5.1:class:rogue": {
    line: "A sneaky expert who strikes where it hurts most.",
    goodIf: "stealth, locks, traps and clever tricks",
  },
  "srd-5.1:class:sorcerer": {
    line: "A spellcaster born with magic in their blood.",
    goodIf: "raw magic that comes from within",
  },
  "srd-5.1:class:warlock": {
    line: "A spellcaster who made a pact with a mysterious power.",
    goodIf: "dark bargains and a secret to keep",
  },
  "srd-5.1:class:wizard": {
    line: "A scholar who learned magic from books and long study.",
    goodIf: "knowing things and solving problems with spells",
  },
  "srd-5.1:background:acolyte": {
    line: "You grew up serving in a temple and know its rites and people.",
    goodIf: "faith, learning and friends in holy places",
  },
  "velvet:mechanics:race:emberkin": {
    line: "Patient travellers who feel the weather change before anyone else.",
    goodIf: "a calm hero who notices small things",
  },
  "velvet:mechanics:class:lantern-warden": {
    line: "A steady protector who turns light into shelter.",
    goodIf: "guarding friends and acting at the right moment",
  },
  "velvet:mechanics:background:bridge-keeper": {
    line: "You looked after a crossing and guided travellers through hard country.",
    goodIf: "helping people and knowing the way",
  },
};

/** The spells a hero starts with, in a few words each. */
export const SPELL_LINES: Readonly<Record<string, string>> = {
  "srd-5.1:spell:bless": "Helps up to three friends hit and hold firm.",
  "srd-5.1:spell:cure-wounds": "A touch that heals a friend.",
  "srd-5.1:spell:healing-word": "A quick word that heals a friend from afar.",
  "srd-5.1:spell:magic-missile": "Darts of light that never miss.",
  "srd-5.1:spell:false-life": "Gives you a little extra toughness for a while.",
  "srd-5.1:spell:shield": "A sudden wall of force that blocks a hit.",
};
export const spellLine = (definitionId: string): string => SPELL_LINES[definitionId] ?? "";

const FALLBACK: OptionWords = { line: "One of the choices in this game.", goodIf: "" };
export const optionWords = (definitionId: string): OptionWords => OPTION_WORDS[definitionId] ?? FALLBACK;

export interface StepWords {
  /** Short name on the step rail. */
  label: string;
  /** The heading of the step. */
  heading: string;
  /** One line under the heading. */
  intro: string;
}
export const STEP_WORDS: Readonly<Record<StudioStepId, StepWords>> = {
  who: {
    label: "Who",
    heading: "Who are you playing?",
    intro: "Pick one of your characters, or make a new one. You give them a body and skills next.",
  },
  start: {
    label: "Start",
    heading: "How do you want to start?",
    intro: "There is no wrong way. You can change anything until you finish. Your GM, who runs the game, can help too.",
  },
  ancestry: {
    label: "Ancestry",
    heading: "Where does your hero come from?",
    intro: "Your ancestry is the people you were born to. It gives you a few natural gifts.",
  },
  calling: {
    label: "Calling",
    heading: "What does your hero do?",
    intro: "Your calling is how you fight, help and solve problems. It matters most.",
  },
  abilities: {
    label: "Abilities",
    heading: "What is your hero good at?",
    intro: "Six abilities say what comes easily. Higher is better. Put your best where your calling needs it.",
  },
  background: {
    label: "Past & gear",
    heading: "What did your hero do before?",
    intro: "Your past gives you a few skills and the things you carry.",
  },
  spells: {
    label: "Spells",
    heading: "Your first spells",
    intro: "Your calling gives you these spells to start with.",
  },
  review: {
    label: "Finish",
    heading: "Check and finish",
    intro: "Look over your hero. You can still go back to any step.",
  },
};

export const START_WORDS = {
  self: { title: "Build it myself", line: "Go step by step. Every choice is explained." },
  quick: { title: "Quick build", line: "Pick a ready-made hero, then change what you like." },
  guide: { title: "Ask the guide", line: "Tell the guide what you want to play and ask anything." },
  presetsLoading: "Finding ready-made heroes…",
  presetsNone: "No ready-made heroes are available for this game. Build it yourself instead.",
  presetUse: "Use this hero",
} as const;

export const ABILITY_NAMES: Readonly<Record<string, string>> = {
  strength: "Strength",
  dexterity: "Dexterity",
  constitution: "Constitution",
  intelligence: "Intelligence",
  wisdom: "Wisdom",
  charisma: "Charisma",
  might: "Might",
  agility: "Agility",
  resolve: "Resolve",
  insight: "Insight",
  presence: "Presence",
  craft: "Craft",
};
const VELVET_USES: Readonly<Record<string, string>> = {
  might: "Lift, push and strike hard.",
  agility: "Move quickly and keep your footing.",
  resolve: "Hold steady against pain and fear.",
  insight: "Notice things and understand people.",
  presence: "Lead, persuade and be remembered.",
  craft: "Make, mend and work things out.",
};
export const abilityName = (id: string): string =>
  ABILITY_NAMES[id] ?? id.replace(/[-_]+/g, " ").replace(/^./u, (first) => first.toUpperCase());
export const abilityUse = (id: string): string => ABILITY_USES[id] ?? VELVET_USES[id] ?? "";

export const ABILITY_WORDS = {
  methods: {
    "standard-array": { title: "Fixed set", line: "Share out six set scores. Safe and fair." },
    "point-buy": { title: "Spend points", line: "Raise the abilities you want, lower the rest." },
    "server-roll": { title: "Roll dice", line: "Let the dice decide. Could be great, could be rough." },
  },
  swapHint: "Pick one score, then another to swap them.",
  picked: (name: string) => `${name} picked. Now pick the score to swap with.`,
  swapped: (a: string, b: string) => `Swapped ${a} and ${b}.`,
  pointsLeft: (left: number) =>
    left === 0 ? "Every point is spent." : left > 0 ? `${left} points left to spend.` : `${-left} points too many.`,
  spendAll: "Spend every point to keep these scores.",
  rollAgain: "Roll again",
  rolling: "Rolling…",
  withAncestry: (score: number) => `${score} with your ancestry`,
  raise: (name: string) => `Raise ${name}`,
  lower: (name: string) => `Lower ${name}`,
} as const;

export const BACKGROUND_WORDS = {
  onlyOne: (name: string) => `${name} is the one past in this game, so it is already chosen for you.`,
  gearHeading: "What do you carry?",
  kit: { title: "A ready pack", line: "Clothes, tools and a few useful things for the road." },
  currency: { title: "Coins instead", line: "Buy what you want yourself when the story begins." },
  later: "You'll choose skills with your GM later.",
} as const;

export const SPELL_WORDS = {
  keep: "Keep these spells",
  kept: "These are your spells.",
  fixed: "Every hero of this calling starts with the same spells here.",
  later: "You'll choose other spells with your GM later.",
  none: "Your calling has no spells to choose.",
} as const;

export const REVIEW_WORDS = {
  ready: "Your hero is ready.",
  notReady: "A few things are left:",
  finish: "Finish my hero",
  finishing: "Finishing…",
  finished: (name: string) => `${name} is ready to play.`,
  finishedLine: "Your hero has joined the game. Have fun.",
  toTable: "Go to the table",
  failed: "Your hero could not be finished just now. Nothing was lost. Try again in a moment.",
  fix: "Go there",
  later: "You'll choose skills and special talents with your GM later.",
} as const;

/** Friendly lines for the checklist, by issue code; the step each one is fixed on. */
export const ISSUE_WORDS: Readonly<Record<string, { line: string; step: StudioStepId | null }>> = {
  "missing-race": { line: "Choose where your hero comes from.", step: "ancestry" },
  "missing-class": { line: "Choose your hero’s calling.", step: "calling" },
  "missing-background": { line: "Choose your hero’s past.", step: "background" },
  "missing-starter-grant": { line: "Choose a ready pack or coins.", step: "background" },
  "missing-prepared-spells": { line: "Keep your first spells.", step: "spells" },
  expired: { line: "This hero was a try-out and its time ran out. Start a new one.", step: "who" },
  "pins-changed": { line: "The game’s book changed since you began. Start this hero again.", step: "who" },
  "persona-unavailable": { line: "The character this hero belongs to can’t be found. Pick another.", step: "who" },
  "controller-unavailable": { line: "This hero can’t be finished by you any more. Ask your GM.", step: null },
  "definition-unavailable": { line: "One of your choices is no longer in this game. Choose again.", step: "ancestry" },
};
export const issueWords = (code: string) =>
  ISSUE_WORDS[code] ?? { line: "Something still needs a look.", step: null as StudioStepId | null };

export const SAVE_WORDS: Readonly<Record<string, string>> = {
  idle: "",
  saving: "Saving…",
  saved: "Saved",
  stale: "Changed elsewhere, reloaded",
  failed: "Not saved yet. Try that again.",
};

export const SHELL_WORDS = {
  title: "Make your hero",
  steps: "Steps",
  back: "Back",
  next: "Next",
  undo: "Undo",
  redo: "Redo",
  sheet: "Sheet",
  ask: "Ask",
  guide: "Guide",
  close: "Close",
  progress: (index: number, count: number, label: string) => `Step ${index} of ${count}: ${label}`,
  done: "done",
  current: "you are here",
  goodIf: "Good if you like",
} as const;

export const WHO_WORDS = {
  pick: "Your characters",
  none: "You have no characters yet. Make one below.",
  make: "Make a new character",
  continueHeading: "Pick up where you left off",
  continueLine: (summary: { raceName: string | null; className: string | null }, ago: string) => {
    const what = [summary.raceName, summary.className].filter(Boolean).join(" ").toLowerCase();
    return `Continue your ${what || "hero"}, saved ${ago}`;
  },
  starting: "Getting your hero ready…",
  startFailed: "Your hero could not be started just now. Try again in a moment.",
} as const;

/** "just now", "5 minutes ago", "2 hours ago", "3 days ago". */
export function agoWords(then: string, now: number): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(then)) / 60_000));
  if (!Number.isFinite(minutes) || minutes < 1) return "just now";
  if (minutes < 60) return minutes === 1 ? "a minute ago" : `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? "an hour ago" : `${hours} hours ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

export interface Chip {
  id: string;
  text: string;
}
/** Number chips for an option card: what the hero would have with it. Numbers come from the preview only. */
export function chipsFor(entry: StudioPreviewEntry | undefined, baseScores: Readonly<Record<string, number>>): Chip[] {
  if (!entry || !entry.valid) return [];
  const chips: Chip[] = [];
  const { derived, finalScores } = entry;
  if (derived) {
    chips.push({ id: "hp", text: `Hit points ${derived.maxHp}` });
    if (derived.armorClass !== undefined) chips.push({ id: "armour", text: `Armour ${derived.armorClass}` });
    chips.push({ id: "speed", text: `Speed ${derived.speed} ft` });
  }
  if (finalScores)
    for (const [id, score] of Object.entries(finalScores)) {
      const bonus = score - (baseScores[id] ?? score);
      if (bonus > 0) chips.push({ id: `bonus-${id}`, text: `${abilityName(id)} ${signed(bonus)}` });
    }
  return chips;
}

const STAT_LINES: Array<{ label: string; read: (entry: StudioPreviewEntry) => number | undefined }> = [
  { label: "Hit points", read: (entry) => entry.derived?.maxHp },
  { label: "Armour", read: (entry) => entry.derived?.armorClass },
  { label: "Speed", read: (entry) => entry.derived?.speed },
];
/** "Dwarf: Hit points 12, up 1. Armour 10." for the announcement of a previewed option. */
export function changeWords(name: string, entry: StudioPreviewEntry | undefined, current?: StudioPreviewEntry): string {
  if (!entry) return "";
  if (!entry.valid) return `${name}: not possible with your other choices.`;
  const parts = STAT_LINES.flatMap(({ label, read }) => {
    const after = read(entry);
    if (after === undefined) return [];
    const before = current ? read(current) : undefined;
    if (before === undefined || before === after) return [`${label} ${after}`];
    return [`${label} ${after}, ${after > before ? "up" : "down"} ${Math.abs(after - before)}`];
  });
  return parts.length ? `${name}: ${parts.join(". ")}.` : name;
}
