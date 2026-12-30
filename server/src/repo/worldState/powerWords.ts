/** Why a spell or ability cannot be used now, in words for a player. */
import type { ActorPowerSnapshot } from "../powerRepo.js";

type State = Pick<ActorPowerSnapshot["legalNow"][number], "reasons">;
const BACK = { "short-rest": "a short rest", "long-rest": "a long rest", encounter: "the next fight", none: null };

/** Null when nothing the server counts stands in the way. */
export function whyNotNow(state: State, recovery: keyof typeof BACK = "none"): string | null {
  if (state.reasons.includes("spell-slot-unavailable")) return "no spell slot left; a rest brings them back";
  if (state.reasons.includes("finite-uses-exhausted")) {
    const back = BACK[recovery];
    return back ? `used up; ${back} brings it back` : "used up";
  }
  return null;
}
