import { createHash } from "node:crypto";
import type DatabaseDriver from "better-sqlite3";
import {
  WORLD_ENTITY_STATUSES,
  resourceIdSchema,
  utcIsoTimestampSchema,
  worldEffectSchema,
  MAX_WORLD_EFFECTS,
  type ScheduledWorldEffect,
  type WorldEffect,
  type WorldVisibility,
} from "@velvet/contracts";
import { systemRuntime, type RandomNumberGenerator } from "../../runtime.js";
import { createEncounterRepository } from "../encounterRepo.js";
import { createInventoryRepository } from "../inventoryRepo.js";
import { getM15ActorRevision } from "../actorResource/m15Protocol.js";
import { createNpcPresenceRepository } from "../world/npcPresenceRepo.js";
import { createWorldWriteRepository, type WorldDependencies } from "../world/worldWriteRepo.js";
import { WorldAuthorizationError, WorldConflictError, WorldUnavailableError } from "../world/worldErrors.js";
import { publicNameOf } from "./worldStateNames.js";

export type WorldStateDependencies = WorldDependencies & { rng?: RandomNumberGenerator };
export type WorldEffectOrigin = "player-attempt" | "director" | "combat" | "world-tick" | "reconcile" | "gm";

export interface ApplyWorldEffectsInput {
  campaignId: string;
  sessionId: string;
  actorId: string | null;
  origin: WorldEffectOrigin;
  sourceId: string;
  idempotencyKey: string;
  /** Each entry is validated individually; invalid entries are rejected, not fatal. */
  effects: readonly WorldEffect[];
}
export interface AppliedWorldEffect {
  effect: WorldEffect;
  /** Player-safe text with public names; null when the change must not be shown. */
  summary: string | null;
}
export interface RejectedWorldEffect {
  effect: WorldEffect;
  reason: string;
  /** Present when the player should be told: player-safe text for the receipt. */
  playerNotice?: string;
}
export interface ApplyWorldEffectsResult {
  commandId: string;
  applied: AppliedWorldEffect[];
  rejected: RejectedWorldEffect[];
  replayed: boolean;
}
export interface WorldTickResult extends ApplyWorldEffectsResult {
  fired: { eventId: string; summary: string | null }[];
  completedClocks: { clockId: string; summary: string | null }[];
}

export const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  );
export const sha = (text: string) => createHash("sha256").update(text).digest("hex");

export const isMember = (db: DatabaseDriver.Database, principalId: string, campaignId: string) =>
  Boolean(
    db
      .prepare("SELECT 1 FROM campaign_memberships WHERE campaign_id=? AND principal_id=?")
      .get(campaignId, principalId),
  );
export const isGm = (db: DatabaseDriver.Database, principalId: string, campaignId: string) =>
  Boolean(
    db
      .prepare("SELECT 1 FROM campaign_memberships WHERE campaign_id=? AND principal_id=? AND role IN ('owner','gm')")
      .get(campaignId, principalId),
  );
export const controlsActor = (db: DatabaseDriver.Database, principalId: string, campaignId: string, actorId: string) =>
  Boolean(
    db
      .prepare(
        "SELECT 1 FROM campaign_actor_private_state WHERE campaign_id=? AND actor_id=? AND controller_principal_id=?",
      )
      .get(campaignId, actorId, principalId),
  );
export function requireSession(db: DatabaseDriver.Database, campaignId: string, sessionId: string): void {
  if (!db.prepare("SELECT 1 FROM campaign_sessions WHERE campaign_id=? AND session_id=?").get(campaignId, sessionId))
    throw new WorldUnavailableError("session does not belong to campaign");
}
export function activeTimelineId(db: DatabaseDriver.Database, campaignId: string): string {
  const row = db.prepare("SELECT active_timeline_id id FROM campaigns WHERE id=?").get(campaignId) as
    { id: string } | undefined;
  if (!row) throw new WorldUnavailableError("campaign is unavailable");
  return row.id;
}
export const nowOf = (deps: WorldDependencies) => utcIsoTimestampSchema.parse(deps.clock.now().toISOString());
export const newId = (deps: WorldDependencies) => resourceIdSchema.parse(deps.ids.nextId());

export const worldSlug = (text: string, max: number): string => {
  const slug = text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, max)
    .replace(/^-+|-+$/g, "");
  return slug || sha(text).slice(0, 12);
};

export const elapsedMinutes = (db: DatabaseDriver.Database, campaignId: string, sessionId: string): number =>
  (
    db
      .prepare("SELECT elapsed_minutes value FROM world_expeditions_v60 WHERE campaign_id=? AND session_id=?")
      .get(campaignId, sessionId) as { value: number } | undefined
  )?.value ?? 0;

export const isNpcAlive = (db: DatabaseDriver.Database, campaignId: string, npcId: string): boolean =>
  Boolean(
    db
      .prepare(
        `SELECT 1 FROM campaign_npcs_v28 npc WHERE npc.campaign_id=? AND npc.npc_id=? AND NOT EXISTS(
          SELECT 1 FROM world_entity_status status WHERE status.campaign_id=npc.campaign_id
            AND status.entity_kind='npc' AND status.entity_id=npc.npc_id AND status.status<>'alive')`,
      )
      .get(campaignId, npcId),
  );

/** A reason an individual effect cannot be committed. */
class EffectRejected extends Error {
  constructor(
    reason: string,
    readonly playerNotice?: string,
  ) {
    super(reason);
  }
}
const reject = (reason: string, playerNotice?: string): never => {
  throw new EffectRejected(reason, playerNotice);
};

/** An unequipped, mundane item cheaper than this may leave the pack by ruling. */
const IMPORTANT_ITEM_GOLD = 10;

/**
 * The confirmation policy counts any dropped or given item as `important-item-loss`. A ruling cannot
 * ask for confirmation, so only items that are equipped, magical or worth 10 gold or more are held
 * back. The catalog records no rarity; rare items are caught by their magic binding or their price.
 */
function isImportantItem(
  db: DatabaseDriver.Database,
  entry: { packId: string; packVersion: string; definitionId: string; equipped: number },
): boolean {
  if (entry.equipped) return true;
  const definition = (packId: string, packVersion: string, kind: string, id: string) => {
    const row = db
      .prepare(
        `SELECT definition_json json FROM rpg_catalog_definitions
        WHERE pack_id=? AND pack_version=? AND kind=? AND definition_id=?`,
      )
      .get(packId, packVersion, kind, id) as { json: string } | undefined;
    return row
      ? (JSON.parse(row.json) as {
          mechanics?: {
            magic?: unknown;
            price?: { amount: number; currency: { packId: string; packVersion: string; definitionId: string } };
            minorPerMajor?: number;
          };
        })
      : null;
  };
  const mechanics = definition(entry.packId, entry.packVersion, "item", entry.definitionId)?.mechanics;
  // An item whose definition cannot be read is not assumed to be worthless.
  if (!mechanics?.price || mechanics.magic) return true;
  const { amount, currency } = mechanics.price;
  const perGold = definition(currency.packId, currency.packVersion, "currency", currency.definitionId)?.mechanics
    ?.minorPerMajor;
  return amount / (perGold ?? 1) >= IMPORTANT_ITEM_GOLD;
}

/** At `full` the player has delegated item loss; below it a ruling may not spend what matters. */
const mayTakeImportantItems = (db: DatabaseDriver.Database, campaignId: string): boolean =>
  (
    db.prepare("SELECT level FROM campaign_autonomy WHERE campaign_id=?").get(campaignId) as
      { level: string } | undefined
  )?.level === "full";

interface Scope {
  db: DatabaseDriver.Database;
  deps: WorldStateDependencies;
  campaignId: string;
  sessionId: string;
  actorId: string | null;
  origin: WorldEffectOrigin;
  commandId: string;
  sourceId: string;
  at: string;
  /** Extra player-facing consequences produced while applying an effect (ticks, completed clocks). */
  extra: AppliedWorldEffect[];
}

/** Campaign GM authority used to drive existing GM-only writers for server-validated effects. */
function gmPrincipal(scope: Scope): string {
  const row = scope.db
    .prepare(
      `SELECT membership.principal_id id FROM campaign_memberships membership
      JOIN campaigns campaign ON campaign.id=membership.campaign_id
      WHERE membership.campaign_id=? AND membership.role IN ('owner','gm')
      ORDER BY CASE WHEN membership.principal_id=campaign.owner_principal_id THEN 0 ELSE 1 END,membership.principal_id LIMIT 1`,
    )
    .get(scope.campaignId) as { id: string } | undefined;
  return row?.id ?? reject("campaign has no game master authority");
}

const named = (scope: Scope, kind: Parameters<typeof publicNameOf>[2], id: string) =>
  publicNameOf(scope.db, scope.campaignId, kind, id) ?? reject(`${kind} does not exist in this campaign`);

interface FactValue {
  subjectKind: string;
  subjectId: string;
  predicate: string;
  value: string;
  visibility: WorldVisibility;
  significance: "minor" | "major";
}
const activeFact = (scope: Scope, kind: string, id: string, predicate: string) =>
  scope.db
    .prepare(
      `SELECT fact_id factId,value_text value,visibility FROM world_facts
      WHERE campaign_id=? AND subject_kind=? AND subject_id=? AND predicate=? AND superseded_at IS NULL`,
    )
    .get(scope.campaignId, kind, id, predicate) as
    { factId: string; value: string; visibility: WorldVisibility } | undefined;
const supersede = (scope: Scope, factId: string) =>
  scope.db
    .prepare("UPDATE world_facts SET superseded_by_command_id=?,superseded_at=? WHERE fact_id=?")
    .run(scope.commandId, scope.at, factId);
function writeFact(scope: Scope, fact: FactValue): void {
  const prior = activeFact(scope, fact.subjectKind, fact.subjectId, fact.predicate);
  if (prior) supersede(scope, prior.factId);
  scope.db
    .prepare("INSERT INTO world_facts VALUES(?,?,?,?,?,?,?,?,?,?,NULL,NULL)")
    .run(
      newId(scope.deps),
      scope.campaignId,
      fact.subjectKind,
      fact.subjectId,
      fact.predicate,
      fact.value,
      fact.visibility,
      fact.significance,
      scope.commandId,
      scope.at,
    );
}

function advanceClock(scope: Scope, clockId: string, by: number): { summary: string | null; completed: boolean } {
  const clock = scope.db
    .prepare(
      `SELECT name,segments,filled,visibility,on_complete_text text,status FROM world_clocks
      WHERE clock_id=? AND campaign_id=?`,
    )
    .get(clockId, scope.campaignId) as
    | { name: string; segments: number; filled: number; visibility: WorldVisibility; text: string; status: string }
    | undefined;
  if (!clock) return reject("clock does not exist in this campaign");
  if (clock.status !== "active") reject("clock is not active");
  const filled = Math.min(clock.segments, clock.filled + by);
  const completed = filled === clock.segments;
  scope.db
    .prepare("UPDATE world_clocks SET filled=?,status=?,updated_at=? WHERE clock_id=?")
    .run(filled, completed ? "complete" : "active", scope.at, clockId);
  if (completed)
    writeFact(scope, {
      subjectKind: "campaign",
      subjectId: scope.campaignId,
      predicate: `clock-${worldSlug(clock.name, 43)}-completed`,
      value: clock.text,
      visibility: clock.visibility,
      significance: "major",
    });
  return {
    completed,
    summary: clock.visibility === "gm" ? null : completed ? clock.text : `${clock.name}: ${filled}/${clock.segments}`,
  };
}

function movePresence(scope: Scope, sessionId: string, npcId: string, locationId: string | null): void {
  const current = scope.db
    .prepare(
      "SELECT state,location_id locationId FROM campaign_npc_presence_v43 WHERE campaign_id=? AND session_id=? AND npc_id=?",
    )
    .get(scope.campaignId, sessionId, npcId) as { state: string; locationId: string | null } | undefined;
  const present = current?.state === "present";
  if (locationId === null && !present) reject("NPC is not present");
  if (present && current!.locationId === locationId) reject("NPC is already there");
  const revision =
    (
      scope.db
        .prepare("SELECT revision FROM npc_presence_session_revisions_v43 WHERE campaign_id=? AND session_id=?")
        .get(scope.campaignId, sessionId) as { revision: number } | undefined
    )?.revision ?? 0;
  createNpcPresenceRepository(scope.db, scope.deps, () => {}).mutateNpcPresence(gmPrincipal(scope), {
    campaignId: scope.campaignId,
    sessionId,
    npcId,
    expectedRevision: revision,
    idempotencyKey: `fx:${newId(scope.deps)}`,
    mutation: locationId === null ? { kind: "remove" } : { kind: present ? "move" : "place", locationId },
  });
}

function setStatus(scope: Scope, kind: string, id: string, status: string): void {
  scope.db
    .prepare(
      `INSERT INTO world_entity_status VALUES(?,?,?,?,?,?) ON CONFLICT(campaign_id,entity_kind,entity_id)
      DO UPDATE SET status=excluded.status,source_command_id=excluded.source_command_id,updated_at=excluded.updated_at`,
    )
    .run(scope.campaignId, kind, id, status, scope.commandId, scope.at);
}

/** An unavailable NPC leaves every scene, closes its shops and becomes public knowledge. */
function cascadeNpcStatus(scope: Scope, npcId: string, name: string, hidden: boolean, status: string): void {
  if (status !== "alive") {
    const sessions = scope.db
      .prepare(
        "SELECT session_id id FROM campaign_npc_presence_v43 WHERE campaign_id=? AND npc_id=? AND state='present'",
      )
      .all(scope.campaignId, npcId) as { id: string }[];
    for (const session of sessions) {
      try {
        movePresence(scope, session.id, npcId, null);
      } catch (error) {
        // A stopped room cannot accept presence commands; the status itself still binds it.
        if (!(error instanceof WorldUnavailableError)) throw error;
      }
    }
    const shops = scope.db
      .prepare("SELECT shop_id id FROM campaign_npc_shop_bindings_v57 WHERE campaign_id=? AND npc_id=?")
      .all(scope.campaignId, npcId) as { id: string }[];
    for (const shop of shops) setStatus(scope, "shop", shop.id, "closed");
  }
  const text = { alive: "is alive", dead: "is dead", captured: "has been captured", fled: "has fled" }[
    status as "alive" | "dead" | "captured" | "fled"
  ];
  writeFact(scope, {
    subjectKind: "npc",
    subjectId: npcId,
    predicate: "fate",
    value: `${name} ${text}`,
    visibility: hidden ? "gm" : "public",
    significance: "major",
  });
}

const requireActor = (scope: Scope): string => scope.actorId ?? reject("this effect needs an acting character");

const actorLocation = (scope: Scope, actorId: string): string | null =>
  (
    scope.db
      .prepare(
        "SELECT location_id id FROM campaign_actor_locations_v28 WHERE campaign_id=? AND session_id=? AND actor_id=?",
      )
      .get(scope.campaignId, scope.sessionId, actorId) as { id: string } | undefined
  )?.id ?? null;

const encounters = (scope: Scope) =>
  createEncounterRepository(
    scope.db,
    { clock: scope.deps.clock, ids: scope.deps.ids, rng: scope.deps.rng ?? systemRuntime.rng },
    () => {},
  );

/** Validates one effect against this campaign, writes it and returns its player-safe summary. */
function applyEffect(scope: Scope, effect: WorldEffect): string | null {
  const { db, campaignId } = scope;
  switch (effect.kind) {
    case "fact.set": {
      const subject = named(scope, effect.subjectKind, effect.subjectId);
      writeFact(scope, effect);
      return effect.visibility === "gm" || subject.hidden
        ? null
        : `${subject.name}: ${effect.predicate.replaceAll("-", " ")} - ${effect.value}`;
    }
    case "fact.retract": {
      const subject = named(scope, effect.subjectKind, effect.subjectId);
      const prior = activeFact(scope, effect.subjectKind, effect.subjectId, effect.predicate);
      if (!prior) return reject("there is no such fact");
      supersede(scope, prior.factId);
      return prior.visibility === "gm" || subject.hidden
        ? null
        : `${subject.name}: ${effect.predicate.replaceAll("-", " ")} no longer holds`;
    }
    case "entity.status": {
      const entity = named(scope, effect.entityKind, effect.entityId);
      const current =
        (
          db
            .prepare("SELECT status FROM world_entity_status WHERE campaign_id=? AND entity_kind=? AND entity_id=?")
            .get(campaignId, effect.entityKind, effect.entityId) as { status: string } | undefined
        )?.status ?? WORLD_ENTITY_STATUSES[effect.entityKind][0];
      if (current === effect.status) reject(`${effect.entityKind} already has that status`);
      setStatus(scope, effect.entityKind, effect.entityId, effect.status);
      if (effect.entityKind === "npc")
        cascadeNpcStatus(scope, effect.entityId, entity.name, entity.hidden, effect.status);
      if (effect.entityKind === "route")
        db.prepare(
          "UPDATE campaign_location_connections_v28 SET route_state=? WHERE campaign_id=? AND connection_id=?",
        ).run(effect.status === "open" ? "open" : "closed", campaignId, effect.entityId);
      return entity.hidden ? null : `${entity.name} is now ${effect.status}`;
    }
    case "npc.attitude": {
      const npc = named(scope, "npc", effect.npcId);
      const actor = named(scope, "actor", effect.actorId);
      if (!isNpcAlive(db, campaignId, effect.npcId)) reject("NPC is not available");
      if (effect.affinity === 0 && effect.trust === 0 && effect.fear === 0) reject("attitude does not change");
      const revision =
        (
          db.prepare("SELECT revision FROM world_narrative_revisions_v32 WHERE campaign_id=?").get(campaignId) as
            { revision: number } | undefined
        )?.revision ?? 0;
      createWorldWriteRepository(db, { ...scope.deps, guard: () => {} }).changeNpcRelationship(
        gmPrincipal(scope),
        effect.npcId,
        {
          subjectActorId: effect.actorId,
          affinityDelta: effect.affinity,
          trustDelta: effect.trust,
          fearDelta: effect.fear,
          reason: "world effect",
          expectedRevision: revision,
          idempotencyKey: `fx:${newId(scope.deps)}`,
        },
      );
      return npc.hidden ? null : `${npc.name}'s attitude toward ${actor.name} shifts`;
    }
    case "npc.move": {
      const npc = named(scope, "npc", effect.npcId);
      const place = effect.locationId === null ? null : named(scope, "location", effect.locationId);
      if (!isNpcAlive(db, campaignId, effect.npcId)) reject("NPC is not available");
      movePresence(scope, scope.sessionId, effect.npcId, effect.locationId);
      if (npc.hidden) return null;
      return place && !place.hidden ? `${npc.name} moves to ${place.name}` : `${npc.name} leaves`;
    }
    case "item.take": {
      const actorId = requireActor(scope);
      const entry = db
        .prepare(
          `SELECT item_pack_id packId,item_pack_version packVersion,item_definition_id definitionId,quantity,equipped
          FROM rpg_inventory_entries_v25 WHERE campaign_id=? AND actor_id=? AND entry_id=?`,
        )
        .get(campaignId, actorId, effect.itemId) as
        { packId: string; packVersion: string; definitionId: string; quantity: number; equipped: number } | undefined;
      if (!entry) return reject("the character does not carry that item");
      if (effect.quantity > entry.quantity) reject("the character does not carry that many");
      const item = named(scope, "item", effect.itemId);
      if (scope.origin === "player-attempt" && !mayTakeImportantItems(db, campaignId) && isImportantItem(db, entry))
        reject(
          "important items need an explicit drop or gift",
          `${named(scope, "actor", actorId).name} still has ${item.name}. To part with it, say that you drop it or give it to someone`,
        );
      createInventoryRepository(db, scope.deps, () => {}).mutateInventoryForActor(
        gmPrincipal(scope),
        campaignId,
        actorId,
        {
          kind: "drop",
          entryId: effect.itemId,
          item: {
            kind: "item",
            packId: entry.packId,
            packVersion: entry.packVersion,
            definitionId: entry.definitionId,
          },
          quantity: effect.quantity,
          expectedRevision: getM15ActorRevision(db, campaignId, actorId),
          idempotencyKey: `fx:${newId(scope.deps)}`,
        },
      );
      return `${named(scope, "actor", actorId).name} parts with ${item.name}`;
    }
    case "item.gain": {
      const actorId = requireActor(scope);
      const actor = named(scope, "actor", actorId);
      const predicate = `carries-${worldSlug(effect.label, 52)}`;
      const held = activeFact(scope, "actor", actorId, predicate);
      const quantity = effect.quantity + (held ? Number(/ \(x(\d+)\)$/.exec(held.value)?.[1] ?? 1) : 0);
      writeFact(scope, {
        subjectKind: "actor",
        subjectId: actorId,
        predicate,
        value: quantity > 1 ? `${effect.label} (x${quantity})` : effect.label,
        visibility: "public",
        significance: "minor",
      });
      return `${actor.name} picks up ${effect.label}`;
    }
    case "clock.create": {
      db.prepare("INSERT INTO world_clocks VALUES(?,?,?,?,0,?,?,0,?,'active',?,?)").run(
        newId(scope.deps),
        campaignId,
        effect.name,
        effect.segments,
        effect.visibility,
        effect.minutesPerSegment,
        effect.onCompleteText,
        scope.commandId,
        scope.at,
      );
      return effect.visibility === "gm" ? null : `${effect.name}: 0/${effect.segments}`;
    }
    case "clock.advance":
      return advanceClock(scope, effect.clockId, effect.by).summary;
    case "event.schedule": {
      if (effect.effects.some((nested) => ["item.take", "item.gain", "encounter.start"].includes(nested.kind)))
        reject("scheduled effects cannot require an acting character");
      db.prepare("INSERT INTO world_scheduled_events VALUES(?,?,?,?,?,?,?,'pending',?,NULL)").run(
        newId(scope.deps),
        campaignId,
        scope.sessionId,
        elapsedMinutes(db, campaignId, scope.sessionId) + effect.afterMinutes,
        effect.summary,
        effect.visibility,
        canonical(effect.effects),
        scope.commandId,
      );
      return effect.visibility === "gm" ? null : effect.summary;
    }
    case "time.advance": {
      const before = elapsedMinutes(db, campaignId, scope.sessionId);
      const after = before + effect.minutes;
      if (after > 1_000_000_000) reject("world time exceeds its bound");
      db.prepare(
        `INSERT INTO world_expeditions_v60(campaign_id,session_id,elapsed_minutes,camp_location_id,camp_command_id)
        VALUES(?,?,?,NULL,NULL) ON CONFLICT(campaign_id,session_id) DO UPDATE SET elapsed_minutes=excluded.elapsed_minutes`,
      ).run(campaignId, scope.sessionId, after);
      const tick = runTick(db, scope.deps, {
        campaignId,
        sessionId: scope.sessionId,
        fromMinutes: before,
        toMinutes: after,
        sourceId: `${scope.commandId}:${newId(scope.deps)}`,
      });
      scope.extra.push(...tick.applied);
      return `${effect.minutes} minutes pass`;
    }
    case "encounter.start": {
      const actorId = requireActor(scope);
      const npc = named(scope, "npc", effect.npcId);
      if (!isNpcAlive(db, campaignId, effect.npcId)) reject("NPC is not available");
      const location = actorLocation(scope, actorId);
      if (
        location === null ||
        !db
          .prepare(
            `SELECT 1 FROM campaign_npc_presence_v43 WHERE campaign_id=? AND session_id=? AND npc_id=?
            AND state='present' AND location_id=?`,
          )
          .get(campaignId, scope.sessionId, effect.npcId, location)
      )
        reject("NPC is not at the character's location");
      encounters(scope).initiateCombatFromTarget(gmPrincipal(scope), {
        campaignId,
        sessionId: scope.sessionId,
        actorId,
        target: { kind: "npc", npcId: effect.npcId },
        idempotencyKey: `fx:${newId(scope.deps)}`,
      });
      return npc.hidden ? null : `Combat begins with ${npc.name}`;
    }
    case "encounter.end": {
      const encounter = db
        .prepare(
          `SELECT encounter.encounter_id id,root.revision FROM encounter
          JOIN combat_mutation_revisions_v27 root ON root.encounter_id=encounter.encounter_id
          WHERE encounter.campaign_id=? AND encounter.session_id=? AND encounter.status='active'`,
        )
        .get(campaignId, scope.sessionId) as { id: string; revision: number } | undefined;
      if (!encounter) return reject("there is no active encounter");
      encounters(scope).endCombat(gmPrincipal(scope), encounter.id, {
        expectedRevision: encounter.revision,
        idempotencyKey: `fx:${newId(scope.deps)}`,
      });
      return `The fight ends (${effect.reason})`;
    }
  }
}

/** Errors that indicate a defect or storage failure must abort the whole command. */
const isFatal = (error: unknown) =>
  !(error instanceof Error) ||
  ["TypeError", "ReferenceError", "SyntaxError", "SqliteError"].includes(error.constructor.name);

/** Applies each effect in its own savepoint so a rejected one leaves nothing behind. */
function applyEach(
  scope: Scope,
  effects: readonly unknown[],
  applied: AppliedWorldEffect[],
  rejected: RejectedWorldEffect[],
): void {
  for (const [index, raw] of effects.entries()) {
    const parsed = worldEffectSchema.safeParse(raw);
    if (index >= MAX_WORLD_EFFECTS || !parsed.success) {
      rejected.push({
        effect: raw as WorldEffect,
        reason: parsed.success ? "too many effects in one command" : "effect is malformed",
      });
      continue;
    }
    const mark = scope.extra.length;
    try {
      const summary = scope.db.transaction(() => applyEffect(scope, parsed.data))();
      applied.push({ effect: parsed.data, summary }, ...scope.extra.splice(mark));
    } catch (error) {
      scope.extra.length = mark;
      if (isFatal(error)) throw error;
      rejected.push({
        effect: parsed.data,
        reason: error instanceof Error && error.name !== "ZodError" ? error.message : "effect could not be applied",
        ...(error instanceof EffectRejected && error.playerNotice ? { playerNotice: error.playerNotice } : {}),
      });
    }
  }
}

interface CommandRow {
  command_id: string;
  request_digest: string;
  result_json: string;
}
const storedCommand = (db: DatabaseDriver.Database, campaignId: string, key: string) =>
  db
    .prepare(
      "SELECT command_id,request_digest,result_json FROM world_effect_commands WHERE campaign_id=? AND idempotency_key=?",
    )
    .get(campaignId, key) as CommandRow | undefined;

function insertCommand(scope: Scope, origin: WorldEffectOrigin, key: string, request: string, result: object): void {
  scope.db
    .prepare("INSERT INTO world_effect_commands VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(
      scope.commandId,
      scope.campaignId,
      scope.sessionId,
      activeTimelineId(scope.db, scope.campaignId),
      scope.actorId,
      origin,
      scope.sourceId,
      key,
      request,
      sha(request),
      canonical(result),
      scope.at,
    );
}

/** Commits effects atomically; safe to call inside an outer transaction. */
export function applyWorldEffectsInTransaction(
  db: DatabaseDriver.Database,
  deps: WorldStateDependencies,
  principalId: string,
  input: ApplyWorldEffectsInput,
): ApplyWorldEffectsResult {
  return db.transaction(() => {
    const { campaignId, sessionId, actorId, origin } = input;
    if (!isMember(db, principalId, campaignId)) throw new WorldAuthorizationError("campaign membership is required");
    if (
      !isGm(db, principalId, campaignId) &&
      (!["player-attempt", "combat"].includes(origin) ||
        actorId === null ||
        !controlsActor(db, principalId, campaignId, actorId))
    )
      throw new WorldAuthorizationError("principal cannot change this world");
    requireSession(db, campaignId, sessionId);
    if (actorId !== null && !publicNameOf(db, campaignId, "actor", actorId))
      throw new WorldUnavailableError("actor does not belong to campaign");
    const request = canonical({ sessionId, actorId, origin, sourceId: input.sourceId, effects: input.effects });
    const stored = storedCommand(db, campaignId, input.idempotencyKey);
    if (stored) {
      if (stored.request_digest !== sha(request)) throw new WorldConflictError("idempotency key was reused");
      const result = JSON.parse(stored.result_json) as Pick<ApplyWorldEffectsResult, "applied" | "rejected">;
      return { commandId: stored.command_id, applied: result.applied, rejected: result.rejected, replayed: true };
    }
    const scope: Scope = {
      db,
      deps,
      campaignId,
      sessionId,
      actorId,
      origin,
      commandId: newId(deps),
      sourceId: input.sourceId,
      at: nowOf(deps),
      extra: [],
    };
    const applied: AppliedWorldEffect[] = [];
    const rejected: RejectedWorldEffect[] = [];
    applyEach(scope, input.effects, applied, rejected);
    insertCommand(scope, origin, input.idempotencyKey, request, { applied, rejected });
    return { commandId: scope.commandId, applied, rejected, replayed: false };
  })();
}

export interface WorldTickInput {
  campaignId: string;
  sessionId: string;
  fromMinutes: number;
  toMinutes: number;
  sourceId: string;
}

/** Advances timed clocks and fires due events exactly once per sourceId. */
function runTick(db: DatabaseDriver.Database, deps: WorldStateDependencies, input: WorldTickInput): WorldTickResult {
  return db.transaction(() => {
    const { campaignId, sessionId, fromMinutes, toMinutes, sourceId } = input;
    if (
      ![fromMinutes, toMinutes].every((value) => Number.isSafeInteger(value) && value >= 0) ||
      toMinutes < fromMinutes
    )
      throw new WorldConflictError("world tick range is invalid");
    const key = `world-tick:${sourceId}`;
    const stored = storedCommand(db, campaignId, key);
    if (stored)
      return {
        ...(JSON.parse(stored.result_json) as Omit<WorldTickResult, "commandId" | "replayed">),
        commandId: stored.command_id,
        replayed: true,
      };
    const scope: Scope = {
      db,
      deps,
      campaignId,
      sessionId,
      actorId: null,
      origin: "world-tick",
      commandId: newId(deps),
      sourceId,
      at: nowOf(deps),
      extra: [],
    };
    const applied: AppliedWorldEffect[] = [];
    const rejected: RejectedWorldEffect[] = [];
    const completedClocks: WorldTickResult["completedClocks"] = [];
    const fired: WorldTickResult["fired"] = [];
    const clocks = db
      .prepare(
        `SELECT clock_id id,minutes_per_segment mps,carried_minutes carried FROM world_clocks
        WHERE campaign_id=? AND status='active' AND minutes_per_segment IS NOT NULL ORDER BY rowid`,
      )
      .all(campaignId) as { id: string; mps: number; carried: number }[];
    for (const clock of clocks) {
      const total = clock.carried + (toMinutes - fromMinutes);
      const steps = Math.floor(total / clock.mps);
      db.prepare("UPDATE world_clocks SET carried_minutes=? WHERE clock_id=?").run(total % clock.mps, clock.id);
      if (steps === 0) continue;
      const advanced = advanceClock(scope, clock.id, steps);
      const effect: WorldEffect = { kind: "clock.advance", clockId: clock.id, by: Math.min(steps, 3) };
      applied.push({ effect, summary: advanced.summary });
      if (advanced.completed) completedClocks.push({ clockId: clock.id, summary: advanced.summary });
    }
    const due = db
      .prepare(
        `SELECT event_id id,summary,visibility,effects_json effects FROM world_scheduled_events
        WHERE campaign_id=? AND session_id=? AND status='pending' AND due_minutes<=? ORDER BY due_minutes,rowid`,
      )
      .all(campaignId, sessionId, toMinutes) as {
      id: string;
      summary: string;
      visibility: WorldVisibility;
      effects: string;
    }[];
    for (const event of due) {
      // A nested time.advance may already have fired a later event.
      const claimed = db
        .prepare("UPDATE world_scheduled_events SET status='fired',fired_at=? WHERE event_id=? AND status='pending'")
        .run(scope.at, event.id);
      if (claimed.changes === 0) continue;
      fired.push({ eventId: event.id, summary: event.visibility === "gm" ? null : event.summary });
      const from = applied.length;
      applyEach(scope, JSON.parse(event.effects) as ScheduledWorldEffect[], applied, rejected);
      // A secret event never surfaces its consequences as player text.
      if (event.visibility === "gm") for (const entry of applied.slice(from)) entry.summary = null;
    }
    const result = { applied, rejected, fired, completedClocks };
    insertCommand(scope, "world-tick", key, canonical({ sessionId, fromMinutes, toMinutes, sourceId }), result);
    return { ...result, commandId: scope.commandId, replayed: false };
  })();
}

export function tickWorldTimeInTransaction(
  db: DatabaseDriver.Database,
  deps: WorldStateDependencies,
  principalId: string,
  input: WorldTickInput,
): WorldTickResult {
  if (!isMember(db, principalId, input.campaignId))
    throw new WorldAuthorizationError("campaign membership is required");
  requireSession(db, input.campaignId, input.sessionId);
  return runTick(db, deps, input);
}
