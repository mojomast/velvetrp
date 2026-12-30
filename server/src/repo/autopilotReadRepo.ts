/**
 * Read-only queries behind the autopilot driver. Every write the driver performs goes through the
 * ordinary repository commands; these queries only tell it which command is due.
 */
import type DatabaseDriver from "better-sqlite3";
import { timelineLineage, visibleTurnSql } from "./campaign/timelineLineage.js";

export interface AutopilotCombatant {
  combatantId: string;
  actorId: string | null;
  kind: "actor" | "enemy";
  team: string;
  status: string;
  name: string;
  hitPoints: number;
  maximumHitPoints: number;
}
export interface AutopilotEncounter {
  encounterId: string;
  currentCombatantId: string | null;
  revision: number;
  round: number;
  combatants: AutopilotCombatant[];
}

export function gmPrincipalOf(db: DatabaseDriver.Database, campaignId: string): string | null {
  const row = db
    .prepare(
      `SELECT membership.principal_id id FROM campaign_memberships membership
      JOIN campaigns campaign ON campaign.id=membership.campaign_id
      WHERE membership.campaign_id=? AND membership.role IN ('owner','gm')
      ORDER BY CASE WHEN membership.principal_id=campaign.owner_principal_id THEN 0 ELSE 1 END,membership.principal_id LIMIT 1`,
    )
    .get(campaignId) as { id: string } | undefined;
  return row?.id ?? null;
}

export function controllerOf(db: DatabaseDriver.Database, campaignId: string, actorId: string): string | null {
  const row = db
    .prepare("SELECT controller_principal_id id FROM campaign_actor_private_state WHERE campaign_id=? AND actor_id=?")
    .get(campaignId, actorId) as { id: string | null } | undefined;
  return row?.id ?? null;
}

export function combatantsOf(db: DatabaseDriver.Database, encounterId: string): AutopilotCombatant[] {
  return db
    .prepare(
      `SELECT participant.combatant_id combatantId,participant.actor_id actorId,participant.combatant_kind kind,
        participant.team,participant.status,participant.hit_points hitPoints,
        participant.maximum_hit_points maximumHitPoints,
        COALESCE(label.label,persona.name,json_extract(definition.definition_json,'$.name'),'an opponent') name
      FROM combatant participant
      LEFT JOIN encounter_combatant_label_v67 label ON label.combatant_id=participant.combatant_id
      LEFT JOIN campaign_actors actor ON actor.campaign_id=participant.campaign_id AND actor.id=participant.actor_id
      LEFT JOIN campaign_characters character ON character.campaign_id=actor.campaign_id AND character.id=actor.campaign_character_id
      LEFT JOIN characters persona ON persona.id=character.character_id
      LEFT JOIN encounter_enemy_provenance_v31 provenance ON provenance.combatant_id=participant.combatant_id
      LEFT JOIN rpg_catalog_definitions definition ON definition.pack_id=provenance.pack_id
        AND definition.pack_version=provenance.pack_version AND definition.kind='enemy-template'
        AND definition.definition_id=provenance.definition_id
      WHERE participant.encounter_id=? ORDER BY participant.initiative DESC,participant.initiative_tiebreaker,participant.combatant_id`,
    )
    .all(encounterId) as AutopilotCombatant[];
}

export function activeEncounterOf(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
): AutopilotEncounter | null {
  const row = db
    .prepare(
      `SELECT encounter.encounter_id encounterId,encounter.current_turn_combatant_id currentCombatantId,root.revision,
        encounter.round_number round
      FROM encounter JOIN combat_mutation_revisions_v27 root ON root.encounter_id=encounter.encounter_id
      WHERE encounter.campaign_id=? AND encounter.session_id=? AND encounter.status='active'`,
    )
    .get(campaignId, sessionId) as Omit<AutopilotEncounter, "combatants"> | undefined;
  return row ? { ...row, combatants: combatantsOf(db, row.encounterId) } : null;
}

export const sessionOfEncounter = (db: DatabaseDriver.Database, encounterId: string): string | null =>
  (
    db.prepare("SELECT session_id id FROM encounter WHERE encounter_id=?").get(encounterId) as
      { id: string } | undefined
  )?.id ?? null;

export const combatRevisionOf = (db: DatabaseDriver.Database, encounterId: string): number =>
  (
    db.prepare("SELECT revision FROM combat_mutation_revisions_v27 WHERE encounter_id=?").get(encounterId) as {
      revision: number;
    }
  ).revision;

export const hasWorldCommand = (db: DatabaseDriver.Database, campaignId: string, idempotencyKey: string): boolean =>
  Boolean(
    db
      .prepare("SELECT 1 FROM world_effect_commands WHERE campaign_id=? AND idempotency_key=?")
      .get(campaignId, idempotencyKey),
  );

export const hasCombatCommand = (db: DatabaseDriver.Database, encounterId: string, idempotencyKey: string): boolean =>
  Boolean(
    db
      .prepare("SELECT 1 FROM combat_commands_v27 WHERE encounter_id=? AND idempotency_key=?")
      .get(encounterId, idempotencyKey),
  );

export const latestTurnId = (db: DatabaseDriver.Database, campaignId: string, sessionId: string): string | null =>
  (
    db
      .prepare(
        `SELECT id FROM adventure_turns WHERE campaign_id=? AND session_id=? AND mode='original'
        ORDER BY rowid DESC LIMIT 1`,
      )
      .get(campaignId, sessionId) as { id: string } | undefined
  )?.id ?? null;

/** Completed encounters the driver ended but whose world outcome has not been recorded yet. */
export function unsettledEncounters(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  endKeyPrefix: string,
  outcomeKeyPrefix: string,
): string[] {
  return (
    db
      .prepare(
        `SELECT encounter.encounter_id id FROM encounter
        JOIN combat_commands_v27 command ON command.encounter_id=encounter.encounter_id
          AND (command.idempotency_key=?||encounter.encounter_id
            -- A truce or escape ends the fight through a world effect, which owes the same settlement.
            OR (command.command_type='grant_rewards' AND command.idempotency_key LIKE 'fx:%'))
        WHERE encounter.campaign_id=? AND encounter.session_id=? AND encounter.status='completed'
          -- Fights of a rewound timeline owe nothing.
          AND NOT EXISTS(SELECT 1 FROM campaign_rewound_records rewound WHERE rewound.campaign_id=encounter.campaign_id
            AND rewound.kind='encounter' AND rewound.record_id=encounter.encounter_id)
          AND NOT EXISTS(SELECT 1 FROM world_effect_commands effect
            WHERE effect.campaign_id=encounter.campaign_id AND effect.idempotency_key=?||encounter.encounter_id)
        ORDER BY encounter.rowid`,
      )
      .all(endKeyPrefix, campaignId, sessionId, outcomeKeyPrefix) as { id: string }[]
  ).map((row) => row.id);
}

/**
 * The NPC behind a target-initiated enemy. Initiation records the link in the immutable world ledger.
 * Encounters without that row fall back to the combatant label, and only when one NPC bears that name.
 */
export function npcBehindCombatant(
  db: DatabaseDriver.Database,
  campaignId: string,
  combatantId: string,
): string | null {
  const linked = db
    .prepare(
      `SELECT json_extract(request_json,'$.npcId') id FROM world_effect_commands
      WHERE campaign_id=? AND idempotency_key=?`,
    )
    .get(campaignId, `npc-combatant:${combatantId}`) as { id: string } | undefined;
  if (linked) return linked.id;
  const rows = db
    .prepare(
      `SELECT npc.npc_id id FROM encounter_combatant_label_v67 label
      JOIN campaign_npcs_v28 npc ON npc.campaign_id=label.campaign_id AND npc.public_name=label.label
      WHERE label.campaign_id=? AND label.combatant_id=? LIMIT 2`,
    )
    .all(campaignId, combatantId) as { id: string }[];
  return rows.length === 1 ? rows[0]!.id : null;
}

/**
 * An ally the driver may play: nobody's, the focus player's, or a game master's hero whose person has
 * never declared a turn in this room. Never another player's.
 */
export function isPlayableAlly(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  allyActorId: string,
  focusActorId: string,
): boolean {
  const controller = controllerOf(db, campaignId, allyActorId);
  if (controller === null || controller === controllerOf(db, campaignId, focusActorId)) return true;
  const has = (sql: string, ...values: string[]) => Boolean(db.prepare(sql).get(...values));
  return (
    has(
      "SELECT 1 FROM campaign_memberships WHERE campaign_id=? AND principal_id=? AND role IN ('owner','gm')",
      campaignId,
      controller,
    ) &&
    !has(
      "SELECT 1 FROM adventure_turns WHERE campaign_id=? AND session_id=? AND actor_id=?",
      campaignId,
      sessionId,
      allyActorId,
    )
  );
}

/** Whether this turn's own attempt ended a fight. */
export const turnEndedFight = (db: DatabaseDriver.Database, turnId: string): boolean =>
  Boolean(
    db
      .prepare(
        `SELECT 1 FROM turn_attempt_executions attempt, json_each(attempt.result_json,'$.applied') applied
        WHERE attempt.turn_id=? AND json_extract(applied.value,'$.effect.kind')='encounter.end'`,
      )
      .get(turnId),
  );

export const healthOf = (db: DatabaseDriver.Database, campaignId: string, actorId: string): number | null =>
  (
    db
      .prepare("SELECT current FROM rpg_actor_resources WHERE campaign_id=? AND actor_id=? AND name='health'")
      .get(campaignId, actorId) as { current: number } | undefined
  )?.current ?? null;

/** Dead means a combat recorded the death and nothing has restored any health since. */
export function isActorDead(db: DatabaseDriver.Database, campaignId: string, actorId: string): boolean {
  return (
    Boolean(
      db
        .prepare("SELECT 1 FROM combatant WHERE campaign_id=? AND actor_id=? AND status='dead'")
        .get(campaignId, actorId),
    ) && healthOf(db, campaignId, actorId) === 0
  );
}

export interface AutopilotCombatReceipt {
  key: string;
  encounterId: string;
  result: unknown;
}
/** Receipts of the driver's own commands in this room since a moment, and of heroes' commands that moved them. */
export function driverCombatReceiptsSince(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  since: string,
): AutopilotCombatReceipt[] {
  return (
    db
      .prepare(
        `SELECT command.idempotency_key key,command.encounter_id encounterId,receipt.canonical_result_json json
        FROM combat_commands_v27 command
        JOIN combat_receipts_v27 receipt ON receipt.encounter_id=command.encounter_id AND receipt.command_id=command.command_id
        JOIN encounter ON encounter.encounter_id=command.encounter_id
        WHERE encounter.campaign_id=? AND encounter.session_id=? AND receipt.occurred_at>=?
          AND (command.idempotency_key LIKE 'autopilot-%' OR json_type(receipt.canonical_result_json,'$.movement')='object')
        ORDER BY receipt.occurred_at,command.rowid LIMIT 48`,
      )
      .all(campaignId, sessionId, since) as { key: string; encounterId: string; json: string }[]
  ).map((row) => ({ key: row.key, encounterId: row.encounterId, result: JSON.parse(row.json) }));
}

/** Whether this enemy-turn receipt is the one at which the enemy gave up. */
export const surrenderedAt = (
  db: DatabaseDriver.Database,
  campaignId: string,
  combatantId: string,
  receipt: AutopilotCombatReceipt,
): boolean =>
  Boolean(
    db
      .prepare(
        `SELECT 1 FROM world_effect_commands command, json_each(command.result_json,'$.applied') applied
        WHERE command.campaign_id=? AND command.idempotency_key=? AND command.source_id=?
          AND json_extract(applied.value,'$.effect.kind')='encounter.end'`,
      )
      .get(
        campaignId,
        `enemy-morale:${combatantId}`,
        `${receipt.encounterId}:${(receipt.result as { receipt: { revisionAfter: number } }).receipt.revisionAfter}`,
      ),
  );

export const elapsedMinutesOf = (db: DatabaseDriver.Database, campaignId: string, sessionId: string): number =>
  (
    db
      .prepare("SELECT elapsed_minutes value FROM world_expeditions_v60 WHERE campaign_id=? AND session_id=?")
      .get(campaignId, sessionId) as { value: number } | undefined
  )?.value ?? 0;

export const lastTickedMinutes = (db: DatabaseDriver.Database, campaignId: string, sessionId: string): number | null =>
  (
    db
      .prepare(
        `SELECT MAX(json_extract(request_json,'$.toMinutes')) value FROM world_effect_commands
        WHERE campaign_id=? AND session_id=? AND origin='world-tick'
          AND timeline_id=(SELECT active_timeline_id FROM campaigns WHERE id=world_effect_commands.campaign_id)`,
      )
      .get(campaignId, sessionId) as { value: number | null }
  ).value;

/** Any timeline counts: a rewound campaign has already been opened and must not be introduced again. */
export const hasCompletedOpening = (db: DatabaseDriver.Database, campaignId: string, sessionId: string): boolean =>
  Boolean(
    db
      .prepare("SELECT 1 FROM dm_runs WHERE campaign_id=? AND session_id=? AND intent='open' AND state='completed'")
      .get(campaignId, sessionId),
  );

export const dmRunKey = (db: DatabaseDriver.Database, runId: string): string =>
  (db.prepare("SELECT idempotency_key key FROM dm_runs WHERE run_id=?").get(runId) as { key: string } | undefined)
    ?.key ?? "";

export function previousCompletedTurnId(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  turnId: string,
): string | null {
  const row = db
    .prepare(
      `SELECT id FROM adventure_turns WHERE campaign_id=? AND session_id=? AND mode='original' AND state='completed'
        AND timeline_id=(SELECT active_timeline_id FROM campaigns WHERE id=adventure_turns.campaign_id)
        AND rowid<(SELECT rowid FROM adventure_turns WHERE id=?) ORDER BY rowid DESC LIMIT 1`,
    )
    .get(campaignId, sessionId, turnId) as { id: string } | undefined;
  return row?.id ?? null;
}

export interface SummaryTurn {
  turnId: string;
  principalId: string;
  declaration: string;
}
/** Remembered completed original turns that no scene summary covers yet, oldest first. */
export function unsummarizedTurns(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  afterTurnId: string | null,
  limit: number,
): SummaryTurn[] {
  return db
    .prepare(
      `SELECT turn.id turnId,turn.principal_id principalId,turn.declaration FROM adventure_turns turn
      WHERE turn.campaign_id=? AND turn.session_id=? AND turn.mode='original' AND turn.state='completed'
        AND ${visibleTurnSql("turn", "?")}
        AND turn.rowid>COALESCE((SELECT rowid FROM adventure_turns WHERE id=?),0)
      ORDER BY turn.rowid LIMIT ?`,
    )
    .all(campaignId, sessionId, timelineLineage(db, campaignId), afterTurnId, limit) as SummaryTurn[];
}

/** What a turn's window of the world ledger holds, for deciding whether the Director has a beat to play. */
export type WorldChange = "time-advanced" | "clock-or-event" | "major-change" | "arrival";

/**
 * The first kind of change recorded in the room since a moment, or null. The Director's own writes
 * are ignored so that one beat cannot trigger the next.
 */
/** Finding clues is everyday play; the scene they lead to calls the game master, not each find. */
const NOT_A_CLUE = "fact.predicate NOT LIKE 'clue-%' AND fact.predicate NOT LIKE 'found-late-%'";

export function worldChangeSince(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  since: string,
): WorldChange | null {
  const has = (sql: string, ...values: unknown[]) => Boolean(db.prepare(sql).get(...values));
  if (
    has(
      `SELECT 1 FROM world_scheduled_events WHERE campaign_id=? AND session_id=? AND fired_at>=?
      UNION ALL SELECT 1 FROM world_clocks WHERE campaign_id=? AND status='complete' AND updated_at>=?`,
      campaignId,
      sessionId,
      since,
      campaignId,
      since,
    )
  )
    return "clock-or-event";
  if (
    has(
      `SELECT 1 FROM campaign_actor_locations_v28 WHERE campaign_id=? AND session_id=? AND updated_at>=?`,
      campaignId,
      sessionId,
      since,
    )
  )
    return "arrival";
  if (
    has(
      `SELECT 1 FROM world_facts fact JOIN world_effect_commands command ON command.command_id=fact.source_command_id
        WHERE fact.campaign_id=? AND fact.significance='major' AND ${NOT_A_CLUE} AND fact.created_at>=? AND command.origin<>'director'
      UNION ALL SELECT 1 FROM world_facts fact
        JOIN world_effect_commands command ON command.command_id=fact.superseded_by_command_id
        WHERE fact.campaign_id=? AND fact.significance='major' AND fact.superseded_at>=? AND command.origin<>'director'
      UNION ALL SELECT 1 FROM world_entity_status status
        JOIN world_effect_commands command ON command.command_id=status.source_command_id
        WHERE status.campaign_id=? AND status.updated_at>=? AND command.origin<>'director'`,
      campaignId,
      since,
      campaignId,
      since,
      campaignId,
      since,
    )
  )
    return "major-change";
  return has(
    `SELECT 1 FROM world_effect_commands WHERE campaign_id=? AND session_id=? AND origin='world-tick'
      AND occurred_at>=? AND json_extract(request_json,'$.toMinutes')>json_extract(request_json,'$.fromMinutes')`,
    campaignId,
    sessionId,
    since,
  )
    ? "time-advanced"
    : null;
}

/** Whether a fight ended and had its outcome recorded in the room since a moment. */
export const encounterSettledSince = (
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  since: string,
): boolean =>
  Boolean(
    db
      .prepare(
        `SELECT 1 FROM world_effect_commands WHERE campaign_id=? AND session_id=? AND idempotency_key LIKE 'combat-outcome:%'
          AND occurred_at>=?`,
      )
      .get(campaignId, sessionId, since),
  );

export const turnStamp = (
  db: DatabaseDriver.Database,
  turnId: string,
): { principalId: string; createdAt: string } | null =>
  (db.prepare("SELECT principal_id principalId,created_at createdAt FROM adventure_turns WHERE id=?").get(turnId) as
    { principalId: string; createdAt: string } | undefined) ?? null;

/** Whether this turn's ruling rolled a check or applied any world effect. */
export const turnAttemptChanged = (db: DatabaseDriver.Database, turnId: string): boolean =>
  Boolean(
    db
      .prepare(
        `SELECT 1 FROM turn_attempt_executions WHERE turn_id=? AND state='committed'
          AND (json_array_length(result_json,'$.applied')>0 OR json_type(result_json,'$.result.check')='object')`,
      )
      .get(turnId),
  );

/** Counts along the lineage, so a rewind does not restart the every-few-turns intervals. */
export const completedTurnCount = (db: DatabaseDriver.Database, campaignId: string, sessionId: string): number =>
  (
    db
      .prepare(
        `SELECT count(*) count FROM adventure_turns turn WHERE turn.campaign_id=? AND turn.session_id=?
          AND turn.mode='original' AND turn.state='completed' AND ${visibleTurnSql("turn", "?")}`,
      )
      .get(campaignId, sessionId, timelineLineage(db, campaignId)) as { count: number }
  ).count;

export const isTurnOnActiveTimeline = (db: DatabaseDriver.Database, turnId: string): boolean =>
  Boolean(
    db
      .prepare(
        `SELECT 1 FROM adventure_turns turn JOIN campaigns campaign
          ON campaign.id=turn.campaign_id AND campaign.active_timeline_id=turn.timeline_id WHERE turn.id=?`,
      )
      .get(turnId),
  );

export const hasDirectorRunFor = (
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  turnId: string,
): boolean =>
  Boolean(
    db
      .prepare("SELECT 1 FROM dm_runs WHERE campaign_id=? AND session_id=? AND idempotency_key LIKE ?")
      .get(campaignId, sessionId, `director:${turnId}:%`),
  );

export const activeTimelineOf = (db: DatabaseDriver.Database, campaignId: string): string =>
  (db.prepare("SELECT active_timeline_id id FROM campaigns WHERE id=?").get(campaignId) as { id: string }).id;
