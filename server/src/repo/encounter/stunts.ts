/**
 * Tricks in a fight: what an improvised act does to an opponent when its roll is won. A ruling only names the trick
 * and its target. The server decides whether it can be tried from here, and what it does lands in the same combat
 * command that ends the hero's turn.
 */
import type DatabaseDriver from "better-sqlite3";
import type { AttemptStunt } from "@velvet/contracts";
import { gridDistanceFeet } from "../../map/geometry.js";
import { pointKey, type MapPoint } from "../../map/types.js";
import type { MonsterAttackStep } from "../../rulesets/dnd5e/monsters.js";
import { MELEE_REACH_FEET, movementLeft, planMovement, readBattlefield, type Battlefield } from "./combatReach.js";
import { monsterAttackSequence } from "./monsterTurnPlanner.js";

export type StuntKind = AttemptStunt["does"];
/** A trick aimed at one combatant. */
export type Stunt = Omit<AttemptStunt, "target"> & {
  targetId: string;
  /** Too far off for it: the hero only runs toward them, which takes the whole turn. */
  run?: boolean | undefined;
};
export type StuntResult = {
  targetId: string;
  does: StuntKind;
  /** False when the hero went down on the way there, or only ran toward the target. */
  landed: boolean;
  /** The hero was struck down on the way. */
  fell?: boolean;
  damage?: number;
  /** The target was brought to zero. */
  felled?: boolean;
  pushedFeet?: number;
};

/** How far sand, a net or a shout carries. */
const STUNT_RANGE_FEET = 30;
/** How near the hero has to be. They step to where it can be done, as far as their movement goes. */
export const stuntReach = (touch: boolean) => (touch ? MELEE_REACH_FEET : STUNT_RANGE_FEET);
const PUSH_FEET = 10;
/** What a trick leaves the target with, through its next turn. */
export const STUNT_CONDITIONS: Partial<Record<StuntKind, string>> = {
  trip: "prone",
  blind: "blinded",
  entangle: "restrained",
  frighten: "frightened",
};
/** The last round in which a trick still tells: the target always has a turn under it, and so do its foes. */
export const stuntExpiry = (round: number) => round + 1;
export const stuntDice = (heavy: boolean) => (heavy ? { count: 2, sides: 10 } : { count: 1, sides: 6 });

const HELD_WEAPON =
  /\b(?:\w*sword|scimitar|rapier|dagger|knife|\w*blade|\w*axe|mace|\w*club|\w*hammer|maul|flail|morningstar|spear|javelin|trident|pike|halberd|glaive|lance|whip|sickle|scythe|\w*staff|\w*bow|sling|pick|weapon)(?: attack)?$/iu;
const isHeld = (step: MonsterAttackStep) => HELD_WEAPON.test(step.label);

const tricksPlayed = (db: DatabaseDriver.Database, encounterId: string, targetId: string, does: StuntKind) =>
  db
    .prepare(
      `SELECT json_extract(canonical_request_json,'$.stunt.untilRound') untilRound FROM combat_commands_v27
      WHERE encounter_id=? AND json_extract(canonical_request_json,'$.stunt.targetId')=?
        AND json_extract(canonical_request_json,'$.stunt.does')=?`,
    )
    .all(encounterId, targetId, does) as { untilRound: number }[];

/** Nobody falls for the same trick as easily twice. */
export const knowsTrick = (db: DatabaseDriver.Database, encounterId: string, targetId: string, does: StuntKind) =>
  tricksPlayed(db, encounterId, targetId, does).length > 0;

export function isDisarmed(db: DatabaseDriver.Database, encounterId: string, combatantId: string): boolean {
  const { round } = db.prepare("SELECT round_number round FROM encounter WHERE encounter_id=?").get(encounterId) as {
    round: number;
  };
  return tricksPlayed(db, encounterId, combatantId, "disarm").some((played) => played.untilRound >= round);
}

/** The attacks left to somebody: bare hands while their weapon lies on the ground. */
export function attacksInHand(
  db: DatabaseDriver.Database,
  encounterId: string,
  combatantId: string,
  sequence: readonly MonsterAttackStep[],
): readonly MonsterAttackStep[] {
  const armed = sequence.find(isHeld);
  if (!armed || !isDisarmed(db, encounterId, combatantId)) return sequence;
  const natural = sequence.filter((step) => !isHeld(step));
  return natural.length
    ? natural
    : [{ ...armed, damageDie: { count: 1, sides: 4 }, damageModifier: 0, damageType: "bludgeoning" }];
}

export const holdsWeapon = (db: DatabaseDriver.Database, encounterId: string, combatantId: string) =>
  monsterAttackSequence(db, encounterId, combatantId).some(isHeld) && !isDisarmed(db, encounterId, combatantId);

/** The way a run takes the hero toward somebody out of reach; null when no step brings them closer. */
export const runToward = (
  db: DatabaseDriver.Database,
  field: Battlefield,
  actingId: string,
  targetId: string,
  touch: boolean,
) =>
  planMovement(field, actingId).approach(
    targetId,
    stuntReach(touch),
    movementLeft(db, field.encounterId, actingId, true),
  );

/** What the hero could try on one opponent this turn. Null distances mean the ground is unknown and nobody is held to it. */
export interface StuntPosition {
  canTouch: boolean;
  canThrowAt: boolean;
  /** Whether running brings the hero any closer. */
  canRun: boolean;
  armed: boolean;
}
export function stuntPosition(
  db: DatabaseDriver.Database,
  campaignId: string,
  encounterId: string,
  actingId: string,
  target: { combatantId: string; isStatBlock: boolean },
): StuntPosition {
  const field = readBattlefield(db, campaignId, encounterId);
  const armed = target.isStatBlock && holdsWeapon(db, encounterId, target.combatantId);
  if (!field) return { canTouch: true, canThrowAt: true, canRun: false, armed };
  const ground = planMovement(field, actingId);
  const budget = movementLeft(db, encounterId, actingId);
  const reaches = (touch: boolean) => ground.strike(target.combatantId, stuntReach(touch), budget) !== null;
  const canRun = runToward(db, field, actingId, target.combatantId, true) !== null;
  return { canTouch: reaches(true), canThrowAt: reaches(false), canRun, armed };
}

/** Where somebody ends up when thrown back in a straight line: as far as the way behind them is free. */
export function pushedTo(field: Battlefield, fromId: string, targetId: string): { to: MapPoint; feet: number } {
  const from = field.fighters.get(fromId)!;
  const target = field.fighters.get(targetId)!;
  const [dx, dy] = [Math.sign(target.x - from.x), Math.sign(target.y - from.y)];
  const taken = new Set([...field.fighters.values()].filter((value) => value.id !== targetId).map(pointKey));
  const free = (point: MapPoint) => {
    const tile = field.tiles.get(pointKey(point));
    return Boolean(tile && !tile.blocksMovement && !taken.has(pointKey(point)));
  };
  let to: MapPoint = { x: target.x, y: target.y };
  while (gridDistanceFeet(target, to) < PUSH_FEET && (dx || dy)) {
    const next = { x: to.x + dx, y: to.y + dy };
    if (!free(next) || (dx && dy && !free({ x: next.x, y: to.y }) && !free({ x: to.x, y: next.y }))) break;
    to = next;
  }
  return { to, feet: gridDistanceFeet(target, to) };
}
