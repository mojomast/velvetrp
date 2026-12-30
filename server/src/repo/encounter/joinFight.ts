/**
 * People who come into a fight that is already on, or are out of it before it ends: bystanders a hero lashes out at,
 * somebody the heroes have to protect, and an opponent who was overpowered or driven off.
 */
import type DatabaseDriver from "better-sqlite3";
import { gridDistanceFeet } from "../../map/geometry.js";
import { pointKey, type MapPoint, type MapTile } from "../../map/types.js";
import {
  advanceRevision,
  canonical,
  id,
  now,
  protocol,
  receipt,
  recordStateEvent,
  type EncounterDependencies,
} from "./actionExecution/shared.js";
import { MELEE_REACH_FEET, movementLeft, planMovement, readBattlefield, type Battlefield } from "./combatReach.js";
import { EncounterConflictError } from "./encounterErrors.js";
import { enlistNpcInTransaction } from "./followersInFight.js";

/** More than this and every tavern brawl would be a war. */
export const MAX_DRAWN_IN = 3;
const JOINED = "join_bystander";
const SHELTERED = "shelter_bystander";
/** Near enough to be reached, not yet at anybody's throat. */
const STANDS_OFF_FEET = 10;

export const drawnIn = (db: DatabaseDriver.Database, encounterId: string): number =>
  (
    db
      .prepare(
        `SELECT count(*) count FROM combat_commands_v27
        WHERE encounter_id=? AND json_extract(canonical_request_json,'$.type')=?`,
      )
      .get(encounterId, JOINED) as { count: number }
  ).count;

/** The free square nearest to a few steps from the hero, from which the hero can get at them this turn. */
function standingRoom(
  tiles: Iterable<MapTile>,
  taken: ReadonlySet<string>,
  hero: MapPoint,
  reachable: (point: MapPoint) => boolean,
): MapPoint | null {
  const offset = (point: MapPoint) => Math.abs(gridDistanceFeet(hero, point) - STANDS_OFF_FEET);
  const free = [...tiles]
    .filter((tile) => !tile.blocksMovement && !taken.has(pointKey(tile.position)))
    .map((tile) => tile.position)
    .sort((a, b) => offset(a) - offset(b) || a.y - b.y || a.x - b.x);
  return free.find(reachable) ?? free[0] ?? null;
}

type Side = "allies" | "enemies";

function placeToken(
  db: DatabaseDriver.Database,
  encounterId: string,
  hero: string,
  joining: { combatantId: string; name: string; team: Side },
  /** The ground as it was before they stepped in; null when nobody is held to it. */
  field: Battlefield | null,
): void {
  const map = db
    .prepare(
      "SELECT map_id id,tiles_json tiles FROM tactical_maps_v58 WHERE encounter_id=? AND mode='combat' AND active=1",
    )
    .get(encounterId) as { id: string; tiles: string } | undefined;
  if (!map) return;
  const tokens = db
    .prepare("SELECT combatant_id id,x,y FROM tactical_map_tokens_v58 WHERE map_id=?")
    .all(map.id) as (MapPoint & { id: string | null })[];
  const from = tokens.find((token) => token.id === hero);
  if (!from) return;
  const budget = movementLeft(db, encounterId, hero);
  const reachable = (point: MapPoint) => {
    if (!field) return true;
    const { combatantId: id } = joining;
    const fighters = new Map([...field.fighters, [id, { ...point, id, team: joining.team, status: "active" }]]);
    const move = planMovement({ ...field, fighters }, hero).strike(id, MELEE_REACH_FEET, budget);
    // Standing still counts only right beside them; from afar it means that a wall seals them off.
    return move !== null && (move.feet > 0 || gridDistanceFeet(from, point) <= MELEE_REACH_FEET);
  };
  const spot = standingRoom(JSON.parse(map.tiles) as MapTile[], new Set(tokens.map(pointKey)), from, reachable);
  if (!spot) throw new EncounterConflictError("there is no room for anybody else in this fight");
  db.prepare(
    `INSERT INTO tactical_map_tokens_v58(map_id,token_id,actor_id,combatant_id,label,x,y,width,height,disposition,
      hidden,state_revision) VALUES(?,?,NULL,?,?,?,?,1,1,?,0,0)`,
  ).run(
    map.id,
    joining.combatantId,
    joining.combatantId,
    joining.name,
    spot.x,
    spot.y,
    joining.team === "allies" ? "friendly" : "hostile",
  );
  db.prepare("UPDATE tactical_maps_v58 SET token_revision=token_revision+1 WHERE map_id=?").run(map.id);
}

/** Brings one present person into the running fight with an initiative of their own; returns the combatant they are. */
export function joinBystanderInTransaction(
  db: DatabaseDriver.Database,
  deps: EncounterDependencies,
  principalId: string,
  input: { campaignId: string; sessionId: string; actorId: string; npc: { id: string; name: string } },
  /** Against the hero whose turn it is, or beside them. */
  team: Side = "enemies",
): string {
  const { campaignId, sessionId, actorId, npc } = input;
  const encounter = db
    .prepare(
      `SELECT encounter.encounter_id id,encounter.status,root.revision,current.combatant_id hero FROM encounter
      JOIN combat_mutation_revisions_v27 root ON root.encounter_id=encounter.encounter_id
      JOIN combatant current ON current.combatant_id=encounter.current_turn_combatant_id
      WHERE encounter.campaign_id=? AND encounter.session_id=? AND encounter.status='active' AND current.actor_id=?`,
    )
    .get(campaignId, sessionId, actorId) as { id: string; status: string; revision: number; hero: string } | undefined;
  if (!encounter) throw new EncounterConflictError("it is not the character's turn in a fight");
  if (team === "enemies" && drawnIn(db, encounter.id) >= MAX_DRAWN_IN)
    throw new EncounterConflictError("enough people have been drawn in");
  const at = now(deps);
  const field = readBattlefield(db, campaignId, encounter.id);
  const combatantId = enlistNpcInTransaction(db, deps, principalId, {
    campaignId,
    sessionId,
    encounterId: encounter.id,
    actorId,
    npc,
    team,
    at,
  });
  if (!combatantId) throw new EncounterConflictError("this person has no way to fight");
  placeToken(db, encounter.id, encounter.hero, { combatantId, name: npc.name, team }, field);
  const command = {
    type: team === "enemies" ? JOINED : SHELTERED,
    encounterId: encounter.id,
    npcId: npc.id,
    idempotencyKey: `join:${combatantId}`,
  };
  const commandId = id(deps);
  const after = encounter.revision + 1;
  protocol(
    db,
    deps,
    { ...command, type: "join_combatant" },
    canonical(command),
    commandId,
    null,
    encounter.revision,
    after,
    at,
    receipt(command, commandId, encounter.revision, after, at, encounter.status),
    "encounter_state_changed",
    { kind: "combatant_joined", combatantId },
    "encounter_state",
    0,
  );
  db.prepare("UPDATE encounter SET state_revision=state_revision+1,updated_at=? WHERE encounter_id=?").run(
    at,
    encounter.id,
  );
  advanceRevision(db, encounter.id, after, at);
  return combatantId;
}

/** Takes an opponent out of a fight that goes on without them. */
export function leaveFightInTransaction(
  db: DatabaseDriver.Database,
  deps: EncounterDependencies,
  input: { encounterId: string; combatantId: string },
): void {
  const { encounterId, combatantId } = input;
  const row = db
    .prepare(
      `SELECT encounter.status,encounter.current_turn_combatant_id current,root.revision,leaving.hit_points hitPoints
      FROM encounter JOIN combat_mutation_revisions_v27 root ON root.encounter_id=encounter.encounter_id
      JOIN combatant leaving ON leaving.encounter_id=encounter.encounter_id AND leaving.combatant_id=?
      WHERE encounter.encounter_id=? AND encounter.status='active' AND leaving.status='active'
        AND EXISTS(SELECT 1 FROM combatant other WHERE other.encounter_id=encounter.encounter_id
          AND other.team=leaving.team AND other.status='active' AND other.combatant_id<>leaving.combatant_id)`,
    )
    .get(combatantId, encounterId) as
    { status: string; current: string | null; revision: number; hitPoints: number } | undefined;
  // The last of a side ends the fight by leaving, and whoever is up has a turn to finish first.
  if (!row || row.current === combatantId) throw new EncounterConflictError("this opponent cannot leave the fight");
  const at = now(deps);
  const commandId = id(deps);
  const after = row.revision + 1;
  const command = { type: "leave_combatant", encounterId, combatantId, idempotencyKey: `leave:${combatantId}` };
  protocol(
    db,
    deps,
    command,
    canonical(command),
    commandId,
    null,
    row.revision,
    after,
    at,
    receipt(command, commandId, row.revision, after, at, row.status),
    "combat_action_resolved",
    { kind: "action_resolved", actionId: id(deps), action: "flee" },
    "action",
    0,
  );
  recordStateEvent(db, deps, encounterId, combatantId, row.hitPoints, "fled", at, commandId, after);
  db.prepare(
    "UPDATE combatant SET status='fled',state_revision=state_revision+1,updated_at=? WHERE encounter_id=? AND combatant_id=?",
  ).run(at, encounterId, combatantId);
  advanceRevision(db, encounterId, after, at);
}
