/** The skills of the ruleset: id, name and the ability behind each. */
export const SKILLS = [
  ["athletics", "Athletics", "strength"],
  ["acrobatics", "Acrobatics", "dexterity"],
  ["sleight-of-hand", "Sleight of Hand", "dexterity"],
  ["stealth", "Stealth", "dexterity"],
  ["arcana", "Arcana", "intelligence"],
  ["history", "History", "intelligence"],
  ["investigation", "Investigation", "intelligence"],
  ["nature", "Nature", "intelligence"],
  ["religion", "Religion", "intelligence"],
  ["animal-handling", "Animal Handling", "wisdom"],
  ["insight", "Insight", "wisdom"],
  ["medicine", "Medicine", "wisdom"],
  ["perception", "Perception", "wisdom"],
  ["survival", "Survival", "wisdom"],
  ["deception", "Deception", "charisma"],
  ["intimidation", "Intimidation", "charisma"],
  ["performance", "Performance", "charisma"],
  ["persuasion", "Persuasion", "charisma"],
] as const;

const skillLetters = (name: string): string => name.toLowerCase().replace(/[^a-z]/g, "");
/**
 * The skill a model meant by "Persuasion", "sleight-of-hand" or "Dexterity (Stealth)". A name that is no
 * skill gives null, and the check is rolled on its plain ability: a label must never cost the player a roll.
 */
export function skillNamed(name: string): (typeof SKILLS)[number] | null {
  const inner = /\(([^)]+)\)/.exec(name)?.[1];
  const wanted = [name, ...(inner ? [inner] : [])].map(skillLetters);
  return SKILLS.find(([id]) => wanted.includes(skillLetters(id))) ?? null;
}
