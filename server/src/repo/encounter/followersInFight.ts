/**
 * People recruited by the party fight beside it. They join as the fight starts, on the party's side, as
 * ordinary stat blocks whose turns the server plays, linked to the NPC they are.
 */
import type DatabaseDriver from "better-sqlite3";
import { npcBehindCombatant } from "../autopilotReadRepo.js";
import { comradesOf } from "../worldState/law.js";
import { followersAt } from "../worldState/partyFollowers.js";
import {
  campaignInitiative,
  canonical,
  digest,
  enemyDefinition,
  id,
  type EncounterDependencies,
} from "./actionExecution/shared.js";
import { isDndCombat } from "./actionPlanners/turnEconomy.js";
import { isAutonomousCampaign } from "./enemyTactics.js";
import { NpcCombatProfileError, resolveNpcCombatProfile } from "./npcCombatProfile.js";

/** Records which NPC a stat block is. Labels can collide, and settlement must reach the right person. */
export function linkNpcCombatant(
  db: DatabaseDriver.Database,
  input: {
    campaignId: string;
    sessionId: string;
    encounterId: string;
    actorId: string;
    combatantId: string;
    npcId: string;
    name: string;
    at: string;
  },
): void {
  const { campaignId, sessionId, encounterId, actorId, combatantId, npcId, name, at } = input;
  db.prepare(
    `INSERT OR IGNORE INTO encounter_combatant_label_v67
    (combatant_id,encounter_id,campaign_id,label,created_at) VALUES(?,?,?,?,?)`,
  ).run(combatantId, encounterId, campaignId, name, at);
  const link = { kind: "npc-combatant", npcId };
  db.prepare(
    `INSERT OR IGNORE INTO world_effect_commands
    SELECT ?,id,?,active_timeline_id,?,'combat',?,?,?,?,'{}',? FROM campaigns WHERE id=?`,
  ).run(
    `npc-link:${digest(combatantId).slice(0, 40)}`,
    sessionId,
    actorId,
    combatantId,
    `npc-combatant:${combatantId}`,
    canonical(link),
    digest(link),
    at,
    campaignId,
  );
}

/** Puts a person of the campaign into a fight as the stat block their role gives them; null for one who cannot fight. */
export function enlistNpcInTransaction(
  db: DatabaseDriver.Database,
  deps: EncounterDependencies,
  principalId: string,
  input: {
    campaignId: string;
    sessionId: string;
    encounterId: string;
    /** The hero on whose account they fight. */
    actorId: string;
    npc: { id: string; name: string };
    team: "allies" | "enemies";
    at: string;
  },
): string | null {
  const { campaignId, sessionId, encounterId, actorId, npc, team, at } = input;
  let template: ReturnType<typeof resolveNpcCombatProfile>["template"];
  try {
    template = resolveNpcCombatProfile(db, principalId, campaignId, npc.id).template;
  } catch (error) {
    // Someone with no way to fight stays out of it.
    if (error instanceof NpcCombatProfileError) return null;
    throw error;
  }
  const definition = enemyDefinition(db, campaignId, template);
  if (!definition) return null;
  const combatantId = id(deps);
  db.prepare(
    `INSERT INTO combatant(combatant_id,encounter_id,campaign_id,actor_id,combatant_kind,team,initiative,
      initiative_tiebreaker,hit_points,maximum_hit_points,status,state_revision,created_at,updated_at)
    VALUES(?,?,?,NULL,'enemy',?,?,?,?,?,'active',0,?,?)`,
  ).run(
    combatantId,
    encounterId,
    campaignId,
    team,
    campaignInitiative(db, deps, campaignId, null),
    deps.rng.integer(0, 1000001),
    definition.maximumHitPoints,
    definition.maximumHitPoints,
    at,
    at,
  );
  db.prepare(
    `INSERT INTO encounter_enemy_provenance_v31
    (combatant_id,encounter_id,campaign_id,pack_id,pack_version,kind,definition_id)
    VALUES(?,?,?,?,?,'enemy-template',?)`,
  ).run(combatantId, encounterId, campaignId, template.packId, template.packVersion, template.definitionId);
  linkNpcCombatant(db, { campaignId, sessionId, encounterId, actorId, combatantId, npcId: npc.id, name: npc.name, at });
  return combatantId;
}

/** Adds every follower standing with the party to a fight that is about to start, and whoever came with an officer. */
export function joinFollowersInTransaction(
  db: DatabaseDriver.Database,
  deps: EncounterDependencies,
  principalId: string,
  encounter: { encounter_id: string; campaign_id: string; session_id: string },
  at: string,
): void {
  const { encounter_id: encounterId, campaign_id: campaignId, session_id: sessionId } = encounter;
  if (!isAutonomousCampaign(db, campaignId) || !isDndCombat(db, campaignId)) return;
  const combatants = db
    .prepare("SELECT combatant_id id,actor_id actorId,combatant_kind kind,team FROM combatant WHERE encounter_id=?")
    .all(encounterId) as Array<{ id: string; actorId: string | null; kind: string; team: string }>;
  // A duel between heroes is theirs alone.
  if (combatants.some((value) => value.team === "enemies" && value.actorId)) return;
  const party = combatants.flatMap((value) => (value.team === "allies" && value.actorId ? [value.actorId] : []));
  if (party.length === 0) return;
  const fighting = new Set(
    combatants.filter((value) => value.kind === "enemy").map((value) => npcBehindCombatant(db, campaignId, value.id)),
  );
  const places = db
    .prepare(
      `SELECT DISTINCT location_id id FROM campaign_actor_locations_v28
      WHERE campaign_id=? AND session_id=? AND actor_id IN (${party.map(() => "?").join(",")}) ORDER BY location_id`,
    )
    .all(campaignId, sessionId, ...party) as Array<{ id: string }>;
  for (const follower of places.flatMap((place) => followersAt(db, campaignId, sessionId, place.id, party))) {
    if (fighting.has(follower.id)) continue;
    fighting.add(follower.id);
    enlistNpcInTransaction(db, deps, principalId, {
      campaignId,
      sessionId,
      encounterId,
      actorId: party[0]!,
      npc: follower,
      team: "allies",
      at,
    });
  }
  // The law does not look on while one of its own is attacked.
  for (const npcId of [...fighting])
    for (const npc of npcId ? comradesOf(db, campaignId, sessionId, npcId) : []) {
      if (fighting.has(npc.id)) continue;
      fighting.add(npc.id);
      enlistNpcInTransaction(db, deps, principalId, {
        campaignId,
        sessionId,
        encounterId,
        actorId: party[0]!,
        npc,
        team: "enemies",
        at,
      });
    }
}
