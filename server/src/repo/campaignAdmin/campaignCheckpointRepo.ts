// Part of db.ts refactor — see server/src/repo/db/schema.ts for migration order
import type DatabaseDriver from "better-sqlite3";
import {
  campaignCheckpointSchema,
  campaignTimelineHistorySchema,
  createCampaignCheckpointInputSchema,
  campaignCheckpointRestoreSchema,
  restoreCampaignCheckpointInputSchema,
  forkCampaignTimelineInputSchema,
  resourceIdSchema,
  type CampaignAdministrationReceipt,
  type CampaignCheckpoint,
  type CampaignTimelineHistory,
} from "@velvet/contracts";
import {
  captureAutomaticCheckpoint,
  insertCheckpoint,
  listedCheckpointRows,
  type AutomaticCheckpointInput,
} from "./automaticCheckpoints.js";
import { hasCheckpointState, restoreCheckpointState } from "./checkpointState/index.js";

type MutationResult<T> = { value: T; receipt: CampaignAdministrationReceipt };
interface MutationContext {
  commandId: string;
  at: string;
  auth: { activeTimelineId: string; ownerId: string };
}

export interface CampaignCheckpointRepoDependencies {
  db: DatabaseDriver.Database;
  nextId: () => string;
  runMutation: <T>(
    actor: string,
    campaignId: string,
    expectedRevision: number,
    key: string,
    type: CampaignAdministrationReceipt["type"],
    payload: object,
    apply: (context: MutationContext) => T,
    retry: (commandId: string, stored: unknown) => T,
    beforeCreate?: () => void,
    options?: { allowGm?: boolean },
  ) => MutationResult<T>;
  conflict: (message: string) => Error;
  checkpoint: (row: any) => CampaignCheckpoint;
  timeline: (row: any, activeId: string) => CampaignTimelineHistory;
  getAuthority: (actor: string, campaignId: string) => { role: "owner" | "gm" | "player" | "observer" } | null;
  now: () => Date;
}

export function createCampaignCheckpointRepo(deps: CampaignCheckpointRepoDependencies) {
  const { db, nextId, now, runMutation, conflict, checkpoint, timeline, getAuthority } = deps;
  return {
    createCampaignCheckpoint: (actor: string, campaignId: string, raw: unknown) => {
      const input = createCampaignCheckpointInputSchema.parse(raw);
      return runMutation(
        actor,
        campaignId,
        input.expectedRevision,
        input.idempotencyKey,
        "checkpoint_created",
        { timelineId: input.timelineId, timelineRevision: input.timelineRevision, label: input.label },
        ({ commandId, at }) => {
          const t = db
            .prepare(
              `SELECT timeline.revision FROM campaigns campaign JOIN campaign_timelines timeline
            ON timeline.campaign_id=campaign.id AND timeline.id=campaign.active_timeline_id WHERE campaign.id=? AND timeline.id=?`,
            )
            .get(campaignId, input.timelineId) as any;
          if (!t || t.revision !== input.timelineRevision) throw conflict("checkpoint revision is not current");
          const id = resourceIdSchema.parse(nextId());
          insertCheckpoint(db, {
            id,
            campaignId,
            timelineId: input.timelineId,
            timelineRevision: input.timelineRevision,
            label: input.label,
            at,
            commandId,
          });
          return checkpoint({
            id,
            campaign_id: campaignId,
            timeline_id: input.timelineId,
            timeline_revision: input.timelineRevision,
            label: input.label,
            created_at: at,
          });
        },
        (_commandId, stored) => campaignCheckpointSchema.parse(stored),
      );
    },
    forkCampaignTimeline: (actor: string, campaignId: string, raw: unknown) => {
      const input = forkCampaignTimelineInputSchema.parse(raw);
      return runMutation(
        actor,
        campaignId,
        input.expectedRevision,
        input.idempotencyKey,
        "timeline_forked",
        { checkpointId: input.checkpointId },
        ({ commandId, at, auth }) => {
          const cp = db
            .prepare("SELECT * FROM campaign_checkpoints WHERE campaign_id=? AND id=?")
            .get(campaignId, input.checkpointId) as any;
          if (!cp) throw conflict("checkpoint not found");
          if (
            db
              .prepare(
                `SELECT 1 FROM combatant JOIN encounter ON encounter.encounter_id=combatant.encounter_id
          JOIN rpg_actor_resources health ON health.campaign_id=combatant.campaign_id
            AND health.actor_id=combatant.actor_id AND health.name='health'
          WHERE encounter.campaign_id=? AND encounter.status='active' LIMIT 1`,
              )
              .get(campaignId)
          ) {
            throw conflict("active encounter health is authoritative");
          }
          const id = resourceIdSchema.parse(nextId());
          forkTimelineFrom(db, cp, { id, commandId, at });
          db.prepare(
            `UPDATE rpg_character_attributes SET value=(SELECT snapshot.value FROM campaign_checkpoint_attribute_snapshots snapshot JOIN campaign_actors actor
            ON actor.id=snapshot.actor_id AND actor.sheet_id=rpg_character_attributes.sheet_id WHERE snapshot.checkpoint_id=? AND snapshot.attribute_id=rpg_character_attributes.attribute_id)
          WHERE campaign_id=? AND EXISTS (SELECT 1 FROM campaign_checkpoint_attribute_snapshots snapshot JOIN campaign_actors actor
            ON actor.id=snapshot.actor_id AND actor.sheet_id=rpg_character_attributes.sheet_id WHERE snapshot.checkpoint_id=? AND snapshot.attribute_id=rpg_character_attributes.attribute_id)`,
          ).run(cp.id, campaignId, cp.id);
          db.prepare("DELETE FROM rpg_actor_resources WHERE campaign_id=?").run(campaignId);
          db.prepare(
            `INSERT INTO rpg_actor_resources (campaign_id,actor_id,name,current,max)
          SELECT ?,actor_id,name,current,max FROM campaign_checkpoint_resource_snapshots WHERE checkpoint_id=?`,
          ).run(campaignId, cp.id);
          activateTimeline(db, campaignId, id, auth.activeTimelineId);
          return timeline(
            {
              id,
              campaign_id: campaignId,
              revision: cp.timeline_revision,
              created_at: at,
              parent_timeline_id: cp.timeline_id,
              forked_from_revision: cp.timeline_revision,
            },
            id,
          );
        },
        (_commandId, stored) => campaignTimelineHistorySchema.parse(stored),
      );
    },
    restoreCampaignCheckpoint: (actor: string, campaignId: string, raw: unknown) => {
      const input = restoreCampaignCheckpointInputSchema.parse(raw);
      return runMutation(
        actor,
        campaignId,
        input.expectedRevision,
        input.idempotencyKey,
        "timeline_forked",
        { checkpointId: input.checkpointId, restore: true },
        ({ commandId, at, auth }) => {
          const cp = listedCheckpointRows(db, campaignId).find(
            (row) => (row as CheckpointRow).id === input.checkpointId,
          ) as CheckpointRow | undefined;
          if (!cp) throw conflict("checkpoint not found or no longer kept");
          if (!hasCheckpointState(db, cp.id))
            throw conflict("this checkpoint has no complete world snapshot and cannot be rewound to");
          const busy = outstandingWork(db, campaignId, at);
          if (busy) throw conflict(`cannot rewind while ${busy} is outstanding`);
          const id = resourceIdSchema.parse(nextId());
          forkTimelineFrom(db, cp, { id, commandId, at });
          activateTimeline(db, campaignId, id, auth.activeTimelineId);
          let outcome;
          try {
            outcome = restoreCheckpointState(
              db,
              { clock: { now }, ids: { nextId } },
              { campaignId, checkpointId: cp.id, timelineId: id, gm: auth.ownerId, commandId, at },
            );
          } catch (error) {
            // Writers report their own refusals; every one of them aborts the whole rewind.
            throw conflict(`rewind failed: ${error instanceof Error ? error.message : "unknown error"}`);
          }
          return campaignCheckpointRestoreSchema.parse({
            checkpointId: cp.id,
            timeline: timeline(
              {
                id,
                campaign_id: campaignId,
                revision: cp.timeline_revision,
                created_at: at,
                parent_timeline_id: cp.timeline_id,
                forked_from_revision: cp.timeline_revision,
              },
              id,
            ),
            ...outcome,
          });
        },
        (_commandId, stored) => campaignCheckpointRestoreSchema.parse(stored),
        undefined,
        { allowGm: true },
      );
    },
    listCampaignCheckpoints: (actor: string, campaignId: string) =>
      getAuthority(resourceIdSchema.parse(actor), resourceIdSchema.parse(campaignId))
        ? (listedCheckpointRows(db, campaignId) as any[]).map(checkpoint)
        : [],
    /** Server-initiated; see captureAutomaticCheckpoint. */
    createAutomaticCheckpoint: (input: AutomaticCheckpointInput): string | null =>
      db.transaction(() => captureAutomaticCheckpoint(db, { clock: { now }, ids: { nextId } }, input)).immediate(),
  };
}

type CheckpointRow = { id: string; campaign_id: string; timeline_id: string; timeline_revision: number };

/** Creates a timeline that inherits the source timeline's events up to the checkpoint. */
function forkTimelineFrom(
  db: DatabaseDriver.Database,
  cp: CheckpointRow,
  next: { id: string; commandId: string; at: string },
): void {
  const campaignId = cp.campaign_id;
  db.prepare("INSERT INTO campaign_timelines (id,campaign_id,revision,created_at) VALUES (?,?,?,?)").run(
    next.id,
    campaignId,
    cp.timeline_revision,
    next.at,
  );
  db.prepare(
    `INSERT INTO campaign_timeline_history
    (campaign_id,timeline_id,source_timeline_id,parent_timeline_id,created_by_command_id,forked_from_revision) VALUES (?,?,NULL,?,?,?)`,
  ).run(campaignId, next.id, cp.timeline_id, next.commandId, cp.timeline_revision);
  db.prepare(
    `INSERT INTO campaign_timeline_events (campaign_id,timeline_id,revision,event_id,inherited)
    SELECT campaign_id,?,revision,event_id,1 FROM campaign_timeline_events WHERE campaign_id=? AND timeline_id=? AND revision<=? ORDER BY revision`,
  ).run(next.id, campaignId, cp.timeline_id, cp.timeline_revision);
  db.prepare(
    `INSERT INTO campaign_imported_timeline_events
    (campaign_id,timeline_id,revision,source_event_id,source_command_id,actor_id,source_turn_id,type,occurred_at,public_data)
    SELECT campaign_id,?,revision,source_event_id,source_command_id,actor_id,source_turn_id,type,occurred_at,public_data
    FROM campaign_imported_timeline_events WHERE campaign_id=? AND timeline_id=? AND revision<=? ORDER BY revision`,
  ).run(next.id, campaignId, cp.timeline_id, cp.timeline_revision);
}

function activateTimeline(db: DatabaseDriver.Database, campaignId: string, id: string, previous: string): void {
  db.prepare("UPDATE campaigns SET active_timeline_id=? WHERE id=? AND active_timeline_id=?").run(
    id,
    campaignId,
    previous,
  );
}

/** Work that would commit into whichever timeline is active when it finishes. */
function outstandingWork(db: DatabaseDriver.Database, campaignId: string, at: string): string | null {
  const any = (sql: string, ...values: string[]) => Boolean(db.prepare(sql).get(campaignId, ...values));
  if (
    any(`SELECT 1 FROM adventure_turns turn JOIN campaigns campaign
      ON campaign.id=turn.campaign_id AND campaign.active_timeline_id=turn.timeline_id
      WHERE turn.campaign_id=? AND turn.narration_status<>'failed'
        AND turn.state IN ('declared','proposed','awaiting-confirmation','mechanics-committed','narrating')`)
  )
    return "a turn";
  if (
    any(
      "SELECT 1 FROM dm_runs WHERE campaign_id=? AND state IN ('planning','awaiting-approval') AND expires_at>?",
      at,
    ) ||
    any(
      `SELECT 1 FROM dm_narration_dispatches dispatch JOIN dm_runs run ON run.run_id=dispatch.run_id
      WHERE run.campaign_id=? AND dispatch.status='claimed' AND dispatch.deadline_at>?`,
      at,
    )
  )
    return "a Director run";
  if (any("SELECT 1 FROM campaign_generation_jobs_v52 WHERE campaign_id=? AND state='running'"))
    return "a content generation";
  return null;
}
