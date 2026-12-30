import type { CombatReadResponse, CombatState } from "@velvet/contracts";

type Combatant = CombatReadResponse["combatants"][number] | CombatState["combatants"][number];

/** Everything that hampers a combatant, from this fight or from the story, each named once. */
export function combatantConditions(combatant: Combatant): string[] {
  const story = combatant.kind === "actor" ? (combatant.storyConditions ?? []) : [];
  const names = [...(combatant.conditions ?? []).map(({ condition }) => condition), ...story];
  return [...new Set<string>(names)].map((name) => name.replaceAll(/[_-]/g, " "));
}
