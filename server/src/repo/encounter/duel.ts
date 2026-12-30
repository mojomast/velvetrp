/** Fights between heroes. Where the AI runs the game one goes to the knock-out: whoever is down stays down, and lives. */
import type DatabaseDriver from "better-sqlite3";
import { isAutonomousCampaign } from "./enemyTactics.js";

/** Heroes on both sides and nobody else. */
export const heroesOnly = (combatants: readonly { actorId: string | null; team: string }[]): boolean =>
  combatants.every((value) => value.actorId) && new Set(combatants.map((value) => value.team)).size > 1;

export const isDuel = (db: DatabaseDriver.Database, campaignId: string, encounterId: string): boolean =>
  isAutonomousCampaign(db, campaignId) &&
  heroesOnly(
    db.prepare("SELECT actor_id actorId,team FROM combatant WHERE encounter_id=?").all(encounterId) as {
      actorId: string | null;
      team: string;
    }[],
  );
