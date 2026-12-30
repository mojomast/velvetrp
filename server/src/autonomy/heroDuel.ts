/** Playing out a fight between heroes on autopilot: when it is over, and what it leaves behind. */
import type { WorldEffect } from "@velvet/contracts";
import type { Repository } from "../repo/index.js";
import { getM15ActorRevision } from "../repo/actorResource/m15Protocol.js";
import * as read from "../repo/autopilotReadRepo.js";
import { heroesOnly } from "../repo/encounter/duel.js";
import { getRepositoryDatabase } from "../repo/repoContext.js";
import { duelMemory } from "../repo/worldState/heroDuels.js";

/** How long somebody knocked out by a friend lies there. */
const OUT_COLD_MINUTES = 60;

const sides = (combatants: readonly read.AutopilotCombatant[]) => ({
  attackers: combatants.filter((value) => value.team === "allies"),
  attacked: combatants.filter((value) => value.team === "enemies"),
});
const beaten = (side: readonly read.AutopilotCombatant[]) => !side.some((value) => value.status === "active");

/** Nobody strikes a hero who is already down, so a duel ends with the first side to have nobody standing. */
export function duelIsOver(combatants: readonly read.AutopilotCombatant[]): boolean {
  if (!heroesOnly(combatants)) return false;
  const { attackers, attacked } = sides(combatants);
  return beaten(attackers) || beaten(attacked);
}

const knockedOut = (combatants: readonly read.AutopilotCombatant[]) =>
  combatants.filter((value) => value.hitPoints === 0 && value.status !== "fled");

/** How a finished duel is told; null for any other fight. */
export function duelEnding(combatants: readonly read.AutopilotCombatant[]): { line: string; fell: string[] } | null {
  if (!heroesOnly(combatants)) return null;
  const fell = knockedOut(combatants).map((value) => value.name);
  return {
    line: fell.length
      ? `${fell.join(" and ")} ${fell.length > 1 ? "are" : "is"} knocked out, and the fight is over. Nobody is in danger of dying.`
      : "The fight between the heroes is over.",
    fell,
  };
}

/** Heroes who went down and live wake with one hit point, tended by whoever is left standing. */
export function bringRound(
  repository: Repository,
  gm: string,
  { campaignId, encounterId }: { campaignId: string; encounterId: string },
  fallen: readonly read.AutopilotCombatant[],
): void {
  const db = getRepositoryDatabase();
  for (const { actorId, status } of fallen) {
    if (!actorId || status === "dead" || read.healthOf(db, campaignId, actorId) !== 0) continue;
    repository.mutateActorResource(gm, {
      type: "set_actor_resource",
      campaignId,
      actorId,
      resourceId: "health",
      current: 1,
      expectedRevision: getM15ActorRevision(db, campaignId, actorId),
      idempotencyKey: `autopilot-recover:${encounterId}:${actorId}`.slice(0, 128),
    });
  }
}

/** Brings the fallen round and lets the attacked remember it. False when this was no duel. */
export function settleDuel(
  repository: Repository,
  gm: string,
  fight: { campaignId: string; sessionId: string; encounterId: string; idempotencyKey: string },
  combatants: readonly read.AutopilotCombatant[],
): boolean {
  if (!heroesOnly(combatants)) return false;
  const { campaignId, sessionId, encounterId, idempotencyKey } = fight;
  const fallen = knockedOut(combatants);
  bringRound(repository, gm, fight, fallen);
  const { attackers, attacked } = sides(combatants);
  const down = (hero: read.AutopilotCombatant) => fallen.includes(hero);
  const memories = attacked.flatMap((victim) =>
    attackers.map((attacker) =>
      duelMemory(
        { id: attacker.actorId!, name: attacker.name },
        { id: victim.actorId!, name: victim.name },
        down(victim) ? "won" : down(attacker) ? "lost" : "broken-off",
      ),
    ),
  );
  const effects: WorldEffect[] = [
    ...(fallen.length ? [{ kind: "time.advance" as const, minutes: OUT_COLD_MINUTES }] : []),
    ...memories,
  ];
  repository.applyWorldEffects(gm, {
    campaignId,
    sessionId,
    actorId: null,
    origin: "combat",
    sourceId: encounterId,
    idempotencyKey,
    effects: effects.slice(0, 6),
  });
  return true;
}
