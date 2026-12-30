/**
 * Whom an act of violence is really aimed at. An opponent in the running fight is the ordinary case and none of this
 * module's business; it looks after the others: heroes of the same party, and people standing by while others fight.
 */
import type { AttemptRuling, PrivateAdventureTurn } from "@velvet/contracts";
import * as read from "../repo/autopilotReadRepo.js";
import { isDuel } from "../repo/encounter/duel.js";
import { drawnIn, MAX_DRAWN_IN } from "../repo/encounter/joinFight.js";
import { NpcCombatProfileError, resolveNpcCombatProfile } from "../repo/encounter/npcCombatProfile.js";
import { getRepositoryDatabase } from "../repo/repoContext.js";
import { duelRefusal } from "../repo/worldState/heroDuels.js";
import { refSlug } from "../repo/worldState/worldEffects.js";

type Person = { id: string; name: string };
/** What becomes of the act: refused with a reason, or a ruling whose `deed` says whom it is done to. */
export type Aim = { refusal: string } | { ruling: AttemptRuling };

const KEEPS_ACTION = "You still have your action.";
const matches = (person: Person, reference: string) =>
  person.id === reference || refSlug(person.name) === refSlug(reference);

/** The names an act of violence gives for its victim. A blow is violence even when the ruling forgot to call it so. */
function victimsNamed(ruling: AttemptRuling): string[] {
  const { deed, stunt } = ruling;
  if (ruling.kind !== "automatic" && ruling.kind !== "check") return [];
  if (deed ? deed.kind !== "violence" : stunt?.does !== "hurt") return [];
  return [deed?.npcId, stunt?.target].filter((name): name is string => Boolean(name));
}

const against = (ruling: AttemptRuling, victim: Person): Aim => ({
  ruling: { ...ruling, deed: { kind: "violence", npcId: victim.id } },
});

/** Outside a fight: violence against another hero, who may belong to somebody else. Null when it is aimed at no hero. */
export function aimedAtHero(turn: PrivateAdventureTurn, ruling: AttemptRuling, heroes: readonly Person[]): Aim | null {
  for (const name of victimsNamed(ruling)) {
    const hero = heroes.find((value) => matches(value, name));
    if (!hero) continue;
    const refusal = duelRefusal(getRepositoryDatabase(), turn.campaignId, turn.sessionId, turn.actorId, hero.id);
    if (refusal) return { refusal };
    const aimed = against(ruling, hero) as { ruling: AttemptRuling };
    const { stunt } = aimed.ruling;
    // Heroes are not tracked as disarmed, so wrestling for the weapon throws them back instead.
    return stunt?.does === "disarm" ? { ruling: { ...aimed.ruling, stunt: { ...stunt, does: "push" } } } : aimed;
  }
  return null;
}

/** In a fight: violence against somebody who is not an opponent in it. Null leaves the act to the ordinary rules. */
export function aimedOutsideFight(
  turn: PrivateAdventureTurn,
  ruling: AttemptRuling,
  bystanders: readonly Person[],
  heroes: readonly Person[],
): Aim | null {
  const db = getRepositoryDatabase();
  const { campaignId } = turn;
  const encounter = read.activeEncounterOf(db, campaignId, turn.sessionId);
  const own = encounter?.combatants.find((value) => value.actorId === turn.actorId);
  if (!encounter || !own) return null;
  const fighters = encounter.combatants.map((value) => ({
    ...value,
    npcId: value.kind === "enemy" ? read.npcBehindCombatant(db, campaignId, value.combatantId) : null,
  }));
  const people = [
    ...bystanders,
    ...(ruling.scene?.people ?? []).map(({ name }) => ({ id: refSlug(name), name })),
  ].filter((person) => !fighters.some((value) => value.npcId === person.id));
  for (const name of victimsNamed(ruling)) {
    const fighter =
      fighters.find((value) => [value.combatantId, value.npcId, value.actorId].includes(name)) ??
      (people.some((person) => person.id === name)
        ? undefined
        : fighters.find((value) => refSlug(value.name) === refSlug(name)));
    if (fighter && fighter.combatantId !== own.combatantId)
      return fighter.team === own.team && ruling.deed
        ? { refusal: `${fighter.name} is on your side in this fight. ${KEEPS_ACTION}` }
        : null;
    const hero = heroes.find((value) => matches(value, name));
    if (hero) return { refusal: `${hero.name} is not part of this fight. ${KEEPS_ACTION}` };
    const victim = people.find((person) => matches(person, name));
    if (!victim) continue;
    if (isDuel(db, campaignId, encounter.encounterId))
      return { refusal: `This is between you and another hero, and ${victim.name} stays out of it. ${KEEPS_ACTION}` };
    if (drawnIn(db, encounter.encounterId) >= MAX_DRAWN_IN)
      return { refusal: `Everybody else keeps well away from you by now, ${victim.name} too. ${KEEPS_ACTION}` };
    if (!canFight(campaignId, victim, bystanders))
      return { refusal: `${victim.name} is no match for anybody and gets out of your way. ${KEEPS_ACTION}` };
    return against(ruling, victim);
  }
  return null;
}

function canFight(campaignId: string, victim: Person, known: readonly Person[]): boolean {
  // Somebody the act itself brings in gets the ordinary statistics of their trade.
  if (!known.includes(victim)) return true;
  const db = getRepositoryDatabase();
  try {
    resolveNpcCombatProfile(db, read.gmPrincipalOf(db, campaignId)!, campaignId, victim.id);
    return true;
  } catch (error) {
    if (error instanceof NpcCombatProfileError) return false;
    throw error;
  }
}
