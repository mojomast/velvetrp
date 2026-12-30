/**
 * Trouble a hero carries into a fight: the lasting conditions the story gave them. They are read from the public
 * facts whenever a roll or a turn needs them and never copied into the fight, so a cure works at once.
 */
import type DatabaseDriver from "better-sqlite3";
import type { ActorCondition } from "@velvet/contracts";
import { actorConditions } from "../worldState/actorCondition.js";
import { conditionsFor } from "./combatConditionRuntime.js";
import { isAutonomousCampaign } from "./enemyTactics.js";

/** Stat blocks have none, and an assisted campaign leaves them to its game master. */
export const storyWounds = (
  db: DatabaseDriver.Database,
  campaignId: string,
  actorId: string | null,
): readonly ActorCondition[] =>
  actorId && isAutonomousCampaign(db, campaignId) ? actorConditions(db, campaignId, actorId) : [];

/** Everything but a bad leg makes it harder to land a blow. */
export const woundsHamperAttack = (db: DatabaseDriver.Database, campaignId: string, actorId: string | null): boolean =>
  storyWounds(db, campaignId, actorId).some((condition) => condition !== "injured-leg");

/** What somebody being struck suffers from. A hero who lost their sight in the story cannot see the blow coming either. */
export function conditionsWhenStruck(
  db: DatabaseDriver.Database,
  campaignId: string,
  encounterId: string,
  target: { combatant_id: string; actor_id: string | null },
  round: number,
): Set<string> {
  const conditions = conditionsFor(db, encounterId, target.combatant_id, round);
  if (storyWounds(db, campaignId, target.actor_id).includes("blinded")) conditions.add("blinded");
  return conditions;
}

const FEET_PER_CELL = 5;
/** A bad leg halves how far a hero gets, in whole squares. */
export const limpingFeet = (
  db: DatabaseDriver.Database,
  campaignId: string,
  actorId: string | null,
  feet: number,
): number =>
  storyWounds(db, campaignId, actorId).includes("injured-leg")
    ? Math.floor(feet / 2 / FEET_PER_CELL) * FEET_PER_CELL
    : feet;
