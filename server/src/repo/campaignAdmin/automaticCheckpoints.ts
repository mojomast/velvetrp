/**
 * Checkpoints the server makes on its own in autonomous campaigns. They are taken while play is in
 * progress, so unlike an authored checkpoint they advance no campaign revision: a client's expected
 * revision stays valid.
 */
import type DatabaseDriver from "better-sqlite3";
import { resourceIdSchema, utcIsoTimestampSchema } from "@velvet/contracts";
import { sha } from "../worldState/worldEffects.js";
import { captureCheckpointState, type CheckpointStateDependencies } from "./checkpointState/index.js";

/** Automatic checkpoints older than the newest of these can no longer be listed or restored. */
export const AUTOMATIC_CHECKPOINTS_KEPT = 20;
export const AUTOMATIC_TURN_INTERVAL = 10;

/** SQL predicate: the checkpoint row aliased `checkpoint` was made automatically. */
export const AUTOMATIC_CHECKPOINT_SQL = `EXISTS(SELECT 1 FROM campaign_administration_commands command
  WHERE command.command_id=checkpoint.command_id AND json_extract(command.payload,'$.automatic')=1)`;

export interface AutomaticCheckpointInput {
  campaignId: string;
  sessionId: string;
  actorId?: string | null;
  reason: "fight" | "turns";
  /** Durable identity of the moment; a repeated key makes no second checkpoint. */
  key: string;
}

/** Must run inside a transaction. Returns the new checkpoint id, or null when none is due. */
export function captureAutomaticCheckpoint(
  db: DatabaseDriver.Database,
  deps: CheckpointStateDependencies,
  input: AutomaticCheckpointInput,
): string | null {
  const campaign = db
    .prepare(
      `SELECT campaign.owner_principal_id owner,campaign.administration_revision revision,
        campaign.active_timeline_id timelineId,timeline.revision timelineRevision
      FROM campaigns campaign JOIN campaign_timelines timeline
        ON timeline.campaign_id=campaign.id AND timeline.id=campaign.active_timeline_id
      JOIN campaign_autonomy autonomy ON autonomy.campaign_id=campaign.id AND autonomy.level<>'assisted'
      WHERE campaign.id=?`,
    )
    .get(input.campaignId) as
    { owner: string; revision: number; timelineId: string; timelineRevision: number } | undefined;
  if (!campaign) return null;
  const key = `auto.${sha(`${input.reason}:${input.key}`).slice(0, 40)}`;
  if (
    db
      .prepare("SELECT 1 FROM campaign_administration_commands WHERE campaign_id=? AND idempotency_key=?")
      .get(input.campaignId, key)
  )
    return null;
  const place = db
    .prepare(
      `SELECT location.public_name name FROM campaign_actor_locations_v28 at
      JOIN campaign_locations_v28 location ON location.campaign_id=at.campaign_id AND location.location_id=at.location_id
      WHERE at.campaign_id=? AND at.session_id=? AND location.visibility<>'gm'
      ORDER BY at.actor_id IS NOT ? ,at.actor_id LIMIT 1`,
    )
    .get(input.campaignId, input.sessionId, input.actorId ?? null) as { name: string } | undefined;
  const turns = (
    db
      .prepare(
        `SELECT count(*) count FROM adventure_turns WHERE campaign_id=? AND session_id=? AND timeline_id=?
        AND mode='original' AND state='completed'`,
      )
      .get(input.campaignId, input.sessionId, campaign.timelineId) as { count: number }
  ).count;
  const label = `${input.reason === "fight" ? "Before a fight" : `After ${turns} turns`}${
    place ? ` at ${place.name}` : ""
  }`
    .slice(0, 200)
    .trim();
  const at = utcIsoTimestampSchema.parse(deps.clock.now().toISOString());
  const commandId = resourceIdSchema.parse(deps.ids.nextId());
  const id = resourceIdSchema.parse(deps.ids.nextId());
  db.prepare(
    `INSERT INTO campaign_administration_commands
    (command_id,campaign_id,idempotency_key,actor_principal_id,expected_revision,type,payload,created_at)
    VALUES (?,?,?,?,?,'checkpoint_created',?,?)`,
  ).run(
    commandId,
    input.campaignId,
    key,
    campaign.owner,
    campaign.revision,
    JSON.stringify({ automatic: true, label }),
    at,
  );
  insertCheckpoint(db, {
    id,
    campaignId: input.campaignId,
    timelineId: campaign.timelineId,
    timelineRevision: campaign.timelineRevision,
    label,
    at,
    commandId,
  });
  return id;
}

/** The checkpoint row together with every snapshot taken with it. */
export function insertCheckpoint(
  db: DatabaseDriver.Database,
  value: {
    id: string;
    campaignId: string;
    timelineId: string;
    timelineRevision: number;
    label: string;
    at: string;
    commandId: string;
  },
): void {
  db.prepare(
    `INSERT INTO campaign_checkpoints (id,campaign_id,timeline_id,timeline_revision,label,created_at,command_id)
    VALUES (?,?,?,?,?,?,?)`,
  ).run(value.id, value.campaignId, value.timelineId, value.timelineRevision, value.label, value.at, value.commandId);
  db.prepare(
    `INSERT INTO campaign_checkpoint_attribute_snapshots (checkpoint_id,actor_id,attribute_id,value)
    SELECT ?,actor.id,attribute.attribute_id,attribute.value FROM campaign_actors actor
    JOIN rpg_character_attributes attribute ON attribute.campaign_id=actor.campaign_id AND attribute.sheet_id=actor.sheet_id
    WHERE actor.campaign_id=? ORDER BY actor.id,attribute.attribute_id`,
  ).run(value.id, value.campaignId);
  db.prepare(
    `INSERT INTO campaign_checkpoint_resource_snapshots (checkpoint_id,actor_id,name,current,max)
    SELECT ?,actor_id,name,current,max FROM rpg_actor_resources WHERE campaign_id=? ORDER BY actor_id,name`,
  ).run(value.id, value.campaignId);
  captureCheckpointState(db, value.campaignId, value.id);
}

/** Checkpoints a player may still choose: every authored one and the newest automatic ones. */
export const listedCheckpointRows = (db: DatabaseDriver.Database, campaignId: string): unknown[] =>
  db
    .prepare(
      `SELECT checkpoint.* FROM campaign_checkpoints checkpoint WHERE checkpoint.campaign_id=?
      AND (NOT ${AUTOMATIC_CHECKPOINT_SQL} OR checkpoint.id IN (SELECT checkpoint.id FROM campaign_checkpoints checkpoint
        WHERE checkpoint.campaign_id=? AND ${AUTOMATIC_CHECKPOINT_SQL}
        ORDER BY checkpoint.rowid DESC LIMIT ${AUTOMATIC_CHECKPOINTS_KEPT}))
      ORDER BY checkpoint.created_at,checkpoint.rowid`,
    )
    .all(campaignId, campaignId);
