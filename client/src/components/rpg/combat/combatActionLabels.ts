import type { CombatLegalAction } from "@velvet/contracts";

const CHASE = "dash:";

/** The foe a run is aimed at, when the server offers one because that foe is too far away to strike. */
const chasedCombatant = (action: CombatLegalAction): string | null =>
  action.kind === "dash" && action.legalActionId.startsWith(CHASE) ? action.legalActionId.slice(CHASE.length) : null;

/** "Run toward Goblin" for such a run, and null for every other action or an unknown foe. */
export function chaseLabel(action: CombatLegalAction, names: ReadonlyMap<string, string>): string | null {
  const name = names.get(chasedCombatant(action) ?? "");
  return name ? `Run toward ${name}` : null;
}

export const isThrownAttack = (action: CombatLegalAction): boolean =>
  action.kind === "attack" && action.legalActionId.startsWith("attack:thrown:");
