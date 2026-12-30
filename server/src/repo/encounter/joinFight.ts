/** Bystanders a hero lashes out at in the middle of a fight. They take the enemies' side from where they stood. */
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
  type EncounterDependencies,
} from "./actionExecution/shared.js";
import { MELEE_REACH_FEET, movementLeft, planMovement, readBattlefield, type Battlefield } from "./combatReach.js";
import { EncounterConflictError } from "./encounterErrors.js";
import { enlistNpcInTransaction } from "./followersInFight.js";

/** More than this and every tavern brawl would be a war. */
export const MAX_DRAWN_IN = 3;
const JOINED = "join_bystander";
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

function placeToken(
  db: DatabaseDriver.Database,
  encounterId: string,
  hero: string,
  joining: { combatantId: string; name: string },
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
    const fighters = new Map([...field.fighters, [id, { ...point, id, team: "enemies", status: "active" }]]);
    const move = planMovement({ ...field, fighters }, hero).strike(id, MELEE_REACH_FEET, budget);
    // Standing still counts only right beside them; from afar it means that a wall seals them off.
    return move !== null && (move.feet > 0 || gridDistanceFeet(from, point) <= MELEE_REACH_FEET);
  };
  const spot = standingRoom(JSON.parse(map.tiles) as MapTile[], new Set(tokens.map(pointKey)), from, reachable);
  if (!spot) throw new EncounterConflictError("there is no room for anybody else in this fight");
  db.prepare(
    `INSERT INTO tactical_map_tokens_v58(map_id,token_id,actor_id,combatant_id,label,x,y,width,height,disposition,
      hidden,state_revision) VALUES(?,?,NULL,?,?,?,?,1,1,'hostile',0,0)`,
  ).run(map.id, joining.combatantId, joining.combatantId, joining.name, spot.x, spot.y);
  db.prepare("UPDATE tactical_maps_v58 SET token_revision=token_revision+1 WHERE map_id=?").run(map.id);
}

/** Brings one present person into the running fight against the hero whose turn it is, with an initiative of their own. */
export function joinBystanderInTransaction(
  db: DatabaseDriver.Database,
  deps: EncounterDependencies,
  principalId: string,
  input: { campaignId: string; sessionId: string; actorId: string; npc: { id: string; name: string } },
): void {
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
  if (drawnIn(db, encounter.id) >= MAX_DRAWN_IN) throw new EncounterConflictError("enough people have been drawn in");
  const at = now(deps);
  const field = readBattlefield(db, campaignId, encounter.id);
  const combatantId = enlistNpcInTransaction(db, deps, principalId, {
    campaignId,
    sessionId,
    encounterId: encounter.id,
    actorId,
    npc,
    team: "enemies",
    at,
  });
  if (!combatantId) throw new EncounterConflictError("this person has no way to fight");
  placeToken(db, encounter.id, encounter.hero, { combatantId, name: npc.name }, field);
  const command = { type: JOINED, encounterId: encounter.id, npcId: npc.id, idempotencyKey: `join:${combatantId}` };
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
}
