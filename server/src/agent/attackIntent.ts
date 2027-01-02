/**
 * Pure attack-intent detection for player adventure declarations.
 *
 * The detector answers one narrow question: does this declaration attack one specific visible
 * target? It is deliberately conservative. A match requires both a violent verb and a reference
 * to a candidate's public name (or a bare him/her/them when only one candidate exists); roles,
 * descriptions, and fuzzy identity guesses never match. The module reads no persistence and holds no state, so the same declaration and
 * candidate list always produce the same answer.
 */
import type { CombatInitiationCandidate } from "../repo/encounter/encounterReadRepo.js";

/**
 * Violent verbs and phrasal verbs that can declare an attack. Matching adds regular inflections
 * (third person, past, gerund) and a few irregular past forms; the list itself is the vocabulary
 * of intent, not a stemmer.
 */
export const ATTACK_VERBS: readonly string[] = Object.freeze([
  "attack",
  "hit",
  "strike",
  "stab",
  "swing at",
  "slash",
  "shoot",
  "kill",
  "fight",
  "draw on",
  "charge",
  "punch",
  "kick",
  "throw at",
]);

/** Irregular past forms regular inflection cannot derive. */
const ATTACK_VERB_IRREGULAR_FORMS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  strike: Object.freeze(["struck"]),
  swing: Object.freeze(["swung"]),
  shoot: Object.freeze(["shot"]),
  fight: Object.freeze(["fought"]),
  draw: Object.freeze(["drew"]),
  throw: Object.freeze(["threw"]),
});

/** Shortest distinctive single-name reference; shorter name words cannot match on their own. */
const MIN_NAME_REFERENCE_LENGTH = 3;

/** Connector words inside public names never establish a single-name reference. */
const NAME_TOKEN_STOPWORDS: ReadonlySet<string> = new Set([
  "the",
  "and",
  "of",
  "at",
  "on",
  "in",
  "to",
  "a",
  "an",
  "for",
  "with",
  "from",
  "by",
  "or",
  "as",
]);

const WORD_PATTERN = /[\p{L}\p{N}]+/gu;
const ESCAPE_PATTERN = /[.*+?^${}()|[\]\\]/g;

function normalize(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase("en-US");
}

function escapeRegExp(value: string): string {
  return value.replace(ESCAPE_PATTERN, "\\$&");
}

/** Case-insensitive whole-word phrase match: `Hob` matches `Hob's ferry` but never `Hobgoblin`. */
function containsBoundedPhrase(declaration: string, phrase: string): boolean {
  return textAfterPhrase(declaration, phrase) !== null;
}

/** The text following a leading whole-word phrase (after an optional `the`), or null. */
function textAfterPhrase(declaration: string, phrase: string): string | null {
  if (phrase.length === 0) return null;
  const match = new RegExp(`^(?:the\\s+)?${escapeRegExp(phrase)}(?![\\p{L}\\p{N}])`, "u").exec(declaration);
  return match ? declaration.slice(match[0].length).trim() : null;
}

/** Regular finite forms of one verb head: attacks/attacked/attacking, stabs/stabbed/stabbing. */
function regularVerbHeadForms(head: string): string[] {
  const forms = new Set<string>([head]);
  if (/(?:s|x|z|ch|sh)$/u.test(head)) forms.add(`${head}es`);
  else forms.add(`${head}s`);
  if (head.endsWith("e")) {
    forms.add(`${head}d`);
    forms.add(`${head.slice(0, -1)}ing`);
  } else {
    forms.add(`${head}ed`);
    forms.add(`${head}ing`);
    const lastThree = head.slice(-3);
    if (/^[^aeiou][aeiou][^aeiouwxy]$/u.test(lastThree)) {
      forms.add(`${head}${head.slice(-1)}ed`);
      forms.add(`${head}${head.slice(-1)}ing`);
    }
  }
  return [...forms];
}

/** Every accepted surface form of one verb, including inflected phrasal verbs (`swung at`). */
function attackVerbForms(verb: string): string[] {
  const [head, ...tail] = verb.split(" ");
  const suffix = tail.length > 0 ? ` ${tail.join(" ")}` : "";
  const heads = new Set<string>([...regularVerbHeadForms(head!), ...(ATTACK_VERB_IRREGULAR_FORMS[head!] ?? [])]);
  return [...heads].map((form) => `${form}${suffix}`);
}

/** Further physical attacks recognised beside {@link ATTACK_VERBS}. */
const EXTRA_ATTACK_VERBS: readonly string[] = Object.freeze(["lunge at", "tackle", "shove", "headbutt", "stab at"]);

function verbAlternation(verbs: readonly string[]): string {
  return verbs
    .flatMap(attackVerbForms)
    .sort((left, right) => right.length - left.length)
    .map(escapeRegExp)
    .join("|");
}

const ATTACK_VERB_PATTERN = new RegExp(
  `^(?:${verbAlternation([...ATTACK_VERBS, ...EXTRA_ATTACK_VERBS])})(?![\\p{L}\\p{N}])`,
  "u",
);

/** `shoot an arrow at`, `swing my axe at`: the target follows `at`. */
const WEAPON_AT_PATTERN = new RegExp(
  `^(?:${verbAlternation(["shoot", "fire", "loose", "swing", "slash", "stab", "thrust", "lunge"])})` +
    ` (?:my|a|an|the) (?!(?:[\\p{L}-]+ ){0,2}?(?:glance|look|smile|wink|kiss|grin|nod|party|question)s?\\b)` +
    `(?:[\\p{L}-]+ ){1,3}?at(?![\\p{L}\\p{N}])`,
  "u",
);

/**
 * Things that hurt when they land: weapons, and hard or harmful improvised objects. A rope or a coin
 * thrown at someone is not an attack, and is left to the game master's ruling.
 */
const HARMFUL_THROWN = new Set(
  (
    "weapon dagger knife blade sword shortsword longsword scimitar rapier axe handaxe hatchet greataxe " +
    "battleaxe spear javelin trident pike lance dart shuriken hammer warhammer maul mace club greatclub " +
    "flail morningstar staff quarterstaff arrow bolt net bomb firebomb grenade acid fire torch lantern " +
    "lamp flask vial bottle jug jar mug tankard cup goblet glass plate bowl pot pan kettle chair stool " +
    "bench table barrel crate rock stone boulder brick cobblestone log branch stick bone skull " +
    "candlestick poker shovel pickaxe crowbar wrench chain anchor horseshoe boot shard punch fist kick"
  ).split(" "),
);
/** `a chunk of rock` hurts because of what it is a chunk of. */
const PORTION_WORDS = new Set(["piece", "chunk", "lump", "hunk", "handful"]);

/** `throw my mug at`, `lob a rock at`: what is thrown decides whether it is an attack. */
const THROWN_AT_PATTERN = new RegExp(
  `^(?:${verbAlternation(["throw", "toss", "hurl", "fling", "lob"])}|threw)` +
    ` (?:my|a|an|the) ((?:[\\p{L}-]+ ){1,4}?)at(?![\\p{L}\\p{N}])`,
  "u",
);

function isHarmfulObject(phrase: string): boolean {
  const [head, ...rest] = phrase.trim().split(" of ");
  const noun = head!.split(/[ -]/u).at(-1)!;
  if (PORTION_WORDS.has(noun) && rest.length) return isHarmfulObject(rest.join(" of "));
  return [noun, noun.replace(/s$/u, ""), noun.replace(/(?<=s|x|ch|sh)es$/u, ""), noun.replace(/ves$/u, "fe")].some(
    (form) => HARMFUL_THROWN.has(form),
  );
}

const ANY_ATTACK_VERB = new RegExp(
  `(?<![\\p{L}\\p{N}-])(?:${verbAlternation([...ATTACK_VERBS, ...EXTRA_ATTACK_VERBS, "swing", "loose", "fire at"])})(?![\\p{L}\\p{N}-])`,
  "u",
);
const NO_ATTACK = /\b(?:not|never|without|if|unless|would|could|might)\b|n['\u2019]t\b|[?]/u;
/** A looser question than `declaresAttack`: whether a blow is part of what the player describes, wherever it stands. */
export const mentionsAttack = (declaration: string): boolean => {
  const text = normalize(declaration);
  return ANY_ATTACK_VERB.test(text) && !NO_ATTACK.test(text);
};

const ADVERBS =
  "(?:(?:suddenly|then|now|quickly|quietly|silently|immediately|swiftly|angrily|viciously|savagely|simply|just)\\b,? )*";
const LEADING_ADVERBS = new RegExp(`^${ADVERBS}`, "u");
const SUBJECT_PATTERN = new RegExp(`^i(?:['’]ll| will| am| try to| attempt to)? ${ADVERBS}`, "u");
/** Readying a weapon first (`draw my sword and ...`) is part of the same attack. */
const READY_PREAMBLE = new RegExp(
  `^(?:draw|unsheathe|ready|raise|grab|pull out|take out) (?:my|a|an|the) (?:[\\p{L}-]+ ){1,3}?and (?:then )?${ADVERBS}`,
  "u",
);
/** Objects that turn a violent verb into an idiom (`hit it off`, `strike a deal`, `kick back`). */
const IDIOM_OBJECT =
  /^(?:it off|back|off|up|out|in|for|with|the road|the hay|the sack|the books|a deal|a bargain|a match|a chord|a pose|a balance|camp)\b/u;
/** After the target name these mean something was given or said, not an attack (`shoot Mara a smile`). */
const NON_ATTACK_TAIL = /^(?:a|an|some|up|as|\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/u;
const PRONOUN_OBJECT = /^(?:him|her|them)(?=$| ?[.!,]| (?:with|using)\b)/u;

/** The text following a declared attack by the player, or null when no attack is declared. */
function attackObject(declaration: string): string | null {
  if (typeof declaration !== "string") return null;
  let text = normalize(declaration).replace(/\s+/gu, " ").trim().replace(LEADING_ADVERBS, "");
  const subject = SUBJECT_PATTERN.exec(text);
  if (subject) text = text.slice(subject[0].length).replace(READY_PREAMBLE, "");
  // Fail closed: dialogue, negation and hypothetical violence are not consent to combat.
  if (
    /[?\u201c\u201d"]|\b(?:not|never|no|if|unless|would|could|might|ask|asks|say|says|said|who|whether|and|or)\b|\b(?:don['’]t|won['’]t|can['’]t)\b/u.test(
      text,
    )
  )
    return null;
  const thrown = THROWN_AT_PATTERN.exec(text);
  if (thrown && !isHarmfulObject(thrown[1]!)) return null;
  const verb = thrown ?? WEAPON_AT_PATTERN.exec(text) ?? ATTACK_VERB_PATTERN.exec(text);
  if (!verb) return null;
  const object = text.slice(verb[0].length).trim();
  return IDIOM_OBJECT.test(object) ? null : object;
}

/** True when the player declares an attack, whether or not a visible target can be resolved. */
export function declaresAttack(declaration: string): boolean {
  const object = attackObject(declaration);
  return object !== null && !/\ba (?:smile|look|glance|wink|kiss|grin|nod)\b/u.test(object);
}

/** 0 = no reference, 1 = one distinctive name word, 2 = the full public name. */
function candidateNameMatch(declaration: string, candidateName: string): 0 | 1 | 2 {
  const name = normalize(candidateName).replace(/\s+/gu, " ").trim();
  if (name.length === 0) return 0;
  // Something given or said to the named person (`shoot Mara Voss a smile`) is not an attack.
  const afterName = textAfterPhrase(declaration, name);
  if (afterName !== null) return NON_ATTACK_TAIL.test(afterName) ? 0 : 2;
  const tokens = [...new Set(name.match(WORD_PATTERN) ?? [])];
  return tokens.some(
    (token) =>
      token.length >= MIN_NAME_REFERENCE_LENGTH &&
      !NAME_TOKEN_STOPWORDS.has(token) &&
      containsBoundedPhrase(declaration, token) &&
      !NON_ATTACK_TAIL.test(textAfterPhrase(declaration, token)!),
  )
    ? 1
    : 0;
}

/** Normalized name used for specificity ranking; keeps phrase length comparable. */
function normalizedName(candidateName: string): string {
  return normalize(candidateName).replace(/\s+/gu, " ").trim();
}

/**
 * Returns the single visible candidate a declaration attacks, or null when the declaration has
 * no attack verb, names no candidate, or stays ambiguous between candidates. `candidates` is the
 * already-visibility-filtered target list and excludes the initiating actor.
 */
export function detectAttackTarget(
  declaration: string,
  candidates: readonly CombatInitiationCandidate[],
): CombatInitiationCandidate | null {
  // Only names in the attack's object can be targets; never names in its subject.
  const object = attackObject(declaration);
  if (!object || /[\p{L}]['’]s\b/u.test(object)) return null;

  const unique = new Map<string, CombatInitiationCandidate>();
  for (const candidate of candidates) {
    if (typeof candidate?.id !== "string" || candidate.id.length === 0 || typeof candidate.name !== "string") continue;
    unique.set(`${candidate.kind}:${candidate.id}`, candidate);
  }
  if (PRONOUN_OBJECT.test(object)) return unique.size === 1 ? [...unique.values()][0]! : null;
  const scored = [...unique.values()]
    .map((candidate) => ({ candidate, strength: candidateNameMatch(object, candidate.name) }))
    .filter((match) => match.strength > 0);
  if (scored.length === 0) return null;
  if (scored.length === 1) return scored[0]!.candidate;
  // Full public names always beat single-name references. Among full names only the most
  // specific (longest) one wins; an unresolved tie stays ambiguous instead of guessing.
  const fullNameMatches = scored.filter((match) => match.strength === 2);
  if (fullNameMatches.length > 0) {
    const longest = Math.max(...fullNameMatches.map((match) => normalizedName(match.candidate.name).length));
    const best = fullNameMatches.filter((match) => normalizedName(match.candidate.name).length === longest);
    return best.length === 1 ? best[0]!.candidate : null;
  }
  return null;
}
