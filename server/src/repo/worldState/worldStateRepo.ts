import type DatabaseDriver from "better-sqlite3";
import {
  campaignAutonomySchema,
  setCampaignAutonomyRequestSchema,
  worldStateProjectionSchema,
  type CampaignAutonomy,
  type SetCampaignAutonomyRequest,
  type PlaySheet,
  type RoomSeats,
  type TakeSeatRequest,
  type StorySoFar,
  type WorldEffect,
  type WorldStateProjection,
  type WorldSubjectKind,
  type TableView,
} from "@velvet/contracts";
import {
  WorldAuthorizationError,
  WorldConflictError,
  WorldStaleError,
  WorldUnavailableError,
} from "../world/worldErrors.js";
import { timelineLineage, visibleSummarySql, visibleTurnSql } from "../campaign/timelineLineage.js";
import { createAttemptRepository, type AttemptRepository } from "./attemptRepo.js";
import type { DeedInput } from "./deeds.js";
import { isClueFact } from "./clues.js";
import { isFateFact } from "./fates.js";
import { tableView } from "./tableView.js";
import { isDefeatFact } from "./defeat.js";
import { isLawFact, isWantedFact } from "./law.js";
import { isPlanFact } from "./plans.js";
import { isFightGoalFact } from "./fightGoals.js";
import { isCompanionFact, isPrincipleFact, partyCards } from "./companions.js";
import { playsHere, roomSeats, takeSeatInTransaction } from "./seats.js";
import { turnPlaces } from "./turnPlaces.js";
import { playSheet } from "./playSheet.js";
import { storySoFar } from "./storySoFar.js";
import { storyRecord, type StoryRecord, type ToldTurn } from "./storyReplay.js";
import { publicNameOf } from "./worldStateNames.js";
import {
  activeTimelineId,
  applyWorldEffectsInTransaction,
  canonical,
  controlsActor,
  isGm,
  isMember,
  isNpcAlive,
  newId,
  nowOf,
  requireSession,
  sha,
  tickWorldTimeInTransaction,
  type ApplyWorldEffectsInput,
  type ApplyWorldEffectsResult,
  type WorldStateDependencies,
  type WorldTickResult,
} from "./worldEffects.js";
import { worldTimeOf } from "./nightWorld.js";

export {
  applyWorldEffectsInTransaction,
  tickWorldTimeInTransaction,
  type AppliedWorldEffect,
  type ApplyWorldEffectsInput,
  type ApplyWorldEffectsResult,
  type RejectedWorldEffect,
  type WorldEffectOrigin,
  type WorldStateDependencies,
  type WorldTickInput,
  type WorldTickResult,
} from "./worldEffects.js";

export type { AttemptContext, AttemptNarrationReceipt, AttemptPublicReceipt } from "./attemptRepo.js";

const MAX_FACTS = 40;
const MAX_STATE_BYTES = 6000;

export interface RecordTurnAttemptRulingInput {
  campaignId: string;
  sessionId: string;
  actorId: string;
  turnId: string;
  ruling: object;
}
export interface TurnAttempt {
  commandId: string;
  campaignId: string;
  sessionId: string;
  actorId: string;
  turnId: string;
  ruling: unknown;
  state: "ruled" | "committed";
  result: unknown;
  ruledAt: string;
  committedAt: string | null;
}
export interface CommitTurnAttemptResult {
  attempt: TurnAttempt;
  result: unknown;
  effects: ApplyWorldEffectsResult;
  replayed: boolean;
}
export interface SceneSummaryInput {
  campaignId: string;
  sessionId: string;
  tier: "scene" | "arc";
  firstTurnId: string;
  lastTurnId: string;
  turnCount: number;
  text: string;
}
export interface SceneSummary extends SceneSummaryInput {
  summaryId: string;
  timelineId: string;
  createdAt: string;
}

export interface WorldStateRepository extends AttemptRepository {
  getCampaignAutonomy(principalId: string, campaignId: string): CampaignAutonomy;
  setCampaignAutonomy(principalId: string, campaignId: string, input: SetCampaignAutonomyRequest): CampaignAutonomy;
  applyWorldEffects(principalId: string, input: ApplyWorldEffectsInput): ApplyWorldEffectsResult;
  getWorldStateForPrompt(
    principalId: string,
    campaignId: string,
    sessionId: string,
    audience: "player" | "gm",
    focus: { locationId: string | null; actorId: string | null },
  ): WorldStateProjection;
  /** Player-safe projection focused on the principal's own character in this room. */
  getRoomWorldState(principalId: string, campaignId: string, sessionId: string): WorldStateProjection;
  /** A player-safe recap for whoever comes back to this room; null when there is nothing to recap. */
  getStorySoFar(principalId: string, campaignId: string, sessionId: string): StorySoFar | null;
  /** Where everybody was and how they fared after each of these turns; null for whoever has no part in this room. */
  getStoryRecord(
    principalId: string,
    campaignId: string,
    sessionId: string,
    told: readonly ToldTurn[],
  ): StoryRecord | null;
  /** Everything the play screen shows beside the story; null when this principal may not see it as this hero. */
  getTableView(principalId: string, campaignId: string, sessionId: string, actorId: string): TableView | null;
  /** The sheet to play from, for whoever plays this hero or runs the game; null for everybody else. */
  getPlaySheet(principalId: string, campaignId: string, sessionId: string, actorId: string): PlaySheet | null;
  /** What this member can play here; null for everybody else. */
  getRoomSeats(principalId: string, campaignId: string, sessionId: string): RoomSeats | null;
  /** Gives a player without a hero one that nobody plays, or one they made. */
  takeRoomSeat(principalId: string, campaignId: string, sessionId: string, input: TakeSeatRequest): { actorId: string };
  /** Whether this principal plays this hero here themselves. */
  playsHeroHere(principalId: string, campaignId: string, sessionId: string, actorId: string): boolean;
  /** Names where a hero was at a moment, for a member; null where players do not know it. */
  getTurnPlaces(
    principalId: string,
    campaignId: string,
    sessionId: string,
  ): (actorId: string, at: string) => string | null;
  isNpcAvailable(campaignId: string, npcId: string): boolean;
  recordTurnAttemptRuling(principalId: string, input: RecordTurnAttemptRulingInput): TurnAttempt;
  commitTurnAttempt(
    principalId: string,
    turnId: string,
    resolve: (attempt: TurnAttempt) => {
      result: object;
      effects: readonly WorldEffect[];
      /** What the act was in the eyes of whoever is there; null when nobody could notice it. */
      deed?: DeedInput | null;
      /** A won roll stands behind the effects. */
      earned?: boolean;
    },
    /** Runs inside the first commit's transaction, after the effects; throwing rolls everything back. */
    afterEffects?: (effects: CommitTurnAttemptResult["effects"]) => void,
  ): CommitTurnAttemptResult;
  getTurnAttempt(turnId: string): TurnAttempt | null;
  tickWorldTime(
    principalId: string,
    campaignId: string,
    sessionId: string,
    fromMinutes: number,
    toMinutes: number,
    sourceId: string,
  ): WorldTickResult;
  insertSceneSummary(principalId: string, input: SceneSummaryInput): SceneSummary;
  listSceneSummaries(
    principalId: string,
    campaignId: string,
    sessionId: string,
    options?: { tier?: "scene" | "arc"; limit?: number },
  ): SceneSummary[];
}

interface AttemptRow {
  command_id: string;
  campaign_id: string;
  session_id: string;
  actor_id: string;
  turn_id: string;
  ruling_json: string;
  ruling_digest: string;
  state: "ruled" | "committed";
  result_json: string | null;
  result_digest: string | null;
  ruled_at: string;
  committed_at: string | null;
}
type StoredResult = { result: unknown; commandId: string } & Pick<ApplyWorldEffectsResult, "applied" | "rejected">;

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

export function createWorldStateRepository(
  db: DatabaseDriver.Database,
  deps: WorldStateDependencies,
  guard: () => void,
): WorldStateRepository {
  const requireMember = (principalId: string, campaignId: string) => {
    if (!isMember(db, principalId, campaignId)) throw new WorldAuthorizationError("campaign membership is required");
  };

  function getCampaignAutonomy(principalId: string, campaignId: string): CampaignAutonomy {
    guard();
    requireMember(principalId, campaignId);
    const row = db
      .prepare(
        "SELECT level,max_beats_per_turn beats,revision,updated_at updatedAt FROM campaign_autonomy WHERE campaign_id=?",
      )
      .get(campaignId) as { level: string; beats: number; revision: number; updatedAt: string } | undefined;
    return campaignAutonomySchema.parse({
      campaignId,
      level: row?.level ?? "assisted",
      maxBeatsPerTurn: row?.beats ?? 1,
      revision: row?.revision ?? 0,
      updatedAt: row?.updatedAt ?? null,
    });
  }

  const attemptOf = (turnId: string) =>
    db.prepare("SELECT * FROM turn_attempt_executions WHERE turn_id=?").get(turnId) as AttemptRow | undefined;
  const projectAttempt = (row: AttemptRow): TurnAttempt => {
    if (
      sha(row.ruling_json) !== row.ruling_digest ||
      (row.result_json !== null && sha(row.result_json) !== row.result_digest)
    )
      throw new WorldConflictError("turn attempt evidence is invalid");
    return {
      commandId: row.command_id,
      campaignId: row.campaign_id,
      sessionId: row.session_id,
      actorId: row.actor_id,
      turnId: row.turn_id,
      ruling: JSON.parse(row.ruling_json),
      state: row.state,
      result: row.result_json === null ? null : (JSON.parse(row.result_json) as StoredResult).result,
      ruledAt: row.ruled_at,
      committedAt: row.committed_at,
    };
  };
  const authorizeActor = (principalId: string, campaignId: string, actorId: string) => {
    requireMember(principalId, campaignId);
    if (!isGm(db, principalId, campaignId) && !controlsActor(db, principalId, campaignId, actorId))
      throw new WorldAuthorizationError("principal cannot act for this character");
  };

  const summaryRows = (campaignId: string, sessionId: string, tier: string | null, limit: number): SceneSummary[] =>
    (
      db
        .prepare(
          `SELECT summary_id summaryId,campaign_id campaignId,session_id sessionId,timeline_id timelineId,tier,
          first_turn_id firstTurnId,last_turn_id lastTurnId,turn_count turnCount,text,created_at createdAt
        FROM campaign_scene_summaries summary WHERE campaign_id=@campaign AND session_id=@session
          AND ${visibleSummarySql("summary", "@lineage")} AND (@tier IS NULL OR tier=@tier)
        ORDER BY created_at DESC,rowid DESC LIMIT @limit`,
        )
        .all({
          campaign: campaignId,
          session: sessionId,
          lineage: timelineLineage(db, campaignId),
          tier,
          limit,
        }) as SceneSummary[]
    ).reverse();

  function getWorldStateForPrompt(
    principalId: string,
    campaignId: string,
    sessionId: string,
    audience: "player" | "gm",
    focus: { locationId: string | null; actorId: string | null },
    /** For the players' journal: newest first, each fact saying whether it is about a person or a place. */
    journal = false,
  ): WorldStateProjection {
    guard();
    requireMember(principalId, campaignId);
    requireSession(db, campaignId, sessionId);
    if (audience === "gm" && !isGm(db, principalId, campaignId))
      throw new WorldAuthorizationError("GM authority is required");
    const all = audience === "gm" ? 1 : 0;
    const state: WorldStateProjection = { facts: [], statuses: [], clocks: [], recentSummaries: [] };
    const time = worldTimeOf(db, campaignId, sessionId);
    if (time) state.time = time;
    const fits = () => bytes(state) <= MAX_STATE_BYTES;
    const push = <T>(list: T[], item: T): boolean => {
      list.push(item);
      if (fits()) return true;
      list.pop();
      return false;
    };

    const clocks = db
      .prepare(
        `SELECT name,segments,filled,status FROM world_clocks WHERE campaign_id=? AND status='active'
        AND (?=1 OR visibility='public') ORDER BY updated_at DESC,rowid DESC LIMIT 8`,
      )
      .all(campaignId, all) as WorldStateProjection["clocks"];
    for (const clock of clocks) push(state.clocks, clock);

    const statuses = db
      .prepare(
        `SELECT entity_kind kind,entity_id id,status FROM world_entity_status WHERE campaign_id=?
        AND status NOT IN ('alive','intact','open') ORDER BY updated_at DESC,rowid DESC`,
      )
      .all(campaignId) as { kind: "npc" | "location" | "route" | "shop"; id: string; status: string }[];
    for (const row of statuses) {
      if (state.statuses.length >= 20) break;
      const entity = publicNameOf(db, campaignId, row.kind, row.id);
      if (entity && (all || !entity.hidden))
        push(state.statuses, { entity: entity.name, kind: row.kind, status: row.status });
    }

    // Newest summaries first, leaving most of the budget to facts.
    for (const summary of summaryRows(campaignId, sessionId, null, 3).reverse()) {
      const entry = { tier: summary.tier, text: summary.text.slice(0, 1200), createdAt: summary.createdAt };
      if (bytes([...state.recentSummaries, entry]) > 2400) break;
      push(state.recentSummaries, entry);
    }
    state.recentSummaries.reverse();

    const present = db
      .prepare(
        `SELECT npc_id id FROM campaign_npc_presence_v43 WHERE campaign_id=? AND session_id=? AND state='present'
        AND location_id=?`,
      )
      .all(campaignId, sessionId, focus.locationId) as { id: string }[];
    const near = new Set<string>([
      ...(focus.locationId ? [`location:${focus.locationId}`] : []),
      ...(focus.actorId ? [`actor:${focus.actorId}`] : []),
      ...present.map((row) => `npc:${row.id}`),
    ]);
    const facts = (
      db
        .prepare(
          `SELECT subject_kind kind,subject_id id,predicate,value_text value,significance FROM world_facts
          WHERE campaign_id=? AND superseded_at IS NULL AND (?=1 OR visibility='public')
          ORDER BY created_at DESC,rowid DESC`,
        )
        .all(campaignId, all) as {
        kind: WorldSubjectKind;
        id: string;
        predicate: string;
        value: string;
        significance: string;
      }[]
    )
      .map((fact) => ({
        fact,
        rank: journal ? 0 : near.has(`${fact.kind}:${fact.id}`) ? 0 : fact.significance === "major" ? 1 : 2,
      }))
      .sort((a, b) => a.rank - b.rank);
    for (const { fact } of facts) {
      const internal = { subjectKind: fact.kind, predicate: fact.predicate };
      if (
        [isPlanFact, isFateFact, isLawFact, isFightGoalFact, isDefeatFact, isCompanionFact].some((hidden) =>
          hidden(internal),
        )
      )
        continue;
      if (state.facts.length >= MAX_FACTS) break;
      const subject = publicNameOf(db, campaignId, fact.kind, fact.id);
      if (!subject || (!all && subject.hidden)) continue;
      push(state.facts, {
        subject: subject.name,
        predicate: isClueFact(fact.predicate)
          ? "clue"
          : isWantedFact(internal)
            ? "wanted"
            : isPrincipleFact(fact.predicate)
              ? "principle"
              : fact.predicate,
        value: fact.value,
        ...(journal && (fact.kind === "npc" || fact.kind === "actor")
          ? { about: "person" as const }
          : journal && fact.kind === "location"
            ? { about: "place" as const }
            : {}),
      });
    }
    return worldStateProjectionSchema.parse(state);
  }

  return {
    ...createAttemptRepository(db, deps, guard, getWorldStateForPrompt),
    getCampaignAutonomy,
    setCampaignAutonomy(principalId, campaignId, raw) {
      guard();
      const input = setCampaignAutonomyRequestSchema.parse(raw);
      return db
        .transaction(() => {
          if (!isGm(db, principalId, campaignId)) throw new WorldAuthorizationError("GM authority is required");
          if (getCampaignAutonomy(principalId, campaignId).revision !== input.expectedRevision)
            throw new WorldStaleError("autonomy revision is stale");
          db.prepare(
            `INSERT INTO campaign_autonomy VALUES(?,?,?,?,?) ON CONFLICT(campaign_id) DO UPDATE SET level=excluded.level,
            max_beats_per_turn=excluded.max_beats_per_turn,revision=excluded.revision,updated_at=excluded.updated_at`,
          ).run(campaignId, input.level, input.maxBeatsPerTurn, input.expectedRevision + 1, nowOf(deps));
          return getCampaignAutonomy(principalId, campaignId);
        })
        .immediate();
    },
    applyWorldEffects(principalId, input) {
      guard();
      return db.transaction(() => applyWorldEffectsInTransaction(db, deps, principalId, input)).immediate();
    },
    getWorldStateForPrompt,
    getStorySoFar(principalId, campaignId, sessionId) {
      guard();
      requireMember(principalId, campaignId);
      requireSession(db, campaignId, sessionId);
      return storySoFar(db, campaignId, sessionId, summaryRows(campaignId, sessionId, null, 200));
    },
    getTableView(principalId, campaignId, sessionId, actorId) {
      guard();
      // One transaction, so the whole picture is of one moment.
      return db.transaction(() => tableView(db, principalId, campaignId, sessionId, actorId, nowOf(deps)))();
    },
    getStoryRecord(principalId, campaignId, sessionId, told) {
      guard();
      return db.transaction(() => storyRecord(db, principalId, campaignId, sessionId, told))();
    },
    getRoomSeats(principalId, campaignId, sessionId) {
      guard();
      return db.transaction(() => roomSeats(db, principalId, campaignId, sessionId))();
    },
    takeRoomSeat(principalId, campaignId, sessionId, input) {
      guard();
      return db
        .transaction(() => takeSeatInTransaction(db, principalId, campaignId, sessionId, input, nowOf(deps)))
        .immediate();
    },
    playsHeroHere(principalId, campaignId, sessionId, actorId) {
      guard();
      return playsHere(db, principalId, campaignId, sessionId, actorId);
    },
    getTurnPlaces(principalId, campaignId, sessionId) {
      guard();
      requireMember(principalId, campaignId);
      return turnPlaces(db, campaignId, sessionId);
    },
    getRoomWorldState(principalId, campaignId, sessionId) {
      guard();
      const focus = db
        .prepare(
          `SELECT location.actor_id actorId,location.location_id locationId FROM campaign_actor_locations_v28 location
          JOIN campaign_actor_private_state private ON private.campaign_id=location.campaign_id AND private.actor_id=location.actor_id
          WHERE location.campaign_id=? AND location.session_id=? AND private.controller_principal_id=?
          ORDER BY location.actor_id LIMIT 1`,
        )
        .get(campaignId, sessionId, principalId) as { actorId: string; locationId: string } | undefined;
      const state = getWorldStateForPrompt(
        principalId,
        campaignId,
        sessionId,
        "player",
        { actorId: focus?.actorId ?? null, locationId: focus?.locationId ?? null },
        true,
      );
      const companions = partyCards(db, campaignId, sessionId, principalId);
      return companions.length ? { ...state, companions } : state;
    },
    getPlaySheet(principalId, campaignId, sessionId, actorId) {
      guard();
      return db.transaction(() => playSheet(db, principalId, campaignId, sessionId, actorId, nowOf(deps))).deferred();
    },
    isNpcAvailable(campaignId, npcId) {
      guard();
      return isNpcAlive(db, campaignId, npcId);
    },
    recordTurnAttemptRuling(principalId, input) {
      guard();
      const ruling = canonical(input.ruling);
      return db
        .transaction(() => {
          authorizeActor(principalId, input.campaignId, input.actorId);
          if (
            !db
              .prepare("SELECT 1 FROM adventure_turns WHERE id=? AND campaign_id=? AND session_id=? AND actor_id=?")
              .get(input.turnId, input.campaignId, input.sessionId, input.actorId)
          )
            throw new WorldUnavailableError("turn is unavailable");
          const existing = attemptOf(input.turnId);
          if (existing) {
            if (existing.ruling_digest !== sha(ruling))
              throw new WorldConflictError("turn already has a different ruling");
            return projectAttempt(existing);
          }
          db.prepare("INSERT INTO turn_attempt_executions VALUES(?,?,?,?,?,?,?,'ruled',NULL,NULL,?,NULL)").run(
            newId(deps),
            input.campaignId,
            input.sessionId,
            input.actorId,
            input.turnId,
            ruling,
            sha(ruling),
            nowOf(deps),
          );
          return projectAttempt(attemptOf(input.turnId)!);
        })
        .immediate();
    },
    commitTurnAttempt(principalId, turnId, resolve, afterEffects) {
      guard();
      return db
        .transaction(() => {
          const row = attemptOf(turnId);
          if (!row) throw new WorldUnavailableError("turn attempt has no ruling");
          authorizeActor(principalId, row.campaign_id, row.actor_id);
          if (row.state === "committed") {
            const attempt = projectAttempt(row);
            const stored = JSON.parse(row.result_json!) as StoredResult;
            const effects = {
              commandId: stored.commandId,
              applied: stored.applied,
              rejected: stored.rejected,
              replayed: true,
            };
            return { attempt, result: stored.result, effects, replayed: true };
          }
          const outcome = resolve(projectAttempt(row));
          const effects = applyWorldEffectsInTransaction(db, deps, principalId, {
            campaignId: row.campaign_id,
            sessionId: row.session_id,
            actorId: row.actor_id,
            origin: "player-attempt",
            sourceId: turnId,
            idempotencyKey: `attempt:${turnId}`,
            effects: outcome.effects,
            deed: outcome.deed ?? null,
            earned: outcome.earned ?? false,
          });
          const stored = canonical({
            result: outcome.result,
            commandId: effects.commandId,
            applied: effects.applied,
            rejected: effects.rejected,
          });
          db.prepare(
            "UPDATE turn_attempt_executions SET state='committed',result_json=?,result_digest=?,committed_at=? WHERE turn_id=?",
          ).run(stored, sha(stored), nowOf(deps), turnId);
          afterEffects?.(effects);
          const attempt = projectAttempt(attemptOf(turnId)!);
          return { attempt, result: attempt.result, effects, replayed: false };
        })
        .immediate();
    },
    getTurnAttempt(turnId) {
      guard();
      const row = attemptOf(turnId);
      return row ? projectAttempt(row) : null;
    },
    tickWorldTime(principalId, campaignId, sessionId, fromMinutes, toMinutes, sourceId) {
      guard();
      return db
        .transaction(() =>
          tickWorldTimeInTransaction(db, deps, principalId, {
            campaignId,
            sessionId,
            fromMinutes,
            toMinutes,
            sourceId,
          }),
        )
        .immediate();
    },
    insertSceneSummary(principalId, input) {
      guard();
      return db
        .transaction(() => {
          requireMember(principalId, input.campaignId);
          requireSession(db, input.campaignId, input.sessionId);
          const find = () =>
            db
              .prepare(
                `SELECT summary_id summaryId,campaign_id campaignId,session_id sessionId,timeline_id timelineId,tier,
                first_turn_id firstTurnId,last_turn_id lastTurnId,turn_count turnCount,text,created_at createdAt
              FROM campaign_scene_summaries WHERE campaign_id=? AND session_id=? AND tier=? AND last_turn_id=?`,
              )
              .get(input.campaignId, input.sessionId, input.tier, input.lastTurnId) as SceneSummary | undefined;
          const existing = find();
          if (existing) return existing;
          // A summary written while the campaign was rewound would describe events that no longer happened.
          if (
            db
              .prepare(
                `SELECT 1 FROM adventure_turns turn WHERE id=? AND campaign_id=? AND NOT ${visibleTurnSql("turn", "?")}`,
              )
              .get(input.lastTurnId, input.campaignId, timelineLineage(db, input.campaignId))
          )
            throw new WorldConflictError("summary describes a rewound timeline");
          db.prepare("INSERT INTO campaign_scene_summaries VALUES(?,?,?,?,?,?,?,?,?,?)").run(
            newId(deps),
            input.campaignId,
            input.sessionId,
            activeTimelineId(db, input.campaignId),
            input.tier,
            input.firstTurnId,
            input.lastTurnId,
            input.turnCount,
            input.text,
            nowOf(deps),
          );
          return find()!;
        })
        .immediate();
    },
    listSceneSummaries(principalId, campaignId, sessionId, options = {}) {
      guard();
      requireMember(principalId, campaignId);
      return summaryRows(campaignId, sessionId, options.tier ?? null, Math.min(Math.max(options.limit ?? 50, 1), 200));
    },
  };
}
