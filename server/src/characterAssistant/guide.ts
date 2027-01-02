/**
 * The deterministic guide: what the build assistant says when no model is configured or the model
 * fails. It answers four things from the draft alone — what an option does, how to be tougher, a
 * quick build, and otherwise what it can help with — and its proposals go through the same server
 * checks as a model's.
 */
import type {
  CharacterDraftChange,
  CharacterDraftHttpView,
  CharacterDraftPreset,
  CharacterDraftPreviewEntry,
} from "@velvet/contracts";
import { cut } from "./prompt.js";
import type { DraftOptionTokens, OptionReference } from "./tool.js";
import { OPTION_GROUP_IDS } from "./tool.js";

type RaceReference = NonNullable<NonNullable<CharacterDraftChange["selections"]>["race"]>;

export interface GuideProposal {
  title: string;
  why: string;
  change: CharacterDraftChange;
}
export interface GuideReply {
  answer: string;
  proposals: GuideProposal[];
}

export type GuideIntent =
  { kind: "explain"; name: string; description: string } | { kind: "tougher" } | { kind: "quick" } | { kind: "help" };

const QUESTION = /\b(what|who|how|tell me|explain|describe)\b|\?/i;
const TOUGHER =
  /\b(tough|tougher|toughest|sturdy|sturdier|hardy|durable|survive|surviv\w*|more (hp|hit points|health)|hit points|tank\w*)\b/i;
const QUICK =
  /\b(pick for me|choose for me|decide for me|you (pick|choose|decide)|quick[- ]?build|surprise me|just build|build (it|one) for me|make (it|one) for me|random)\b/i;
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Every option the player could ask about, spells included, with its full description. */
function namedOptions(draft: CharacterDraftHttpView, tokens: DraftOptionTokens) {
  const options = OPTION_GROUP_IDS.flatMap((group) => tokens.groups[group]).map(({ name, description }) => ({
    name,
    description,
  }));
  for (const group of draft.choiceGroups)
    if (group.id === "prepared-spells")
      options.push(...group.options.map(({ name, description }) => ({ name, description })));
  return options;
}

export function guideIntent(message: string, draft: CharacterDraftHttpView, tokens: DraftOptionTokens): GuideIntent {
  if (QUESTION.test(message)) {
    const mentioned = namedOptions(draft, tokens)
      .filter((option) => new RegExp(`\\b${escape(option.name)}s?\\b`, "i").test(message))
      .sort((left, right) => right.name.length - left.name.length)[0];
    if (mentioned) return { kind: "explain", ...mentioned };
  }
  if (TOUGHER.test(message)) return { kind: "tougher" };
  if (QUICK.test(message)) return { kind: "quick" };
  return { kind: "help" };
}

export const HELP_ANSWER =
  "I can explain any option (try \"What does a wizard do?\"), make your hero tougher, or pick a quick build for you to look over. Skills, feats and subclasses aren't chosen here: you'll choose those with your GM later.";

const abilityName = (id: string) => id.charAt(0).toUpperCase() + id.slice(1);

/** The ability that feeds hit points: constitution in SRD 5.1, resolve in the Velvet profile. */
export function toughnessAbility(abilityIds: readonly string[]): string | null {
  return abilityIds.includes("constitution") ? "constitution" : abilityIds.includes("resolve") ? "resolve" : null;
}

/** Puts the highest score into `tough` by swapping, which keeps a standard array or point buy valid. */
export function swapIntoToughness(
  draft: CharacterDraftHttpView,
  tough: string,
): { change: NonNullable<CharacterDraftChange["allocation"]>; from: string; value: number } | null {
  const { allocation } = draft;
  if (allocation.method === "server-roll") return null;
  const scores = allocation.scores as Record<string, number>;
  const current = scores[tough];
  if (current === undefined) return null;
  const [from, value] = Object.entries(scores)
    .filter(([id]) => id !== tough)
    .sort(([, left], [, right]) => right - left)[0] ?? [null, 0];
  if (!from || value <= current) return null;
  const swapped = { ...scores, [tough]: value, [from]: current };
  return {
    change: { method: allocation.method, scores: swapped } as NonNullable<CharacterDraftChange["allocation"]>,
    from,
    value,
  };
}

export interface RaceToughness {
  reference: OptionReference;
  name: string;
  /** How much the ancestry adds to the toughness ability. */
  bonus: number;
  maxHp: number | null;
}

/** Ancestry bonus to `tough` for each race candidate, read from the server preview. */
export function raceToughness(
  draft: CharacterDraftHttpView,
  tokens: DraftOptionTokens,
  tough: string,
  entries: ReadonlyMap<string, CharacterDraftPreviewEntry>,
): RaceToughness[] {
  const base = (draft.allocation.scores as Record<string, number>)[tough];
  if (base === undefined) return [];
  return tokens.groups.race.flatMap((option) => {
    const entry = entries.get(option.token);
    const final = entry?.valid ? (entry.finalScores as Record<string, number> | null)?.[tough] : undefined;
    if (final === undefined) return [];
    return [
      { reference: option.reference, name: option.name, bonus: final - base, maxHp: entry?.derived?.maxHp ?? null },
    ];
  });
}

const sameReference = (left: OptionReference | null, right: OptionReference | null) =>
  !!left &&
  !!right &&
  left.packId === right.packId &&
  left.packVersion === right.packVersion &&
  left.definitionId === right.definitionId;

export function tougherReply(
  draft: CharacterDraftHttpView,
  tokens: DraftOptionTokens,
  races: readonly RaceToughness[],
): GuideReply {
  const tough = toughnessAbility(tokens.abilityIds);
  if (!tough)
    return { answer: "I can't tell which ability gives hit points in these rules, so ask your GM.", proposals: [] };
  const toughName = abilityName(tough);
  const swap = swapIntoToughness(draft, tough);
  const current = races.find((race) => sameReference(race.reference, draft.selections.race));
  const best = [...races].sort((left, right) => right.bonus - left.bonus || (right.maxHp ?? 0) - (left.maxHp ?? 0))[0];
  const race =
    best &&
    best.bonus > 0 &&
    !sameReference(best.reference, draft.selections.race) &&
    best.bonus > (current?.bonus ?? -Infinity)
      ? best
      : null;
  if (!swap && !race)
    return {
      answer: `Your hero is already as tough as this builder can make them: ${toughName} is your best score and your ancestry already helps it. Armor and gear come with your class.`,
      proposals: [],
    };
  const parts: string[] = [];
  if (swap) parts.push(`moves your best score (${swap.value}) from ${abilityName(swap.from)} into ${toughName}`);
  if (race) parts.push(`makes your hero a ${race.name}, whose ancestry adds +${race.bonus} ${toughName}`);
  const why = `This ${parts.join(" and ")}. More ${toughName} means more hit points.`;
  const change: CharacterDraftChange = {
    ...(race ? { selections: { race: race.reference as RaceReference } } : {}),
    ...(swap ? { allocation: swap.change } : {}),
  };
  return {
    answer: `Here is one way to make your hero harder to knock down. Look over the numbers and press Apply if you like it.`,
    proposals: [{ title: "Make your hero tougher", why: cut(why, 400), change }],
  };
}

/** The preset for the class already chosen, else the first one the server offers. */
export function quickBuildReply(draft: CharacterDraftHttpView, presets: readonly CharacterDraftPreset[]): GuideReply {
  const chosenClass = draft.selections.class;
  const preset =
    presets.find((candidate) => sameReference(candidate.change.selections?.class ?? null, chosenClass)) ?? presets[0];
  if (!preset) return { answer: HELP_ANSWER, proposals: [] };
  return {
    answer: `Try the ${preset.name} build: ${preset.pitch} Look it over and press Apply if you like it.`,
    proposals: [{ title: cut(`Use the ${preset.name} build`, 80), why: cut(preset.pitch, 400), change: preset.change }],
  };
}

export function explainReply(intent: Extract<GuideIntent, { kind: "explain" }>): GuideReply {
  return { answer: cut(`${intent.name}: ${intent.description}`, 1_500), proposals: [] };
}

export function helpReply(): GuideReply {
  return { answer: HELP_ANSWER, proposals: [] };
}
