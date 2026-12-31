/** Why a spell or ability cannot be used now, in words for a player. */
import type { readPowerStates } from "../powerRepo.js";

type States = ReturnType<typeof readPowerStates>;
const BACK = { "short-rest": "a short rest", "long-rest": "a long rest", encounter: "the next fight", none: null };

/** Part of a sentence, or null when nothing the server counts stands in the way. */
export function whyNotNow(states: States, index: number): string | null {
  const { definition, recovery } = states.definitions[index]!;
  const { reasons } = states.legalNow[index]!;
  if (reasons.includes("spell-slot-unavailable")) return "no spell slot left; a rest brings them back";
  if (reasons.includes("finite-uses-exhausted"))
    return BACK[recovery] ? `used up; ${BACK[recovery]} brings it back` : "used up";
  if (definition.mechanics.actionCost === "reaction") return "it only answers what somebody else does";
  return null;
}
