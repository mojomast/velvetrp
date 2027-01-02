/**
 * How somebody who joined gets a hero: they take one that nobody plays, or bring one they made. It is only for a
 * player who has none in this room yet, and never takes a hero from anybody.
 */
import type DatabaseDriver from "better-sqlite3";
import type { RoomSeats, TakeSeatRequest } from "@velvet/contracts";
import { activeEncounterOf } from "../autopilotReadRepo.js";
import { placeFinalizedActorAtCampaignStartV51 } from "../grantSettlementRepo.js";

const MAX_HEROES = 12;

export class SeatUnavailableError extends Error {}
export class SeatTakenError extends Error {}

interface Hero {
  actorId: string;
  name: string;
  about: string;
  controller: string;
  role: string;
  /** Had a turn anywhere in this campaign, not only in this room. */
  played: number;
  /** Whoever runs the game wrote private notes for this hero, which its new player would be able to read. */
  noted: number;
}

const roleOf = (db: DatabaseDriver.Database, principalId: string, campaignId: string, sessionId: string) =>
  (
    db
      .prepare(
        `SELECT member.role FROM campaign_memberships member JOIN campaign_sessions room USING(campaign_id)
        WHERE member.campaign_id=? AND member.principal_id=? AND room.session_id=?`,
      )
      .get(campaignId, principalId, sessionId) as { role: string } | undefined
  )?.role;

const heroesOf = (db: DatabaseDriver.Database, campaignId: string, sessionId: string): Hero[] =>
  db
    .prepare(
      `SELECT actor.id actorId,persona.name name,persona.archetype about,control.controller_principal_id controller,
        COALESCE(member.role,'') role,EXISTS(SELECT 1 FROM adventure_turns turn WHERE turn.campaign_id=actor.campaign_id
          AND turn.actor_id=actor.id) played,length(trim(COALESCE(control.private_notes,'')))>0 noted
      FROM session_characters seat
      JOIN campaign_characters hero ON hero.campaign_id=? AND hero.character_id=seat.character_id
      JOIN campaign_actors actor ON actor.campaign_id=hero.campaign_id AND actor.campaign_character_id=hero.id
      JOIN characters persona ON persona.id=seat.character_id
      JOIN campaign_actor_private_state control ON control.campaign_id=actor.campaign_id AND control.actor_id=actor.id
      LEFT JOIN campaign_memberships member ON member.campaign_id=actor.campaign_id
        AND member.principal_id=control.controller_principal_id
      WHERE seat.session_id=? AND actor.kind='player-character' AND actor.control='principal' ORDER BY seat.position`,
    )
    .all(campaignId, sessionId) as Hero[];

/**
 * The heroes nobody plays: they stand under whoever runs the game, have never had a turn in this campaign, and carry
 * no private notes, since the new player would read both. Whoever runs the game always keeps one hero, the one they
 * have played, or else the first.
 */
function freeHeroes(heroes: readonly Hero[]): Hero[] {
  const kept = new Map<string, string>();
  for (const hero of [...heroes].sort((a, b) => b.played - a.played))
    if (!kept.has(hero.controller)) kept.set(hero.controller, hero.actorId);
  return heroes.filter(
    (hero) =>
      (hero.role === "owner" || hero.role === "gm") &&
      !hero.played &&
      !hero.noted &&
      kept.get(hero.controller) !== hero.actorId,
  );
}

/** Null for everybody but a member of this campaign. */
export function roomSeats(
  db: DatabaseDriver.Database,
  principalId: string,
  campaignId: string,
  sessionId: string,
): RoomSeats | null {
  const role = roleOf(db, principalId, campaignId, sessionId);
  if (!role) return null;
  const heroes = heroesOf(db, campaignId, sessionId);
  const choosing = role === "player" && !heroes.some((hero) => hero.controller === principalId);
  return {
    choosing,
    heroes: choosing ? freeHeroes(heroes).map(({ actorId, name, about }) => ({ actorId, name, about })) : [],
    room: choosing && heroes.length < MAX_HEROES,
    fighting: choosing && activeEncounterOf(db, campaignId, sessionId) !== null,
  };
}

/** Runs inside the caller's immediate transaction, so that two people cannot take the same hero. */
export function takeSeatInTransaction(
  db: DatabaseDriver.Database,
  principalId: string,
  campaignId: string,
  sessionId: string,
  input: TakeSeatRequest,
  at: string,
): { actorId: string } {
  const seats = roomSeats(db, principalId, campaignId, sessionId);
  if (!seats) throw new SeatUnavailableError();
  const heroes = heroesOf(db, campaignId, sessionId);
  // Asking again after a lost answer finds the hero already there.
  const own = heroes.filter((hero) => hero.controller === principalId);
  if ("actorId" in input && own.some((hero) => hero.actorId === input.actorId)) return { actorId: input.actorId };
  if (!seats.choosing) throw new SeatUnavailableError();
  const room = db.prepare("SELECT state,stopped_at stopped FROM sessions WHERE id=?").get(sessionId) as {
    state: string;
    stopped: string | null;
  };
  if (seats.fighting || room.state !== "active" || room.stopped !== null) throw new SeatTakenError();

  if ("actorId" in input) {
    // The same answer for a hero who does not exist, so that ids cannot be tried out.
    if (!seats.heroes.some((hero) => hero.actorId === input.actorId)) throw new SeatTakenError();
    db.prepare(
      "UPDATE campaign_actor_private_state SET controller_principal_id=? WHERE campaign_id=? AND actor_id=?",
    ).run(principalId, campaignId, input.actorId);
    return { actorId: input.actorId };
  }

  const made = db
    .prepare(
      `SELECT actor.id actorId,hero.character_id characterId FROM campaign_characters hero
      JOIN campaign_actors actor ON actor.campaign_id=hero.campaign_id AND actor.campaign_character_id=hero.id
      JOIN campaign_actor_private_state control ON control.campaign_id=actor.campaign_id AND control.actor_id=actor.id
      WHERE hero.campaign_id=? AND hero.id=? AND control.controller_principal_id=?
        AND actor.kind='player-character' AND actor.control='principal'`,
    )
    .get(campaignId, input.campaignCharacterId, principalId) as { actorId: string; characterId: string } | undefined;
  if (!made) throw new SeatUnavailableError();
  const elsewhere = db
    .prepare("SELECT 1 FROM campaign_actor_locations_v28 WHERE campaign_id=? AND actor_id=? AND session_id<>?")
    .get(campaignId, made.actorId, sessionId);
  const { taken } = db.prepare("SELECT count(*) taken FROM session_characters WHERE session_id=?").get(sessionId) as {
    taken: number;
  };
  if (elsewhere || taken >= MAX_HEROES) throw new SeatTakenError();
  db.prepare("INSERT INTO session_characters(session_id,character_id,position) VALUES(?,?,?)").run(
    sessionId,
    made.characterId,
    taken,
  );
  const placed = db
    .prepare("SELECT 1 FROM campaign_actor_locations_v28 WHERE campaign_id=? AND actor_id=?")
    .get(campaignId, made.actorId);
  if (!placed) placeFinalizedActorAtCampaignStartV51(db, { campaignId, actorId: made.actorId, occurredAt: at });
  return { actorId: made.actorId };
}

/** Whether this is a hero in this room whom the person plays themselves; running the game is not enough. */
export const playsHere = (
  db: DatabaseDriver.Database,
  principalId: string,
  campaignId: string,
  sessionId: string,
  actorId: string,
): boolean => {
  const role = roleOf(db, principalId, campaignId, sessionId);
  return (
    role !== undefined &&
    role !== "observer" &&
    heroesOf(db, campaignId, sessionId).some((hero) => hero.actorId === actorId && hero.controller === principalId)
  );
};
