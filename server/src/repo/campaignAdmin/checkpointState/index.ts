/**
 * Checkpoint world state: capture one snapshot per domain when a checkpoint is made, and later set
 * every current projection back to it with compensating writes. A restore is verified domain by
 * domain before it may commit, so it either restores everything it covers or nothing.
 */
import type DatabaseDriver from "better-sqlite3";
import { resourceIdSchema } from "@velvet/contracts";
import { systemRuntime, type Clock, type IdGenerator, type RandomNumberGenerator } from "../../../runtime.js";
import { HISTORY_MARKS_DOMAIN, historyMarks } from "../../campaign/timelineLineage.js";
import { createEncounterRepository } from "../../encounterRepo.js";
import { createNpcPresenceRepository } from "../../world/npcPresenceRepo.js";
import { createWorldWriteRepository } from "../../world/worldWriteRepo.js";
import { canonical, sha } from "../../worldState/worldEffects.js";
import { TABLE_DOMAINS, type Row, type TableDomain } from "./tables.js";

export interface CheckpointStateDependencies {
  clock: Clock;
  ids: IdGenerator;
  rng?: RandomNumberGenerator;
}

export class CheckpointRestoreError extends Error {}

type Snapshot = Map<string, Row[]>;

/** Domains that need more than a row-by-row copy. */
const CUSTOM_DOMAINS: Record<string, string> = {
  npc_presence: `SELECT session_id,npc_id,state,CASE state WHEN 'present' THEN location_id END location_id
    FROM campaign_npc_presence_v43 WHERE campaign_id=? AND state='present' ORDER BY session_id,npc_id`,
  world_facts: `SELECT subject_kind,subject_id,predicate,value_text,visibility,significance,created_at
    FROM world_facts WHERE campaign_id=? AND superseded_at IS NULL ORDER BY subject_kind,subject_id,predicate`,
  wallets: `SELECT actor_id,currency_code,balance_minor FROM rpg_wallets_v25
    WHERE campaign_id=? AND balance_minor<>0 ORDER BY actor_id,currency_code`,
  faction_reputation: `SELECT faction_id,actor_id,sum(delta) total FROM (
      SELECT campaign_id,faction_id,actor_id,delta FROM campaign_reputation_ledger_v28
      UNION ALL SELECT campaign_id,faction_id,actor_id,delta FROM campaign_faction_reputation_v32)
    WHERE campaign_id=? GROUP BY faction_id,actor_id HAVING sum(delta)<>0 ORDER BY faction_id,actor_id`,
  quest_journal: "SELECT entry_id FROM quest_journal_v33 WHERE campaign_id=? ORDER BY entry_id",
  reward_bundles: "SELECT reward_bundle_id FROM reward_bundle WHERE campaign_id=? ORDER BY reward_bundle_id",
  open_encounters: `SELECT encounter_id,status FROM encounter
    WHERE campaign_id=? AND status IN ('preparing','active') ORDER BY encounter_id`,
  companions: "SELECT npc_id,state FROM campaign_companions_v45 WHERE campaign_id=? ORDER BY npc_id",
};

const rowsOf = (db: DatabaseDriver.Database, sql: string, campaignId: string) =>
  db.prepare(sql).all(campaignId) as Row[];
const tableRows = (db: DatabaseDriver.Database, domain: TableDomain, campaignId: string) =>
  rowsOf(db, domain.select ?? `SELECT * FROM ${domain.table} WHERE campaign_id=?`, campaignId);
const keyOf = (row: Row, key: readonly string[]) => JSON.stringify(key.map((column) => row[column]));
const pick = (row: Row, columns: readonly string[]) =>
  Object.fromEntries(columns.map((column) => [column, row[column]]));

/** The comparable state of one table domain: what "really back as it was" means. */
const projected = (domain: TableDomain, rows: readonly Row[]): string =>
  canonical(
    rows
      .filter((row) => !domain.neutral?.(row))
      .map((row) => [keyOf(row, domain.key), pick(row, domain.state)] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );

function readState(db: DatabaseDriver.Database, campaignId: string): Snapshot {
  return new Map<string, Row[]>([
    ...TABLE_DOMAINS.map((domain) => [domain.table, tableRows(db, domain, campaignId)] as const),
    ...Object.entries(CUSTOM_DOMAINS).map(([name, sql]) => [name, rowsOf(db, sql, campaignId)] as const),
  ]);
}

export function captureCheckpointState(db: DatabaseDriver.Database, campaignId: string, checkpointId: string): void {
  const insert = db.prepare("INSERT INTO campaign_checkpoint_state_snapshots VALUES(?,?,?,?)");
  const save = (domain: string, rows: unknown) => {
    const json = canonical(rows);
    insert.run(checkpointId, domain, json, sha(json));
  };
  for (const [domain, rows] of readState(db, campaignId)) save(domain, rows);
  save(HISTORY_MARKS_DOMAIN, [historyMarks(db, campaignId)]);
}

export const hasCheckpointState = (db: DatabaseDriver.Database, checkpointId: string): boolean =>
  Boolean(db.prepare("SELECT 1 FROM campaign_checkpoint_state_snapshots WHERE checkpoint_id=?").get(checkpointId));

function loadState(db: DatabaseDriver.Database, checkpointId: string): Snapshot {
  const stored = new Map(
    (
      db
        .prepare("SELECT domain,rows_json json,digest FROM campaign_checkpoint_state_snapshots WHERE checkpoint_id=?")
        .all(checkpointId) as { domain: string; json: string; digest: string }[]
    ).map((row) => [row.domain, row]),
  );
  const domains = [...TABLE_DOMAINS.map((domain) => domain.table), ...Object.keys(CUSTOM_DOMAINS)];
  return new Map(
    domains.map((domain) => {
      const row = stored.get(domain);
      if (!row)
        throw new CheckpointRestoreError("this checkpoint has no complete world snapshot and cannot be rewound to");
      const rows: unknown = JSON.parse(row.json);
      if (sha(row.json) !== row.digest || !Array.isArray(rows))
        throw new CheckpointRestoreError(`checkpoint snapshot of ${domain} is damaged`);
      return [domain, rows as Row[]];
    }),
  );
}

interface Restore {
  db: DatabaseDriver.Database;
  deps: CheckpointStateDependencies;
  campaignId: string;
  timelineId: string;
  gm: string;
  commandId: string;
  at: string;
  snapshot: Snapshot;
  current: Snapshot;
}
const newId = (restore: Restore) => resourceIdSchema.parse(restore.deps.ids.nextId());

/** Ends an active fight and abandons prepared ones through their ordinary commands. */
function closeEncounters(restore: Restore): void {
  const { db, deps, campaignId, gm, commandId } = restore;
  const encounters = createEncounterRepository(
    db,
    { clock: deps.clock, ids: deps.ids, rng: deps.rng ?? systemRuntime.rng },
    () => {},
  );
  const preparedThen = new Set(restore.snapshot.get("open_encounters")!.map((row) => row.encounter_id));
  const open = db
    .prepare(
      `SELECT encounter.encounter_id id,encounter.status,root.revision FROM encounter
      JOIN combat_mutation_revisions_v27 root ON root.encounter_id=encounter.encounter_id
      WHERE encounter.campaign_id=? AND encounter.status IN ('preparing','active')`,
    )
    .all(campaignId) as { id: string; status: string; revision: number }[];
  for (const encounter of open) {
    const input = { expectedRevision: encounter.revision, idempotencyKey: `rewind:${commandId}` };
    if (encounter.status === "active") encounters.endCombat(gm, encounter.id, input);
    else if (!preparedThen.has(encounter.id)) encounters.cancelPreparingEncounter(gm, encounter.id, input);
  }
}

/** Marks what append-only tables gained since the checkpoint, so read paths stop offering it. */
function hideLaterRecords(restore: Restore): void {
  const { db, campaignId } = restore;
  const insert = db.prepare("INSERT OR IGNORE INTO campaign_rewound_records VALUES(?,?,?)");
  for (const [domain, kind, column] of [
    ["quest_journal", "quest-journal", "entry_id"],
    ["reward_bundles", "reward-bundle", "reward_bundle_id"],
  ] as const) {
    const then = new Set(restore.snapshot.get(domain)!.map((row) => row[column]));
    for (const row of rowsOf(db, CUSTOM_DOMAINS[domain]!, campaignId))
      if (!then.has(row[column]!)) insert.run(campaignId, kind, row[column]);
  }
  // Fights of the abandoned timeline owe no world outcome on the new one.
  for (const row of rowsOf(db, "SELECT encounter_id FROM encounter WHERE campaign_id=?", campaignId))
    insert.run(campaignId, "encounter", row.encounter_id);
}

const where = (columns: readonly string[]) => columns.map((column) => `${column} IS ?`).join(" AND ");
function updateRow(restore: Restore, domain: TableDomain, row: Row, values: Row): void {
  const columns = Object.keys(values);
  restore.db
    .prepare(
      `UPDATE ${domain.table} SET ${columns.map((column) => `${column}=?`).join(",")} WHERE ${where(domain.key)}${scopeOf(domain)}`,
    )
    .run(
      ...columns.map((column) => values[column]),
      ...domain.key.map((column) => row[column]),
      ...(scopeOf(domain) ? [restore.campaignId] : []),
    );
}
/** Tables with their own campaign column are always filtered by it as well. */
const scopeOf = (domain: TableDomain) => (domain.select ? "" : " AND campaign_id=?");

function deleteRow(restore: Restore, domain: TableDomain, row: Row): void {
  restore.db
    .prepare(`DELETE FROM ${domain.table} WHERE ${where(domain.key)}${scopeOf(domain)}`)
    .run(...domain.key.map((column) => row[column]), ...(scopeOf(domain) ? [restore.campaignId] : []));
}

/** All removals first (children are listed before parents), then writes in the opposite order. */
function restoreTables(restore: Restore): void {
  const { db, campaignId, at } = restore;
  const plan = TABLE_DOMAINS.map((domain) => ({
    domain,
    then: new Map(restore.snapshot.get(domain.table)!.map((row) => [keyOf(row, domain.key), row])),
    now: new Map(tableRows(db, domain, campaignId).map((row) => [keyOf(row, domain.key), row])),
  }));
  const differs = (domain: TableDomain, row: Row, wanted: Row) =>
    domain.state.some((column) => row[column] !== wanted[column]);
  for (const { domain, then, now } of plan)
    for (const [key, row] of now) {
      const wanted = then.get(key);
      if (wanted) {
        if (domain.replace && differs(domain, row, wanted)) {
          deleteRow(restore, domain, row);
          now.delete(key);
        } else if (domain.release && differs(domain, row, wanted)) updateRow(restore, domain, row, domain.release);
      } else if (domain.extra === "delete") deleteRow(restore, domain, row);
      else if (domain.extra !== "keep" && !domain.neutral?.(row))
        updateRow(restore, domain, row, { ...domain.extra(at), ...domain.touch?.(row, at) });
    }
  for (const { domain, then, now } of plan.reverse())
    for (const [key, wanted] of then) {
      const row = now.get(key);
      if (!row) {
        const columns = Object.keys(wanted);
        db.prepare(`INSERT INTO ${domain.table}(${columns.join(",")}) VALUES(${columns.map(() => "?").join(",")})`).run(
          ...columns.map((column) => wanted[column]),
        );
      } else if (differs(domain, row, wanted)) {
        // Everything the snapshot holds goes back, then revisions and timestamps move forward.
        const values = Object.fromEntries(Object.entries(wanted).filter(([column]) => !domain.key.includes(column)));
        updateRow(restore, domain, row, { ...values, ...domain.touch?.(row, at) });
      }
    }
}

function restorePresence(restore: Restore): void {
  const { db, deps, campaignId, gm } = restore;
  const key = ["session_id", "npc_id"] as const;
  const then = new Map(restore.snapshot.get("npc_presence")!.map((row) => [keyOf(row, key), row]));
  const now = new Map(rowsOf(db, CUSTOM_DOMAINS.npc_presence!, campaignId).map((row) => [keyOf(row, key), row]));
  const presence = createNpcPresenceRepository(db, deps, () => {});
  for (const id of new Set([...then.keys(), ...now.keys()])) {
    const wanted = then.get(id);
    const current = now.get(id);
    if (wanted?.location_id === current?.location_id && Boolean(wanted) === Boolean(current)) continue;
    const row = (wanted ?? current)!;
    const sessionId = String(row.session_id);
    const revision =
      (
        db
          .prepare("SELECT revision FROM npc_presence_session_revisions_v43 WHERE campaign_id=? AND session_id=?")
          .get(campaignId, sessionId) as { revision: number } | undefined
      )?.revision ?? 0;
    presence.mutateNpcPresence(gm, {
      campaignId,
      sessionId,
      npcId: String(row.npc_id),
      expectedRevision: revision,
      idempotencyKey: `rewind:${newId(restore)}`,
      mutation: wanted
        ? { kind: current ? "move" : "place", locationId: String(wanted.location_id) }
        : { kind: "remove" },
    });
  }
}

/** Facts are never edited: later ones are superseded and earlier ones asserted again as new rows. */
function restoreFacts(restore: Restore): void {
  const { db, campaignId, commandId, at } = restore;
  const key = ["subject_kind", "subject_id", "predicate"] as const;
  const same = (a: Row, b: Row) =>
    a.value_text === b.value_text && a.visibility === b.visibility && a.significance === b.significance;
  const then = new Map(restore.snapshot.get("world_facts")!.map((row) => [keyOf(row, key), row]));
  const now = new Map(rowsOf(db, CUSTOM_DOMAINS.world_facts!, campaignId).map((row) => [keyOf(row, key), row]));
  const supersede = db.prepare(
    `UPDATE world_facts SET superseded_by_command_id=?,superseded_at=?
    WHERE campaign_id=? AND subject_kind=? AND subject_id=? AND predicate=? AND superseded_at IS NULL`,
  );
  for (const [id, row] of now) {
    const wanted = then.get(id);
    if (!wanted || !same(row, wanted))
      supersede.run(commandId, at, campaignId, row.subject_kind, row.subject_id, row.predicate);
  }
  for (const [id, wanted] of then) {
    const row = now.get(id);
    if (row && same(row, wanted)) continue;
    db.prepare("INSERT INTO world_facts VALUES(?,?,?,?,?,?,?,?,?,?,NULL,NULL)").run(
      newId(restore),
      campaignId,
      wanted.subject_kind,
      wanted.subject_id,
      wanted.predicate,
      wanted.value_text,
      wanted.visibility,
      wanted.significance,
      commandId,
      wanted.created_at,
    );
  }
}

/** The currency ledger is append-only: balances move back by a compensating entry. */
function restoreWallets(restore: Restore): void {
  const { db, campaignId, at } = restore;
  const key = ["actor_id", "currency_code"] as const;
  const then = new Map(restore.snapshot.get("wallets")!.map((row) => [keyOf(row, key), row]));
  const wallets = rowsOf(
    db,
    "SELECT actor_id,currency_code,balance_minor,updated_at FROM rpg_wallets_v25 WHERE campaign_id=?",
    campaignId,
  );
  for (const wallet of wallets) {
    const target = Number(then.get(keyOf(wallet, key))?.balance_minor ?? 0);
    const delta = target - Number(wallet.balance_minor);
    if (delta === 0) continue;
    db.prepare(
      "UPDATE rpg_wallets_v25 SET balance_minor=?,updated_at=? WHERE campaign_id=? AND actor_id=? AND currency_code=?",
    ).run(target, wallet.updated_at! > at ? wallet.updated_at : at, campaignId, wallet.actor_id, wallet.currency_code);
    db.prepare("INSERT INTO rpg_currency_ledger_v25 VALUES(?,?,?,?,?,?,?,?,?)").run(
      newId(restore),
      campaignId,
      wallet.actor_id,
      wallet.currency_code,
      delta,
      "campaign rewind",
      "campaign-rewind",
      restore.commandId,
      at,
    );
  }
}

function restoreReputation(restore: Restore): void {
  const { db, deps, campaignId, gm } = restore;
  const key = ["faction_id", "actor_id"] as const;
  const then = new Map(restore.snapshot.get("faction_reputation")!.map((row) => [keyOf(row, key), row]));
  const now = new Map(rowsOf(db, CUSTOM_DOMAINS.faction_reputation!, campaignId).map((row) => [keyOf(row, key), row]));
  const world = createWorldWriteRepository(db, { ...deps, guard: () => {} });
  for (const id of new Set([...then.keys(), ...now.keys()])) {
    const row = (then.get(id) ?? now.get(id))!;
    const delta = Number(then.get(id)?.total ?? 0) - Number(now.get(id)?.total ?? 0);
    for (let left = delta; left !== 0;) {
      const step = Math.max(-10_000, Math.min(10_000, left));
      const revision =
        (
          db.prepare("SELECT revision FROM world_narrative_revisions_v32 WHERE campaign_id=?").get(campaignId) as
            { revision: number } | undefined
        )?.revision ?? 0;
      world.changeFactionReputation(gm, String(row.faction_id), {
        subjectActorId: String(row.actor_id),
        delta: step,
        reason: "campaign rewind",
        expectedRevision: revision,
        idempotencyKey: `rewind:${newId(restore)}`,
      });
      left -= step;
    }
  }
}

/** Progression reads require a command and matching snapshots for the revision they are on. */
function auditProgression(restore: Restore): void {
  const { db, campaignId, commandId, at, gm } = restore;
  const before = new Map(
    restore.current.get("character_progression_v23")!.map((row) => [row.campaign_character_id, row.revision]),
  );
  const rows = rowsOf(db, "SELECT * FROM character_progression_v23 WHERE campaign_id=?", campaignId);
  for (const row of rows) {
    if (before.get(row.campaign_character_id!) === row.revision) continue;
    const id = newId(restore);
    const request = canonical({ rewind: commandId, level: row.level, totalXp: row.total_xp });
    db.prepare(
      `INSERT INTO character_progression_commands_v23(campaign_character_id,command_id,campaign_id,actor_principal_id,
      idempotency_key,type,expected_revision,requested_json,request_digest,proposed_result_json,created_at)
      VALUES(?,?,?,?,?,'correct-xp',?,?,?,'{}',?)`,
    ).run(
      row.campaign_character_id,
      id,
      campaignId,
      gm,
      `rewind:${id}`,
      Number(row.revision) - 1,
      request,
      sha(request),
      at,
    );
    // Pending choices are those of the restored level, as recorded at the latest revision of that level.
    const pending = db
      .prepare(
        `SELECT pending.pending_json json,pending.pending_digest digest FROM character_progression_pending_snapshots_v24 pending
        JOIN character_progression_snapshots_v23 snapshot ON snapshot.campaign_character_id=pending.campaign_character_id
          AND snapshot.revision=pending.revision
        WHERE pending.campaign_character_id=? AND json_extract(snapshot.snapshot_json,'$.level')=?
          AND json_extract(snapshot.snapshot_json,'$.totalXp')=? AND json_extract(snapshot.snapshot_json,'$.milestoneCount')=?
        ORDER BY pending.revision DESC LIMIT 1`,
      )
      .get(row.campaign_character_id, row.level, row.total_xp, row.milestone_count) as
      { json: string; digest: string } | undefined;
    if (!pending) throw new CheckpointRestoreError("character progression cannot be rewound to this checkpoint");
    db.prepare(
      `INSERT INTO character_progression_pending_snapshots_v24(campaign_character_id,revision,command_id,pending_json,
      pending_digest,created_at) VALUES(?,?,?,?,?,?)`,
    ).run(row.campaign_character_id, row.revision, id, pending.json, pending.digest, at);
    db.prepare(
      `INSERT INTO character_progression_snapshots_v23(campaign_character_id,revision,command_id,snapshot_json,created_at)
      VALUES(?,?,?,?,?)`,
    ).run(
      row.campaign_character_id,
      row.revision,
      id,
      canonical({
        campaignCharacterId: row.campaign_character_id,
        level: row.level,
        totalXp: row.total_xp,
        milestoneCount: row.milestone_count,
        revision: row.revision,
        derived: JSON.parse(String(row.derived_json)),
      }),
      at,
    );
  }
}

/**
 * Every per-domain revision moves forward, so clients holding older ones get a conflict. Presence is
 * left out: its revision counts its own commands, and its writer advances it for each NPC restored.
 */
function advanceRevisions(restore: Restore): void {
  const { db, campaignId, at } = restore;
  for (const table of ["rpg_m15_mutation_revisions_v25", "rpg_m16_mutation_revisions_v26"]) {
    db.prepare(`UPDATE ${table} SET revision=revision+1,updated_at=max(updated_at,?) WHERE campaign_id=?`).run(
      at,
      campaignId,
    );
    db.prepare(
      `INSERT INTO ${table}(campaign_id,actor_id,revision,updated_at) SELECT campaign_id,id,1,? FROM campaign_actors actor
      WHERE campaign_id=? AND NOT EXISTS(SELECT 1 FROM ${table} root WHERE root.campaign_id=actor.campaign_id AND root.actor_id=actor.id)`,
    ).run(at, campaignId);
  }
  for (const table of [
    "world_mutation_revisions_v28",
    "world_narrative_revisions_v32",
    "quest_domain_revisions_v33",
    "story_campaign_revisions_v34",
  ])
    db.prepare(`UPDATE ${table} SET revision=revision+1,updated_at=max(updated_at,?) WHERE campaign_id=?`).run(
      at,
      campaignId,
    );
}

/**
 * Records the rewind in the world ledger of every room and restarts world ticks from the restored
 * clock. Returns the command id that new facts and statuses cite.
 */
function recordWorldCommands(restore: Restore): void {
  const { db, campaignId, timelineId, commandId, at } = restore;
  const sessions = db
    .prepare("SELECT session_id id FROM campaign_sessions WHERE campaign_id=? ORDER BY session_id")
    .all(campaignId) as { id: string }[];
  const insert = db.prepare("INSERT INTO world_effect_commands VALUES(?,?,?,?,NULL,?,?,?,?,?,'{}',?)");
  const add = (id: string, sessionId: string, origin: string, key: string, request: object) => {
    const json = canonical(request);
    insert.run(id, campaignId, sessionId, timelineId, origin, commandId, key, json, sha(json), at);
  };
  sessions.forEach((session, index) => {
    if (index === 0) add(commandId, session.id, "gm", `rewind:${commandId}`, { rewind: commandId });
    const elapsed = restore.snapshot.get("world_expeditions_v60")!.find((row) => row.session_id === session.id);
    add(newId(restore), session.id, "world-tick", `world-tick:rewind:${commandId}:${session.id}`, {
      sessionId: session.id,
      toMinutes: Number(elapsed?.elapsed_minutes ?? 0),
    });
  });
}

/** Human-readable limits of this particular rewind. */
function notRestored(restore: Restore): string[] {
  const notes = [
    "Characters, places, quests and storylines that were added to the campaign after the checkpoint still exist.",
    "The story transcript and recall keep everything up to the checkpoint; turns played after it are no longer shown.",
  ];
  if (restore.snapshot.get("open_encounters")!.some((row) => row.status === "active"))
    notes.push("The fight that was in progress at the checkpoint is not resumed.");
  if (canonical(restore.snapshot.get("companions")) !== canonical(restore.current.get("companions")))
    notes.push("Companions who joined or left the party after the checkpoint are not changed back.");
  return notes;
}

function verify(restore: Restore): void {
  const restored = readState(restore.db, restore.campaignId);
  for (const domain of TABLE_DOMAINS) {
    const before = restore.snapshot.get(domain.table)!;
    const existed = new Set(before.map((row) => keyOf(row, domain.key)));
    // What is kept although it came later, such as the road to a new place, has nothing to go back to.
    const after = restored
      .get(domain.table)!
      .filter((row) => domain.extra !== "keep" || existed.has(keyOf(row, domain.key)));
    if (projected(domain, after) !== projected(domain, before))
      throw new CheckpointRestoreError(`${domain.table} could not be restored`);
  }
  for (const name of ["npc_presence", "wallets", "faction_reputation", "world_facts"]) {
    const strip = (rows: Row[]) => canonical(rows.map(({ created_at: _createdAt, ...row }) => row));
    if (strip(restored.get(name)!) !== strip(restore.snapshot.get(name)!))
      throw new CheckpointRestoreError(`${name} could not be restored`);
  }
}

/**
 * Sets the campaign's current state back to a checkpoint. Call inside an immediate transaction that
 * has already made the forked timeline active.
 */
export function restoreCheckpointState(
  db: DatabaseDriver.Database,
  deps: CheckpointStateDependencies,
  input: { campaignId: string; checkpointId: string; timelineId: string; gm: string; commandId: string; at: string },
): { restored: string[]; notRestored: string[] } {
  const restore: Restore = {
    ...input,
    db,
    deps,
    snapshot: loadState(db, input.checkpointId),
    current: new Map(),
  };
  closeEncounters(restore);
  restore.current = readState(db, input.campaignId);
  db.prepare("INSERT INTO campaign_restore_windows VALUES(?)").run(input.campaignId);
  recordWorldCommands(restore);
  hideLaterRecords(restore);
  // Statuses go back before presence, which refuses to place an NPC who is still dead.
  restoreTables(restore);
  restorePresence(restore);
  restoreFacts(restore);
  restoreWallets(restore);
  restoreReputation(restore);
  auditProgression(restore);
  advanceRevisions(restore);
  verify(restore);
  db.prepare("DELETE FROM campaign_restore_windows WHERE campaign_id=?").run(input.campaignId);
  return {
    restored: [
      "health, resources, attributes and conditions",
      "inventory, equipment, money and shop stock",
      "character levels and experience",
      "where characters and NPCs are, and who is alive",
      "relationships, factions and reputation",
      "places, routes, world facts, clocks, scheduled events and time",
      "quest and story progress",
    ],
    notRestored: notRestored(restore),
  };
}
