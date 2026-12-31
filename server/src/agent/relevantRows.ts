import { parseFreeformTravelDestination } from "../repo/freeform/freeformTravelRepo.js";

/**
 * Which bulky exact rows an autonomous planner needs for one declaration. Every carried item, open quest
 * and sheet attribute costs prompt space on every turn, though most declarations touch none of them.
 * Deliberately generous: a missing row only means the declaration is ruled on instead.
 */
const ITEM_WORDS =
  /\b(?:drop|discard|throw|toss|equip|unequip|wear|wield|draw|sheathe?|stow|put (?:on|away|down)|take (?:off|out)|remove|use|drink|quaff|eat|consume|swallow|apply|give|hand|gift|offer|trade|item|inventory|gear|weapon|armou?r|shield|potion|pack|bag|carry(?:ing)?)\w*\b/i;
const QUEST_WORDS =
  /\b(?:quests?|contracts?|jobs?|missions?|tasks?|errands?|accept|abandon|decline|refuse|quit|give up|claim|rewards?|bount(?:y|ies)|sign|agree|take (?:it|that|this|on|the)|i(?:'|\u2019)?ll do it|count me in)\b/i;
const ATTRIBUTE_WORDS =
  /\b(?:attributes?|ability scores?|stats?|strength|dexterity|constitution|intelligence|wisdom|charisma)\b/i;

const POWER_WORDS = /\b(?:cast|spell|magic|power|heal|cure|mend|bless|pray|channel|invoke)\w*\b/i;

const words = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .map((word) => word.replace(/s$/, ""))
    .filter((word) => word.length >= 4);
const sharesWord = (declaration: string, label: string): boolean => {
  const said = new Set(words(declaration));
  return words(label).some((word) => said.has(word));
};

export const itemRowMatters = (declaration: string, item: string): boolean =>
  ITEM_WORDS.test(declaration) || sharesWord(declaration, item);
export const questRowMatters = (declaration: string, quest: string): boolean =>
  QUEST_WORDS.test(declaration) || sharesWord(declaration, quest);
export const attributeRowsMatter = (declaration: string): boolean => ATTRIBUTE_WORDS.test(declaration);
/** False when the player names a destination and this road leads somewhere else. */
export const travelRowMatters = (declaration: string, target: string | null | undefined): boolean => {
  const named = parseFreeformTravelDestination(declaration);
  return !named.ok || !target || sharesWord(named.name, target);
};
/**
 * Outside a fight the only targets are the hero and their companions, so a harmful power is offered only
 * when the declaration names the person it would hurt. Anything else cast in the open is ruled on.
 */
export const powerRowMatters = (
  declaration: string,
  power: { powerName: string; targets: readonly string[]; effects: readonly string[] },
  /** What the player picked for the act, if anything. */
  picks: { powers: readonly unknown[]; people: readonly { name: string }[] } | null = null,
): boolean =>
  power.effects.includes("damage")
    ? power.targets.some(
        (target) => sharesWord(declaration, target) || picks?.people.some(({ name }) => name === target),
      )
    : Boolean(picks?.powers.length) || POWER_WORDS.test(declaration) || sharesWord(declaration, power.powerName);
