/**
 * Distance rules for D&D fights the server referees by itself: who can be struck from where, how far a
 * combatant gets this turn, and the move that brings them there. Assisted campaigns and fights without
 * a complete map have no battlefield, and every caller then leaves distance unenforced as before.
 */
import type DatabaseDriver from "better-sqlite3";
import { gridDistanceFeet, hasLineOfSight, lineOfEffectBetween } from "../../map/geometry.js";
import { pointKey, type MapPoint, type MapTile } from "../../map/types.js";
import type { Clock, IdGenerator, RandomNumberGenerator } from "../../runtime.js";
import { isDndCombat, readCombatTurnEconomy } from "./actionPlanners/turnEconomy.js";
import { conditionsFor, movementDenialConditions, removeCombatCondition } from "./combatConditionRuntime.js";
import { EncounterConflictError } from "./encounterErrors.js";
import { isAutonomousCampaign } from "./enemyTactics.js";
import { resolveOpportunityAttacks } from "./opportunityAttackRuntime.js";

const FEET_PER_CELL = 5;
export const MELEE_REACH_FEET = 5;

type Fighter = MapPoint & { id: string; team: string; status: string };
export type Battlefield = Readonly<{
  encounterId: string;
  mapId: string;
  tiles: ReadonlyMap<string, MapTile>;
  fighters: ReadonlyMap<string, Fighter>;
}>;
type Step = MapPoint & { feet: number; from: string | null };
type Routes = ReadonlyMap<string, Step>;

/** Where a strike or an approach ends, and what getting there costs. */
export type CombatMove = Readonly<{ to: MapPoint; feet: number }>;

export function readBattlefield(db: DatabaseDriver.Database, campaignId: string, encounterId: string) {
  if (!isAutonomousCampaign(db, campaignId) || !isDndCombat(db, campaignId)) return null;
  const map = db
    .prepare("SELECT map_id,tiles_json FROM tactical_maps_v58 WHERE encounter_id=? AND mode='combat' AND active=1")
    .get(encounterId) as { map_id: string; tiles_json: string } | undefined;
  if (!map) return null;
  const rows = db
    .prepare(
      `SELECT combatant.combatant_id id,combatant.team,combatant.status,token.x,token.y,token.width,token.height
      FROM combatant LEFT JOIN tactical_map_tokens_v58 token
        ON token.combatant_id=combatant.combatant_id AND token.map_id=?
      WHERE combatant.encounter_id=? ORDER BY combatant.combatant_id`,
    )
    .all(map.map_id, encounterId) as Array<
    Fighter & { x: number | null; y: number | null; width: number | null; height: number | null }
  >;
  // Without every token there is no proof of who stands where, so nobody is held to it.
  if (rows.some((row) => row.x === null || row.width !== 1 || row.height !== 1)) return null;
  const tiles = JSON.parse(map.tiles_json) as MapTile[];
  const field: Battlefield = {
    encounterId,
    mapId: map.map_id,
    tiles: new Map(tiles.map((tile) => [pointKey(tile.position), tile])),
    fighters: new Map(rows.map(({ id, team, status, x, y }) => [id, { id, team, status, x, y }])),
  };
  return field;
}

/** Movement still open to the combatant whose turn it is; `dash` counts a second allowance. */
export function movementLeft(
  db: DatabaseDriver.Database,
  encounterId: string,
  combatantId: string,
  dash = false,
): number {
  const economy = readCombatTurnEconomy(db, encounterId);
  if (!economy || economy.combatantId !== combatantId) return 0;
  const conditions = conditionsFor(db, encounterId, combatantId, economy.round);
  // Who frightened them is private, so a frightened combatant goes nowhere near anybody.
  if (conditions.has("frightened") || [...movementDenialConditions].some((value) => conditions.has(value))) return 0;
  const total = economy.movement.remainingFeet + (dash ? economy.movement.allowanceFeet : 0);
  return Math.max(0, total - (conditions.has("prone") ? standingCost(economy.movement.allowanceFeet) : 0));
}

/** SRD 5.1: getting up from prone costs half your speed. */
const standingCost = (allowanceFeet: number) => Math.floor(allowanceFeet / 2);

/** Gets a prone combatant back on their feet when their movement allows it. */
export function standUpInTransaction(db: DatabaseDriver.Database, encounterId: string, combatantId: string): boolean {
  const economy = readCombatTurnEconomy(db, encounterId);
  if (!economy || economy.combatantId !== combatantId) return false;
  const conditions = conditionsFor(db, encounterId, combatantId, economy.round);
  const cost = standingCost(economy.movement.allowanceFeet);
  if (!conditions.has("prone") || cost < 1 || economy.movement.remainingFeet < cost) return false;
  if ([...movementDenialConditions].some((value) => conditions.has(value))) return false;
  db.prepare(
    `UPDATE combat_turn_economy_v60 SET movement_used_feet=movement_used_feet+?
    WHERE encounter_id=? AND combatant_id=? AND ended_at IS NULL`,
  ).run(cost, encounterId, combatantId);
  removeCombatCondition(db, encounterId, combatantId, "prone");
  return true;
}

const occupants = (field: Battlefield, exceptId: string) =>
  [...field.fighters.values()].filter((value) => value.id !== exceptId);

/** Cheapest way to every cell. Opponents still standing bar the way; `ignoringFighters` sees only terrain. */
function routesFrom(field: Battlefield, moverId: string, ignoringFighters = false): Routes {
  const mover = field.fighters.get(moverId)!;
  const barred = new Set(
    ignoringFighters
      ? []
      : occupants(field, moverId)
          .filter((value) => value.team !== mover.team && value.status === "active")
          .map(pointKey),
  );
  const cellCost = (point: MapPoint): number | null => {
    const tile = field.tiles.get(pointKey(point));
    if (!tile || tile.blocksMovement || barred.has(pointKey(point))) return null;
    return Math.max(1, tile.movementCost * (tile.difficult ? 2 : 1)) * FEET_PER_CELL;
  };
  const routes = new Map<string, Step>([[pointKey(mover), { x: mover.x, y: mover.y, feet: 0, from: null }]]);
  // Costs are small multiples of five feet, so buckets keep the frontier in order.
  const buckets: MapPoint[][] = [[{ x: mover.x, y: mover.y }]];
  for (let index = 0; index < buckets.length; index += 1) {
    for (const point of buckets[index] ?? []) {
      const key = pointKey(point);
      if (routes.get(key)!.feet !== index * FEET_PER_CELL) continue;
      for (let dy = -1; dy <= 1; dy += 1)
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue;
          const next = { x: point.x + dx, y: point.y + dy };
          const cost = cellCost(next);
          if (cost === null) continue;
          if (
            dx &&
            dy &&
            (cellCost({ x: next.x, y: point.y }) === null || cellCost({ x: point.x, y: next.y }) === null)
          )
            continue;
          const feet = index * FEET_PER_CELL + cost;
          if (feet >= (routes.get(pointKey(next))?.feet ?? Infinity)) continue;
          routes.set(pointKey(next), { ...next, feet, from: key });
          (buckets[feet / FEET_PER_CELL] ??= []).push(next);
        }
    }
  }
  return routes;
}

const reaches = (field: Battlefield, from: MapPoint, target: MapPoint, reachFeet: number): boolean =>
  gridDistanceFeet(from, target) <= reachFeet && lineOfEffectBetween(from, target, field.tiles).cover !== "full";

/** Plans moves for one combatant over one battlefield, reading the ground once. */
export function planMovement(field: Battlefield, moverId: string) {
  const mover = field.fighters.get(moverId)!;
  const routes = routesFrom(field, moverId);
  const taken = new Set(occupants(field, moverId).map(pointKey));
  const cells = [...routes.values()]
    .filter((cell) => !taken.has(pointKey(cell)))
    .sort((a, b) => a.feet - b.feet || a.y - b.y || a.x - b.x);
  let terrain: Routes | undefined;
  /** Walls that seal two fighters apart are the map's fault, never a reason to stall the fight. */
  const sealedOff = (target: MapPoint, reachFeet: number) => {
    terrain ??= routesFrom(field, moverId, true);
    return ![...terrain.values()].some((cell) => reaches(field, cell, target, reachFeet));
  };
  const hostileBeside = (point: MapPoint) =>
    occupants(field, moverId).filter(
      (value) => value.team !== mover.team && value.status === "active" && gridDistanceFeet(point, value) <= 5,
    );
  const toward = (step: Step, budgetFeet: number): Step => {
    let cell = step;
    while (cell.from !== null && (cell.feet > budgetFeet || taken.has(pointKey(cell)))) cell = routes.get(cell.from)!;
    return cell;
  };
  return {
    distanceFeet: (targetId: string) => gridDistanceFeet(mover, field.fighters.get(targetId)!),
    /** The cheapest place to strike the target from, or null when it lies beyond this turn's movement. */
    strike(targetId: string, reachFeet: number, budgetFeet: number): CombatMove | null {
      const target = field.fighters.get(targetId)!;
      const cell = cells.find((value) => value.feet <= budgetFeet && reaches(field, value, target, reachFeet));
      if (cell) return { to: { x: cell.x, y: cell.y }, feet: cell.feet };
      return sealedOff(target, reachFeet) ? { to: { x: mover.x, y: mover.y }, feet: 0 } : null;
    },
    /** As far toward the target as the budget allows, or null when no step brings it closer. */
    approach(targetId: string, reachFeet: number, budgetFeet: number): CombatMove | null {
      const target = field.fighters.get(targetId)!;
      const goal = cells.find((value) => reaches(field, value, target, reachFeet));
      const cell = goal
        ? toward(goal, budgetFeet)
        : cells
            .filter((value) => value.feet <= budgetFeet)
            .sort((a, b) => gridDistanceFeet(a, target) - gridDistanceFeet(b, target) || a.feet - b.feet)[0]!;
      if (cell.feet === 0 || (!goal && gridDistanceFeet(cell, target) >= gridDistanceFeet(mover, target))) return null;
      return { to: { x: cell.x, y: cell.y }, feet: cell.feet };
    },
    /** True when going there turns one's back on an opponent already within arm's length. */
    provokes: (move: CombatMove) => {
      const beside = new Set(hostileBeside(move.to).map((value) => value.id));
      return hostileBeside(mover).some((value) => !beside.has(value.id));
    },
  };
}

export type MovementEvidence = Readonly<{
  combatantId: string;
  from: MapPoint;
  to: MapPoint;
  feet: number;
  reactions: readonly unknown[];
  /** The mover went down on the way. */
  fell: boolean;
}>;

/**
 * Moves the combatant whose turn it is, inside the caller's combat command: spends movement, moves the
 * token, and lets whoever they turned from strike. The caller's own revision covers the change.
 */
export function moveCombatantInTransaction(
  db: DatabaseDriver.Database,
  deps: { clock: Clock; ids: IdGenerator; rng: RandomNumberGenerator },
  field: Battlefield,
  input: {
    campaignId: string;
    round: number;
    combatantId: string;
    actorId: string | null;
    move: CombatMove;
    at: string;
    command: { commandId: string; revision: number };
  },
): MovementEvidence | null {
  const { campaignId, round, combatantId, actorId, move, at } = input;
  const { encounterId, mapId } = field;
  const token = field.fighters.get(combatantId)!;
  const from = { x: token.x, y: token.y };
  if (move.feet === 0) return null;
  standUpInTransaction(db, encounterId, combatantId);
  const spent = db
    .prepare(
      `UPDATE combat_turn_economy_v60 SET movement_used_feet=movement_used_feet+?
      WHERE encounter_id=? AND combatant_id=? AND ended_at IS NULL AND movement_allowance_feet-movement_used_feet>=?`,
    )
    .run(move.feet, encounterId, combatantId, move.feet);
  if (spent.changes !== 1) throw new EncounterConflictError("not enough movement remains to get there");
  db.prepare(
    "UPDATE tactical_map_tokens_v58 SET x=?,y=?,state_revision=state_revision+1 WHERE map_id=? AND combatant_id=?",
  ).run(move.to.x, move.to.y, mapId, combatantId);
  db.prepare("UPDATE tactical_maps_v58 SET token_revision=token_revision+1 WHERE map_id=?").run(mapId);
  const disengaged = Boolean(
    db
      .prepare("SELECT 1 FROM combat_disengagement_v63 WHERE encounter_id=? AND combatant_id=? AND round_number=?")
      .get(encounterId, combatantId, round),
  );
  const transitionId = deps.ids.nextId();
  db.prepare(
    `INSERT INTO combat_movement_transitions_v63(transition_id,encounter_id,combatant_id,round_number,from_x,from_y,
      to_x,to_y,disengaged,movement_key,occurred_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    transitionId,
    encounterId,
    combatantId,
    round,
    from.x,
    from.y,
    move.to.x,
    move.to.y,
    disengaged ? 1 : 0,
    `turn-move:${transitionId}`.slice(0, 128),
    at,
  );
  const reactions = resolveOpportunityAttacks(db, deps, {
    encounterId,
    campaignId,
    round,
    movingCombatantId: combatantId,
    from,
    to: move.to,
    transitionId,
    disengaged,
    occurredAt: at,
    command: input.command,
  });
  db.prepare("UPDATE combat_movement_transitions_v63 SET reaction_results_json=? WHERE transition_id=?").run(
    JSON.stringify(reactions),
    transitionId,
  );
  const { status } = db
    .prepare("SELECT status FROM combatant WHERE encounter_id=? AND combatant_id=?")
    .get(encounterId, combatantId) as { status: string };
  if (actorId) {
    const explore = db.prepare(
      "INSERT OR IGNORE INTO tactical_map_exploration_v58(map_id,actor_id,x,y,explored_at) VALUES(?,?,?,?,?)",
    );
    for (const tile of field.tiles.values())
      if (gridDistanceFeet(move.to, tile.position) <= 30 && hasLineOfSight(move.to, tile.position, field.tiles))
        explore.run(mapId, actorId, tile.position.x, tile.position.y, at);
  }
  return { combatantId, from, to: move.to, feet: move.feet, reactions, fell: status !== "active" };
}

/** Doubles the movement the acting combatant may still use this turn. */
export function extendMovementByDash(db: DatabaseDriver.Database, encounterId: string, combatantId: string): void {
  const economy = readCombatTurnEconomy(db, encounterId);
  if (!economy || economy.combatantId !== combatantId)
    throw new EncounterConflictError("dash requires the current turn economy");
  const { allowanceFeet } = economy.movement;
  const extended = db
    .prepare(
      `UPDATE combat_turn_economy_v60 SET movement_allowance_feet=movement_allowance_feet+?
      WHERE encounter_id=? AND combatant_id=? AND ended_at IS NULL AND movement_allowance_feet=?`,
    )
    .run(allowanceFeet, encounterId, combatantId, allowanceFeet);
  if (extended.changes !== 1) throw new EncounterConflictError("dash allowance changed before commit");
}
