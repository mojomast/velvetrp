import {
  personReference,
  sheetReferenceKey,
  type PlayIntent,
  type PlaySheet,
  type SheetContextEntry,
  type SheetReference,
  type TableView,
} from "@velvet/contracts";
import { callName } from "../playWords";
import { findName, wordsOf, type FilledPiece, type PieceKind, type Sentence, type Want } from "./sentence";
import type { IntentId, RowAct } from "./sentenceStarts";

/** An entry of the play sheet, as it comes from the server. */
export interface SheetEntry {
  pick: SheetContextEntry;
  can: readonly PlayIntent[];
}
/** Anything that can be pressed on the screen and put into the sentence. */
export interface Pickable extends FilledPiece {
  can: readonly IntentId[];
  /** One line on it: "+6, in hand", "hostile, on the ground". */
  detail: string;
  /** Stands behind the name inside the piece, such as a skill's bonus. Never sent. */
  mark?: string;
  /** For somebody of the party: whose colour it takes. */
  actorId?: string;
  hostile?: boolean;
}
export type IntentTarget = Pickable | SheetEntry;

export interface TableKnowledge {
  sheet: PlaySheet | null;
  view: TableView | null;
}

const signed = (value: number) => (value >= 0 ? `+${value}` : String(value));
const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const KIND_WORDS: Record<PieceKind, string> = {
  person: "person",
  place: "place",
  weapon: "weapon",
  thing: "thing",
  magic: "spell",
  feature: "gift",
  skill: "skill",
  ability: "ability",
  resource: "resource",
  trouble: "trouble",
  money: "money",
  aim: "aim",
  tie: "tie",
  other: "from the sheet",
};
export const kindWords = (kind: PieceKind): string => KIND_WORDS[kind];

/** What a reference is about when the sheet is not there to tell. */
export function kindOfReference({ section, key }: SheetReference): PieceKind {
  if (section === "people") return "person";
  if (section === "attributes") return "ability";
  if (section === "effects") return "trouble";
  if (section === "inventory") return key.startsWith("item:") ? "thing" : "other";
  if (section === "powers") return key.startsWith('["spell"') ? "magic" : "feature";
  if (section === "proficiencies") return key.startsWith('["skill"') ? "skill" : "other";
  if (section === "resources") return key === "money" ? "money" : "resource";
  if (section === "story") return key.startsWith("aim:") ? "aim" : "tie";
  return "other";
}

const joined = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(", ");
const times = (quantity: number) => quantity > 1 && `${quantity} of them`;

/** How somebody would say the name of a catalogue: "Rope, Hempen (50 feet)" is a hempen rope. */
export function spokenName(label: string): string {
  const plain = label.replace(/\s*\([^)]*\)\s*$/u, "");
  const turned = /^([^,]+), ([^,]+)$/u.exec(plain);
  return (turned ? `${turned[2]} ${turned[1]}` : plain) || label;
}

/** Everything on the play sheet, in the order a player looks for it. */
export function sheetPickables(sheet: PlaySheet): Pickable[] {
  const from = (kind: PieceKind, entry: SheetEntry, detail: string, extra: Partial<Pickable> = {}): Pickable => ({
    kind,
    name: kind === "thing" || kind === "weapon" ? spokenName(entry.pick.label) : entry.pick.label,
    entry: entry.pick,
    can: entry.can,
    detail,
    ...extra,
  });
  return [
    ...sheet.weapons.map((weapon) =>
      from(
        "weapon",
        weapon,
        weapon.notNow ?? joined(signed(weapon.attackBonus), weapon.inHand ? "in hand" : times(weapon.quantity)),
      ),
    ),
    ...(sheet.magic?.spells ?? []).map((spell) =>
      from("magic", spell, spell.notNow ?? (spell.level ? `level ${spell.level}` : "always ready")),
    ),
    ...sheet.features
      .filter((feature) => !feature.passive)
      .map((feature) =>
        from("feature", feature, feature.notNow ?? (feature.uses ? `${feature.uses.left} left` : "ready")),
      ),
    ...[...sheet.skills]
      .sort((one, other) => Number(other.trained) - Number(one.trained) || other.bonus - one.bonus)
      .map((skill) =>
        from("skill", skill, joined(signed(skill.bonus), skill.trained && "trained", skill.hampered && "harder now"), {
          mark: signed(skill.bonus),
        }),
      ),
    ...sheet.things.map((thing) =>
      from(
        "thing",
        thing,
        joined(thing.state !== "carried" && thing.state, times(thing.quantity), thing.from) || "carried",
      ),
    ),
    ...(sheet.money
      ? [from("money", sheet.money, `${sheet.money.amount} ${sheet.money.currency}`, { name: "money" })]
      : []),
    ...sheet.abilities.map((ability) =>
      from("ability", ability, joined(signed(ability.modifier), ability.hampered && "harder now"), {
        mark: signed(ability.modifier),
      }),
    ),
    ...sheet.features.filter((feature) => feature.passive).map((feature) => from("feature", feature, "always at work")),
    ...sheet.resources.map((resource) => from("resource", resource, `${resource.left} of ${resource.max}`)),
    ...sheet.conditions.map((condition) => from("trouble", condition, condition.harder)),
    ...sheet.aims.map((aim) => from("aim", aim, aim.steps.find(({ done }) => !done)?.text ?? "")),
    ...sheet.ties.map((tie) => from("tie", tie, tie.text, { name: `my ${tie.kind}` })),
  ];
}

const FRIENDLY: readonly IntentId[] = ["talk", "help", "give", "ask-about", "follow", "mention"];
const ANYBODY: readonly IntentId[] = ["talk", "ask-about", "trick", "give", "help", "follow", "attack", "mention"];
const HOSTILE: readonly IntentId[] = ["attack", "trick", "threaten", "talk", "ask-about", "mention"];
const personEntry = (name: string, value: string): SheetContextEntry => ({
  reference: personReference(name),
  label: name,
  value,
});

/** Everybody the hero can point at: who is here first, then the party and who travels with it. */
export function peopleOf(view: TableView): Pickable[] {
  const fighting = view.fight !== null;
  const own = view.party.find((member) => member.you);
  const people = [
    ...view.here.map((person): Pickable => {
      const hostile = person.attitude === "hostile";
      return {
        kind: "person",
        name: person.name,
        entry: personEntry(person.name, "a person here"),
        can: hostile ? HOSTILE : ANYBODY,
        detail: joined(hostile && "hostile", ...person.state) || person.about || "here now",
        hostile,
      };
    }),
    ...view.party
      .filter((member) => !member.you && (!member.place || !own?.place || member.place === own.place))
      .map((member): Pickable => ({
        kind: "person",
        name: member.name,
        entry: personEntry(member.name, "another hero"),
        can: FRIENDLY,
        detail: member.conditions.join(", ") || "of your party",
        actorId: member.actorId,
      })),
    ...view.followers.map((follower): Pickable => ({
      kind: "person",
      name: follower.name,
      entry: personEntry(follower.name, "a person here"),
      can: FRIENDLY,
      detail: "travels with you",
    })),
  ];
  const seen = new Set<string>();
  return people
    .filter(({ name }) => !seen.has(fold(name)) && seen.add(fold(name)))
    .sort((one, other) => (fighting ? Number(Boolean(other.hostile)) - Number(Boolean(one.hostile)) : 0));
}

export const placePickable = (name: string, here = false): Pickable => ({
  kind: "place",
  name,
  entry: null,
  can: here ? ["search", "ask-about", "mention"] : ["go", "ask-about", "mention"],
  detail: here ? "you are here" : "a place",
});
export function placesOf(view: TableView): Pickable[] {
  const here = view.scene?.place ?? null;
  const others = view.party.flatMap(({ place }) => (place && place !== here ? [place] : []));
  return [...(here ? [placePickable(here, true)] : []), ...[...new Set(others)].map((place) => placePickable(place))];
}

export interface PickIndex extends TableKnowledge {
  people: readonly Pickable[];
  places: readonly Pickable[];
  own: readonly Pickable[];
  byKey: ReadonlyMap<string, Pickable>;
}
export function pickIndex({ sheet, view }: TableKnowledge): PickIndex {
  const people = view ? peopleOf(view) : [];
  const own = sheet ? sheetPickables(sheet) : [];
  return {
    sheet,
    view,
    people,
    places: view ? placesOf(view) : [],
    own,
    byKey: new Map(
      [...own, ...people].flatMap((item) => (item.entry ? [[sheetReferenceKey(item.entry.reference), item]] : [])),
    ),
  };
}

/** Brings whatever was pressed into one form, with the numbers of this moment where they are known. */
export function resolveTarget(target: IntentTarget, index: PickIndex): Pickable {
  const entry = "pick" in target ? target.pick : target.entry;
  const known = entry && index.byKey.get(sheetReferenceKey(entry.reference));
  if (known) return known;
  if (!("pick" in target) && target.kind === "person") return personTarget(target.name, index);
  return "pick" in target
    ? {
        kind: kindOfReference(target.pick.reference),
        name: target.pick.label,
        entry: target.pick,
        can: target.can,
        detail: target.pick.value,
      }
    : target;
}
/** Somebody who is not in sight can still be spoken of, but only the words name them. */
export const personTarget = (name: string, index: PickIndex): Pickable =>
  index.people.find((person) => fold(person.name) === fold(name)) ?? {
    kind: "person",
    name,
    entry: index.view ? null : personEntry(name, "a person"),
    can: index.view ? ["ask-about", "mention"] : ["talk", "ask-about", "mention"],
    detail: index.view ? "not here now" : "",
  };
export const placeTarget = (name: string, index: PickIndex): Pickable =>
  index.places.find((place) => fold(place.name) === fold(name)) ?? placePickable(name);

// What can be done with it

export interface IntentOption {
  id: IntentId;
  label: string;
  /** A few quiet words behind the label. */
  hint?: string;
}
const THING_LABELS: Record<PlayIntent, [string, string?]> = {
  attack: ["Attack someone", "with it"],
  trick: ["Disarm, trip or shove", "with it"],
  threaten: ["Threaten someone", "with it"],
  give: ["Give it away"],
  drop: ["Drop it"],
  wield: ["Take it in hand"],
  stow: ["Put it away"],
  use: ["Use it"],
  cast: ["Cast it"],
  show: ["Show it to someone"],
  "ask-about": ["Ask someone about it"],
  mention: ["Only mention it"],
};
const PERSON_LABELS: Partial<Record<IntentId, [string, string?]>> = {
  talk: ["Talk to them"],
  attack: ["Attack them"],
  trick: ["Trick them", "disarm, trip, shove"],
  threaten: ["Threaten them"],
  help: ["Help them"],
  give: ["Give them something"],
  "ask-about": ["Ask someone about them"],
  follow: ["Follow them"],
  mention: ["Only mention them"],
};
const PLACE_LABELS: Partial<Record<IntentId, [string, string?]>> = {
  go: ["Go there"],
  search: ["Search it"],
  "ask-about": ["Ask someone about it"],
  mention: ["Only mention it"],
};
export function intentOptions({ kind, can }: Pickable): IntentOption[] {
  return can.map((id) => {
    const [label, hint] = (kind === "person" ? PERSON_LABELS[id] : kind === "place" ? PLACE_LABELS[id] : undefined) ??
      (kind === "skill" || kind === "ability"
        ? id === "trick"
          ? ["Trick someone", "with it"]
          : id === "use"
            ? ["Try something", "with it"]
            : undefined
        : undefined) ??
      (kind === "money" && id === "give" ? ["Give some of it"] : undefined) ??
      THING_LABELS[id as PlayIntent] ?? [id];
    return { id, label: label!, ...(hint ? { hint } : {}) };
  });
}

/** The row under the input, by what is possible at this moment. */
export function rowActs({ sheet, view, people }: PickIndex): RowAct[] {
  if (!sheet && !view) return [];
  const strangers = people.some(({ actorId, detail }) => !actorId && detail !== "travels with you");
  const friends = people.some(({ actorId, detail }) => actorId || detail === "travels with you");
  const magic = Boolean(sheet?.magic?.spells.some(({ ready }) => ready));
  const things = Boolean(sheet && (sheet.things.length || sheet.weapons.length));
  const possible: Record<RowAct, boolean> = {
    attack: strangers,
    trick: strangers,
    magic,
    use: things,
    talk: people.length > 0,
    sneak: true,
    search: true,
    help: friends,
  };
  const order: readonly RowAct[] = view?.fight
    ? ["attack", "trick", "magic", "use", "help", "talk", "sneak", "search"]
    : ["talk", "search", "trick", "magic", "use", "sneak", "help", "attack"];
  return order.filter((act) => possible[act]);
}

// Lists

export type Choice =
  | { id: string; label: string; detail: string; group: string; target: Pickable }
  /** Only words, such as the kind of trick. */
  | { id: string; label: string; detail: string; group: string; words: string };

const TRICKS: readonly [string, string][] = [
  ["disarm", "make them drop what they hold"],
  ["trip", "bring them to the ground"],
  ["shove", "push them away"],
  ["distract", "draw their eyes elsewhere"],
  ["fool", "make them believe something"],
];
const GROUP_OF: Record<PieceKind, string> = {
  person: "People",
  place: "Places",
  weapon: "Weapons",
  magic: "Spells",
  feature: "Gifts",
  skill: "Skills",
  thing: "Things",
  money: "Things",
  ability: "Abilities",
  resource: "More",
  trouble: "More",
  aim: "Your aims",
  tie: "More",
  other: "More",
};
/** Which pieces fit where something is still open. */
export function fitsWant(kind: PieceKind, want: Want): boolean {
  if (want === "any") return true;
  if (want === "person" || want === "foe" || want === "friend") return kind === "person";
  if (want === "place") return kind === "place";
  if (want === "weapon") return kind === "weapon";
  if (want === "magic") return kind === "magic" || kind === "feature";
  if (want === "thing") return kind === "thing" || kind === "weapon" || kind === "money";
  return false;
}
export type ListSource = "@" | "/" | "+" | Want;

/** 0 for a name that begins with the words, up to 3; null when they are not in it. */
function matchRank(name: string, query: string): number | null {
  const words = fold(name);
  const wanted = fold(query).trim();
  if (!wanted || words.startsWith(wanted)) return 0;
  if (words.split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(wanted))) return 1;
  return wanted.length > 2 && words.includes(wanted) ? 2 : null;
}
const MOST_CHOICES = 60;

export function choicesFor(index: PickIndex, source: ListSource, query = ""): Choice[] {
  const { people, places, own } = index;
  if (source === "trick")
    return TRICKS.filter(([word]) => matchRank(word, query) !== null).map(([word, detail]) => ({
      id: `trick:${word}`,
      label: word,
      detail,
      group: "",
      words: word,
    }));
  const items =
    source === "@"
      ? [...people, ...places]
      : source === "/"
        ? own
        : source === "+" || source === "any"
          ? [...people, ...own, ...places]
          : [...people, ...own, ...places].filter(
              ({ kind, can }) => fitsWant(kind, source) && (kind !== "feature" || can.includes("use")),
            );
  const friendly = (item: Pickable) => Number(Boolean(item.actorId || item.detail === "travels with you"));
  const ordered =
    source === "friend"
      ? [...items].sort((one, other) => friendly(other) - friendly(one))
      : source === "foe"
        ? [...items].sort(
            (one, other) =>
              Number(Boolean(other.hostile)) - Number(Boolean(one.hostile)) || friendly(one) - friendly(other),
          )
        : items;
  const ranked = ordered.flatMap((target) => {
    const rank = matchRank(target.name, query);
    return rank === null ? [] : [{ target, rank }];
  });
  const best = query.trim() ? ranked.sort((one, other) => one.rank - other.rank) : ranked;
  const grouped = new Set(best.map(({ target }) => GROUP_OF[target.kind])).size > 1;
  const choices = best.slice(0, MOST_CHOICES).map(({ target }): Choice => ({
    id: target.entry ? sheetReferenceKey(target.entry.reference) : `${target.kind}:${target.name}`,
    label: target.name,
    detail: target.detail,
    group: grouped ? GROUP_OF[target.kind] : "",
    target,
  }));
  if (!grouped) return choices;
  const groups = [...new Set(choices.map(({ group }) => group))];
  return groups.flatMap((group) => choices.filter((choice) => choice.group === group));
}

// What is known before sending

/** Why a piece is no longer true, or null. Only what was read says so; an unread sheet says nothing. */
export function staleReason(piece: FilledPiece, index: PickIndex): string | null {
  if (!piece.entry) return null;
  const { reference } = piece.entry;
  if (index.byKey.has(sheetReferenceKey(reference))) return null;
  if (piece.kind === "person") return index.view ? `${piece.name} is no longer here.` : null;
  if (!index.sheet) return null;
  if (reference.section === "inventory" && reference.key.startsWith("item:"))
    return `${piece.name} is no longer with you.`;
  if (reference.section === "powers") return `${piece.name} is not yours to use any more.`;
  if (reference.section === "effects" && reference.key.startsWith("condition:")) return `${piece.name} has passed.`;
  if (reference.section === "story" && reference.key.startsWith("aim:")) return `This is no longer one of your aims.`;
  return null;
}

export interface KnownLine {
  tone: "quiet" | "warn";
  text: string;
}
const feet = (value: number) => `${value} feet`;
const asSentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1).replace(/[.\s]+$/u, "")}.`;

/** Somebody else than the piece, whom the words name. The server goes by the words, so the line must not name the piece. */
function namesSomebodyElse(sentence: Sentence, target: FilledPiece, people: readonly Pickable[]): boolean {
  const typed = wordsOf({
    text: sentence.text,
    pieces: sentence.pieces.map(() => ({ kind: "other", name: " ", entry: null })),
  });
  return people.some(
    ({ name }) => name !== target.name && (findName(typed, name) >= 0 || findName(typed, callName(name)) >= 0),
  );
}

/** One quiet line on what the server has said about the pieces. Never a promise, and nothing hidden about a target. */
export function knownLine(sentence: Sentence, index: PickIndex): KnownLine | null {
  const { sheet, people } = index;
  const pieces = sentence.pieces.filter((piece): piece is FilledPiece => piece.kind !== "open");
  const has = (piece: FilledPiece, entry: SheetEntry) =>
    piece.entry !== null && sheetReferenceKey(piece.entry.reference) === sheetReferenceKey(entry.pick.reference);
  const persons = pieces.filter(({ kind }) => kind === "person");
  const target = persons.length === 1 && !namesSomebodyElse(sentence, persons[0]!, people) ? persons[0]! : null;
  const against =
    target && index.byKey.get(sheetReferenceKey(target.entry!.reference))?.hostile ? ` against ${target.name}` : "";
  const lines: string[] = [];
  for (const piece of pieces) {
    const weapon = sheet?.weapons.find((entry) => has(piece, entry));
    if (weapon) {
      if (weapon.notNow) return { tone: "warn", text: `${weapon.name}: ${asSentence(weapon.notNow)}` };
      const reach = joined(
        weapon.reachFeet !== null && `reaches ${feet(weapon.reachFeet)}`,
        weapon.range && `${weapon.reachFeet === null ? "shoots" : "flies"} ${feet(weapon.range.normalFeet)}`,
        weapon.ammunition?.left != null && `${weapon.ammunition.left} shots left`,
        !weapon.inHand && "not in your hand yet",
      );
      lines.push(`${spokenName(weapon.name)} ${signed(weapon.attackBonus)}${against}, ${reach}`);
      continue;
    }
    const spell = sheet?.magic?.spells.find((entry) => has(piece, entry));
    if (spell) {
      if (spell.notNow) return { tone: "warn", text: `${spell.name} cannot be cast now: ${spell.notNow}.` };
      const slot = spell.level ? sheet!.magic!.slots.find(({ level }) => level === spell.level) : null;
      lines.push(
        joined(
          spell.name,
          spell.rangeFeet > 5 ? `reaches ${feet(spell.rangeFeet)}` : spell.rangeFeet > 0 && "by touch",
          slot && `${slot.left} of ${slot.max} level ${slot.level} slots left`,
          spell.concentration && "needs your concentration",
        ),
      );
      continue;
    }
    const feature = sheet?.features.find((entry) => has(piece, entry));
    if (feature) {
      if (feature.notNow) return { tone: "warn", text: `${feature.name} cannot be used now: ${feature.notNow}.` };
      if (feature.uses) lines.push(`${feature.name}, ${feature.uses.left} of ${feature.uses.max} left`);
      continue;
    }
    const roll = [...(sheet?.skills ?? []), ...(sheet?.abilities ?? [])].find((entry) => has(piece, entry));
    if (roll) {
      const bonus = "bonus" in roll ? roll.bonus : roll.modifier;
      lines.push(joined(`${roll.name} ${signed(bonus)}`, roll.hampered && "harder now because of your troubles"));
      continue;
    }
    const thing = sheet?.things.find((entry) => has(piece, entry));
    if (thing && (thing.quantity > 1 || thing.kind === "consumable"))
      lines.push(`${spokenName(thing.name)}, ${thing.quantity} left`);
  }
  if (!lines.length) return null;
  return { tone: "quiet", text: [...new Set(lines)].slice(0, 3).map(asSentence).join(" ") };
}

// Names in the story

export interface StoryName {
  /** As it stands in the story: "Rennick Voss", or "Rennick" where that means nobody else. */
  words: string;
  target: Pickable;
  /** A name is written with its capitals; "shortsword" is not. */
  exact: boolean;
}
/**
 * Names worth pressing in the story, longest first. `names` keeps those of before: somebody who has left is still in
 * the story, and can still be asked about.
 */
export function storyNames(
  { people, places, own }: PickIndex,
  names: Map<string, StoryName> = new Map(),
): readonly StoryName[] {
  const add = (words: string, target: Pickable, exact: boolean) => {
    if (words.length >= 3 && !names.has(words.toLowerCase())) names.set(words.toLowerCase(), { words, target, exact });
  };
  for (const target of [...people, ...places]) add(target.name, target, true);
  for (const person of people) {
    const short = callName(person.name);
    // "Rennick" is a name; the first word of "Carters at the rope" is not.
    const proper = person.name.split(/\s+/u).every((word) => /^\p{Lu}/u.test(word));
    const shared = people.some((other) => other !== person && callName(other.name) === short);
    if (short !== person.name && proper && !shared) add(short, person, true);
  }
  for (const item of own) {
    if (item.kind === "weapon" || item.kind === "thing") add(item.name, item, false);
    // "Light" is a spell and "light" is not.
    else if (item.kind === "magic") add(item.name, item, true);
  }
  return [...names.values()].sort((one, other) => other.words.length - one.words.length);
}

export type StoryPart = string | (StoryName & { said: string });
const patterns = new WeakMap<readonly StoryName[], RegExp>();
function patternOf(names: readonly StoryName[]): RegExp {
  const known = patterns.get(names);
  if (known) return known;
  const escaped = names.map(({ words }) => words.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"));
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(${escaped.join("|")})(?![\\p{L}\\p{N}])`, "giu");
  patterns.set(names, pattern);
  return pattern;
}
export function splitByNames(text: string, names: readonly StoryName[]): StoryPart[] {
  if (!names.length || !text) return text ? [text] : [];
  const pattern = patternOf(names);
  return text.split(pattern).flatMap((part, index): StoryPart[] => {
    if (index % 2 === 0) return part ? [part] : [];
    const name = names.find(({ words, exact }) =>
      exact ? words === part : words.toLowerCase() === part.toLowerCase(),
    );
    return [name ? { ...name, said: part } : part];
  });
}
