import { createHash } from "node:crypto";
import type DatabaseDriver from "better-sqlite3";
import {
  WORLD_ENTITY_STATUSES,
  resourceIdSchema,
  utcIsoTimestampSchema,
  worldEffectSchema,
  MAX_WORLD_EFFECTS,
  type ActorCondition,
  type HarmSeverity,
  type ScheduledWorldEffect,
  type WorldEffect,
  type WorldVisibility,
} from "@velvet/contracts";
import { systemRuntime, type RandomNumberGenerator } from "../../runtime.js";
import { createActorResourceReadRepository } from "../actorResource/actorResourceReadRepo.js";
import { createActorResourceWriteRepository } from "../actorResource/actorResourceWriteRepo.js";
import { createEconomyReadRepository } from "../economy/economyReadRepo.js";
import { createEconomyWriteRepository } from "../economy/economyWriteRepo.js";
import { activeEncounterOf, combatantsOf, npcBehindCombatant } from "../autopilotReadRepo.js";
import { actorHasActiveEncounter } from "../encounter/activeEncounterPolicy.js";
import { isAutonomousCampaign } from "../encounter/enemyTactics.js";
import { joinBystanderInTransaction, leaveFightInTransaction } from "../encounter/joinFight.js";
import { stuntPosition } from "../encounter/stunts.js";
import { createEncounterRepository } from "../encounterRepo.js";
import { createInventoryRepository, InventoryCapacityError } from "../inventoryRepo.js";
import { getM15ActorRevision } from "../actorResource/m15Protocol.js";
import { createNpcPresenceRepository } from "../world/npcPresenceRepo.js";
import { createWorldWriteRepository, type WorldDependencies } from "../world/worldWriteRepo.js";
import { WorldAuthorizationError, WorldConflictError, WorldUnavailableError } from "../world/worldErrors.js";
import { executeActorTravelInTransaction } from "../world/actorTravelTransaction.js";
import { walkedAhead } from "../world/sharedRoad.js";
import { companionsOf, knownPlace, locationOfActor, travellingParty, wayTo, type KnownPlace } from "./partyTravel.js";
import { MAX_FOLLOWERS, TRAVELS_WITH, TRUST_TO_LEAVE, followersAt, followersOf } from "./partyFollowers.js";
import { tellDaylight } from "./nightWorld.js";
import { ACTOR_CONDITIONS, actorConditions, conditionPredicate } from "./actorCondition.js";
import { SEVERITY_PERCENT, actorHealth, actorPurse } from "./actorPurse.js";
import { regardFor, spreadNewsInTransaction, witnessDeedInTransaction, witnessesOf, type DeedInput } from "./deeds.js";
import {
  EARNED_FIND_GOLD,
  FREE_FIND_GOLD,
  isKeepsakeFact,
  isKeepsakeId,
  keepsakePredicate,
  keepsakeText,
  keepsakesOf,
  namesItem,
  ordinaryItem,
  salePrice,
  worthOf,
} from "./loot.js";
import { aimsOf, giveUpAim, reachStep, takeOnAim, type GoalScope } from "./heroGoals.js";
import {
  askerOf,
  changeCompanion,
  companionsBeside,
  HELPED_WITH_WANT,
  isCompanionFact,
  isPrincipleFact,
  reactToDeed,
  rememberHelp,
  staysToWarn,
  tendCompanions,
  whyLeaving,
  type Companion,
  type CompanionScope,
} from "./companions.js";
import { timeOfDay } from "./dayNight.js";
import { clueSummary, isClueFact } from "./clues.js";
import { comebackSummary, isComebackFact } from "./earlierChoices.js";
import {
  activePlans,
  isPlanFact,
  MAX_PLANS,
  PLAN_PACE,
  planIdOf,
  SETBACKS_TO_STOP,
  type ActivePlan,
  type PlanProgress,
} from "./plans.js";
import {
  applyFate,
  captivesAt,
  endFate,
  fatesOf,
  isFateFact,
  isHelpless,
  isOutCold,
  requireFree,
  surrenderToLaw,
  takeCaptive,
  wakeSleepers,
  yieldingIn,
  type FateScope,
} from "./fates.js";
import { applyLaw, isLawFact, isWantedFact, lawCatchesUp, recordCrime, type LawScope } from "./law.js";
import { applyFightGoal, isFightGoalFact, type FightGoalScope } from "./fightGoals.js";
import { applyDefeat, isDefeatFact, isDefeatNews, type DefeatScope } from "./defeat.js";
import { newcomerName } from "../freeform/freeformNpcRepo.js";
import { duelMemory, duelRefusal } from "./heroDuels.js";
import { publicNameOf } from "./worldStateNames.js";
import { weaponReadiness, wieldWeapon } from "./wield.js";

export interface SceneOf {
  campaignId: string;
  sessionId: string;
  actorId: string;
}
export type WorldStateDependencies = WorldDependencies & {
  rng?: RandomNumberGenerator;
  /** Creates a place next to the actor and takes the party there, with a way back. Null when it cannot. */
  travelToNewPlace?: (
    principalId: string,
    input: SceneOf & { partyActorIds: string[]; destination: string; near: boolean },
  ) => { name: string } | null;
  /** Creates a public place next to the actor without moving anyone. Null when it cannot. */
  introducePlace?: (
    principalId: string,
    input: SceneOf & { name: string; about: string; near: boolean },
  ) => { locationId: string; name: string } | null;
  /** Creates a public person where the actor stands. Null when it cannot. */
  introduceNpc?: (
    principalId: string,
    input: SceneOf & { name: string; about: string },
  ) => { npcId: string; name: string } | null;
};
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
  /** What a hero did in plain sight. People who are there judge it once the effects are in. */
  deed?: DeedInput | null;
  /** A won roll stands behind these effects, so finds may be worth more. */
  earned?: boolean;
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

/** How a name or a made-up id is compared: "the Yard Foreman", "yard-foreman" and "npc-yard-foreman" are one. */
export const refSlug = (reference: string): string =>
  reference
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/^(?:(?:npc|person|location|place|faction|new)-)+(?=.)/, "")
    .replace(/^(?:the|a|an)-(?=.)/, "");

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
export function isImportantItem(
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

/** At `full` the player has delegated losses; below it a ruling may not spend what matters. */
const delegated = (db: DatabaseDriver.Database, campaignId: string): boolean =>
  (
    db.prepare("SELECT level FROM campaign_autonomy WHERE campaign_id=?").get(campaignId) as
      { level: string } | undefined
  )?.level === "full";

/** Effects that only the acting character, here and now, can carry out. */
const NEEDS_ACTING_CHARACTER = new Set<WorldEffect["kind"]>([
  "item.take",
  "item.gain",
  "item.sell",
  "item.wield",
  "encounter.start",
  "fight.join",
  "actor.harm",
  "actor.heal",
  "money.pay",
  "money.gain",
  "party.travel",
  "npc.join",
  "goal.set",
  "goal.step",
  "goal.drop",
  "npc.introduce",
  "place.introduce",
]);

/** The longest a ruling may let time pass while the character is in a fight. */
const FIGHT_MINUTES = 5;
/** World minutes before a ruling can patch the same character up again. */
const TENDING_MINUTES = 60;
const TENDED = "last-tended-minute";
/** Below `full`, the player has to name a larger payment themselves. */
const UNSTATED_PAYMENT_LIMIT = 10;

interface Scope {
  /** Set once this command has moved the party. */
  travelled?: boolean;
  /** Set when a trick of this command came to nothing. */
  trickFailed?: boolean;
  /** Gold the character may come by in goods for free with this command. */
  findGold: number;
  /** Whether progress toward an aim still earns experience: a won roll does, once. */
  aimPays: boolean;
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
/** People act on their plans only while they are free to: not beside a hero, and not as part of the party. */
function moveOwner(scope: Scope, npcId: string, locationId: string): string | null {
  const { db, campaignId, sessionId } = scope;
  const place = publicNameOf(db, campaignId, "location", locationId);
  if (!place || followersOf(db, campaignId).some((npc) => npc.id === npcId)) return null;
  const heroes = (
    db
      .prepare("SELECT location_id id FROM campaign_actor_locations_v28 WHERE campaign_id=? AND session_id=?")
      .all(campaignId, sessionId) as { id: string }[]
  ).map((row) => row.id);
  if (heroes.some((here) => isPresentAt(scope, npcId, here))) return null;
  try {
    db.transaction(() => movePresence(scope, sessionId, npcId, locationId))();
  } catch (error) {
    if (isFatal(error)) throw error;
    return null;
  }
  const npc = named(scope, "npc", npcId);
  return heroes.includes(locationId) && !npc.hidden && !place.hidden ? `${npc.name} comes to ${place.name}` : null;
}

function recordPlan(scope: Scope, planId: string, progress: PlanProgress): void {
  writeFact(scope, {
    subjectKind: "campaign",
    subjectId: scope.campaignId,
    predicate: planId,
    value: JSON.stringify(progress),
    visibility: "gm",
    significance: "minor",
  });
}
const endPlan = (scope: Scope, plan: ActivePlan) =>
  supersede(scope, activeFact(scope, "campaign", scope.campaignId, plan.planId)!.factId);

function createPlan(scope: Scope, effect: Extract<WorldEffect, { kind: "plan.create" }>): null {
  if (scope.origin !== "director" && scope.origin !== "gm") reject("plans are not made this way");
  named(scope, "npc", effect.npcId);
  if (!isNpcAlive(scope.db, scope.campaignId, effect.npcId)) reject("NPC is not available");
  const plans = activePlans(scope.db, scope.campaignId);
  if (plans.length >= MAX_PLANS) reject("enough plans are under way");
  if (plans.some((plan) => plan.text.npcId === effect.npcId)) reject("the NPC already has a plan");
  for (const step of effect.steps) if (step.locationId) named(scope, "location", step.locationId);
  recordPlan(scope, planIdOf(scope.commandId, effect), {
    commandId: scope.commandId,
    done: 0,
    turnId: scope.sourceId,
    minutes: elapsedMinutes(scope.db, scope.campaignId, scope.sessionId),
    delay: 0,
    setbacks: 0,
  });
  return null;
}

/** Takes a plan's next step, or lets a hero get in its way. Returns only what the heroes can notice. */
function changePlan(scope: Scope, effect: Extract<WorldEffect, { kind: "plan.change" }>): string {
  const plan =
    activePlans(scope.db, scope.campaignId).find((value) => value.planId === effect.planId) ??
    reject("there is no such plan");
  const { planId, text, ...progress } = plan;
  const owner = named(scope, "npc", text.npcId);
  // Until something of it was seen, nobody can tell whose plans they are.
  const whose = plan.done > 0 && !owner.hidden ? `${owner.name}'s plans` : "Somebody's plans";
  const now = {
    turnId: scope.sourceId,
    minutes: elapsedMinutes(scope.db, scope.campaignId, scope.sessionId),
  };
  if (effect.change === "stop" || (effect.change === "setback" && plan.setbacks + 1 >= SETBACKS_TO_STOP)) {
    endPlan(scope, plan);
    return `${whose} come to nothing`;
  }
  if (effect.change === "setback") {
    recordPlan(scope, planId, { ...progress, ...now, delay: PLAN_PACE, setbacks: plan.setbacks + 1 });
    return `${whose} suffer a setback`;
  }
  if (fatesOf(scope.db, scope.campaignId).has(text.npcId)) reject("whoever has that plan cannot act on it now");
  const step = text.steps[plan.done]!;
  const last = plan.done + 1 === text.steps.length;
  const tell = (predicate: string, value: string, visibility: WorldVisibility) =>
    writeFact(scope, {
      subjectKind: visibility === "gm" ? "npc" : "campaign",
      subjectId: visibility === "gm" ? text.npcId : scope.campaignId,
      predicate: `${predicate}-${worldSlug(value, 44)}`,
      value,
      visibility,
      // How it ends is something the whole story should take notice of.
      significance: last && visibility === "public" ? "major" : "minor",
    });
  tell("has-done", step.does, "gm");
  tell("news", step.sign, "public");
  if (last) endPlan(scope, plan);
  else recordPlan(scope, planId, { ...progress, ...now, done: plan.done + 1, delay: 0 });
  const arrival = step.locationId ? moveOwner(scope, text.npcId, step.locationId) : null;
  return [`Meanwhile: ${step.sign}`, ...(arrival ? [arrival] : [])].join(" ");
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

/** Ends an NPC's place in the party; false when they were not in it. */
function partWays(scope: Scope, npcId: string): boolean {
  const following = activeFact(scope, "npc", npcId, TRAVELS_WITH);
  if (following) supersede(scope, following.factId);
  return Boolean(following);
}

/** What the NPC feels toward one hero; strangers start at zero. */
const trustIn = (scope: Scope, npcId: string, actorId: string): number =>
  (
    scope.db
      .prepare("SELECT trust FROM campaign_npc_relationships_v32 WHERE campaign_id=? AND npc_id=? AND actor_id=?")
      .get(scope.campaignId, npcId, actorId) as { trust: number } | undefined
  )?.trust ?? 0;

const narrativeRevision = (scope: Scope): number =>
  (
    scope.db.prepare("SELECT revision FROM world_narrative_revisions_v32 WHERE campaign_id=?").get(scope.campaignId) as
      { revision: number } | undefined
  )?.revision ?? 0;

/** Changes how an NPC feels about a hero. One who followed that hero and has had enough walks away. */
/** The change players would notice first, and fear when it moved as well. */
function feelingShift({ affinity, trust, fear }: { affinity: number; trust: number; fear: number }, hero: string) {
  const words = [
    { by: trust, verb: "trusts" },
    { by: affinity, verb: "likes" },
  ].sort((a, b) => Math.abs(b.by) - Math.abs(a.by))[0]!;
  const said = [...(words.by ? [words] : []), ...(fear ? [{ by: fear, verb: "fears" }] : [])];
  return said
    .map(({ by, verb }, index) => `${verb} ${index ? "them" : hero} ${by > 0 ? "more" : "less"}`)
    .join(" and ");
}

function shiftAttitude(
  scope: Scope,
  effect: Omit<Extract<WorldEffect, { kind: "npc.attitude" }>, "kind">,
  key = `fx:${newId(scope.deps)}`,
): void {
  createWorldWriteRepository(scope.db, { ...scope.deps, guard: () => {} }).changeNpcRelationship(
    gmPrincipal(scope),
    effect.npcId,
    {
      subjectActorId: effect.actorId,
      affinityDelta: effect.affinity,
      trustDelta: effect.trust,
      fearDelta: effect.fear,
      reason: "world effect",
      expectedRevision: narrativeRevision(scope),
      idempotencyKey: key,
    },
  );
  const npc = named(scope, "npc", effect.npcId);
  const actor = named(scope, "actor", effect.actorId);
  if (
    activeFact(scope, "npc", effect.npcId, TRAVELS_WITH)?.value === actor.name &&
    trustIn(scope, effect.npcId, effect.actorId) <= TRUST_TO_LEAVE &&
    !staysToWarn(companionScope(scope), effect.npcId, effect.trust)
  ) {
    const why = whyLeaving(scope.db, scope.campaignId, { kind: "npc", id: effect.npcId, ...npc });
    partWays(scope, effect.npcId);
    if (!npc.hidden)
      scope.extra.push({
        effect: { kind: "npc.attitude", ...effect },
        summary: `${npc.name} no longer travels with ${actor.name}${why}`,
      });
  }
}

/** The ways people's opinions of a hero change, handed to the module that decides when they do. */
const deedScope = (scope: Scope): Parameters<typeof witnessDeedInTransaction>[0] => ({
  ...scope,
  shiftAttitude: (npcId, actorId, shift, key) => shiftAttitude(scope, { npcId, actorId, ...shift }, key),
  shiftReputation: (factionId, actorId, delta, reason, key) => {
    createWorldWriteRepository(scope.db, { ...scope.deps, guard: () => {} }).changeFactionReputation(
      gmPrincipal(scope),
      factionId,
      {
        subjectActorId: actorId,
        delta,
        reason,
        expectedRevision: narrativeRevision(scope),
        idempotencyKey: key,
      },
    );
  },
});

/** The same for the module that knows what companions stand for. */
const companionScope = (scope: Scope): CompanionScope => ({
  db: scope.db,
  campaignId: scope.campaignId,
  sessionId: scope.sessionId,
  commandId: scope.commandId,
  write: (subjectKind, subjectId, predicate, value, visibility) =>
    writeFact(scope, { subjectKind, subjectId, predicate, value, visibility, significance: "minor" }),
  drop: (kind, id, predicate) => {
    const fact = activeFact(scope, kind, id, predicate);
    if (fact) supersede(scope, fact.factId);
  },
  shift: (npcId, actorId, by) => shiftAttitude(scope, { npcId, actorId, ...by }),
});

/** A line about the company, listed with the other changes. */
const companyLine = (summary: string): AppliedWorldEffect => ({
  effect: { kind: "companion.change", does: "voice", companionKind: "npc", companionId: "party" },
  summary,
});

/** Takes note of new companions and of anybody close to leaving; the lines go under "What changed". */
function tend(scope: Scope, applied: AppliedWorldEffect[]): void {
  for (const summary of tendCompanions(companionScope(scope), scope.actorId)) applied.push(companyLine(summary));
  applied.push(...scope.extra.splice(0));
}

/** Somebody who asked for help and got it remembers. */
function thankFor(scope: Scope, aimId: string): void {
  const who = askerOf(scope.db, scope.campaignId, aimId);
  if (!who || aimsOf(scope.db, scope.campaignId, requireActor(scope)).some((aim) => aim.id === aimId)) return;
  if (who.kind === "npc") shiftAttitude(scope, { npcId: who.id, actorId: requireActor(scope), ...HELPED_WITH_WANT });
  else rememberHelp(companionScope(scope), who);
  if (!who.hidden) scope.extra.push(companyLine(`${who.name} will not forget that you helped`));
}

/** The same for the module that decides what becomes of the beaten. */
const fateScope = (scope: Scope, now = elapsedMinutes(scope.db, scope.campaignId, scope.sessionId)): FateScope => ({
  db: scope.db,
  campaignId: scope.campaignId,
  sessionId: scope.sessionId,
  actorId: scope.actorId,
  origin: scope.origin,
  now,
  nameOf: (npcId) => named(scope, "npc", npcId),
  write: (npcId, predicate, value, visibility, major) =>
    writeFact(scope, {
      subjectKind: "npc",
      subjectId: npcId,
      predicate,
      value,
      visibility,
      significance: major ? "major" : "minor",
    }),
  drop: (npcId, predicate) => {
    const fact = activeFact(scope, "npc", npcId, predicate);
    if (fact) supersede(scope, fact.factId);
  },
  shift: (npcId, actorId, by) => shiftAttitude(scope, { npcId, actorId, ...by }),
  partWays: (npcId) => partWays(scope, npcId),
  placeBeside: (npcId, actorId) => {
    const here = actorLocation(scope, actorId);
    const placed = scope.db
      .prepare(
        "SELECT 1 FROM campaign_npc_presence_v43 WHERE campaign_id=? AND session_id=? AND npc_id=? AND state='present'",
      )
      .get(scope.campaignId, scope.sessionId, npcId);
    if (here && !placed) movePresence(scope, scope.sessionId, npcId, here);
  },
  capture: (npcId) => {
    const { name, hidden } = named(scope, "npc", npcId);
    setStatus(scope, "npc", npcId, "captured");
    cascadeNpcStatus(scope, npcId, name, hidden, "captured");
  },
  reject,
});

/** The same for the module that keeps the law, which acts with the world's authority rather than the hero's. */
const lawScope = (scope: Scope): LawScope => {
  const { db, campaignId, sessionId, origin, commandId, actorId } = scope;
  const perform: LawScope["perform"] = (hero, effect) => applyEffect({ ...scope, actorId: hero, origin: "gm" }, effect);
  return {
    db,
    campaignId,
    sessionId,
    actorId,
    origin,
    commandId,
    write: (subjectKind, subjectId, predicate, value, visibility, major) =>
      writeFact(scope, {
        subjectKind,
        subjectId,
        predicate,
        value,
        visibility,
        significance: major ? "major" : "minor",
      }),
    drop: (kind, id, predicate) => {
      const fact = activeFact(scope, kind, id, predicate);
      if (fact) supersede(scope, fact.factId);
    },
    perform,
    summon: (hero, name, about) => {
      try {
        db.transaction(() => perform(hero, { kind: "npc.introduce", name, about }))();
        return findByName(scope, "npc", name)?.id ?? null;
      } catch (error) {
        if (isFatal(error)) throw error;
        return null;
      }
    },
    takeBack: (hero, label, quantity) => takeBack(scope, hero, label, quantity),
    tend: (hero) => {
      const health = actorHealth(db, campaignId, hero);
      const hurt = health !== null && health.current < health.max;
      if (hurt) moveHealth(scope, hero, health.max - health.current);
      const injuries = actorConditions(db, campaignId, hero).filter((condition) => condition.startsWith("injured-"));
      for (const condition of injuries) perform(hero, { kind: "condition.clear", actorId: hero, condition });
      return hurt || injuries.length > 0;
    },
    surrender: (npcId) => surrenderToLaw(fateScope(scope), npcId),
    reject,
  };
};

/** The same for the module that decides what a lost fight leads to. */
const defeatScope = (scope: Scope): DefeatScope => {
  const { db, campaignId, sessionId, origin, actorId } = scope;
  const attempt = <T>(work: () => T): T | null => {
    try {
      return db.transaction(work)();
    } catch (error) {
      if (isFatal(error)) throw error;
      return null;
    }
  };
  return {
    db,
    campaignId,
    sessionId,
    actorId,
    origin,
    write: (subjectKind, subjectId, predicate, value, visibility, major) =>
      writeFact(scope, {
        subjectKind,
        subjectId,
        predicate,
        value,
        visibility,
        significance: major ? "major" : "minor",
      }),
    drop: (kind, id, predicate) => {
      const fact = activeFact(scope, kind, id, predicate);
      if (fact) supersede(scope, fact.factId);
    },
    perform: (hero, effect) =>
      attempt(() => applyEffect({ ...scope, actorId: hero, origin: "gm", findGold: Infinity }, effect)),
    grant: (hero, { quantity, stackable, ...item }) =>
      attempt(() => {
        const inventory = createInventoryRepository(db, scope.deps, () => {});
        for (let left = quantity; left > 0; left -= stackable ? left : 1)
          inventory.grantItemToActor(gmPrincipal(scope), campaignId, hero, {
            item: { kind: "item", ...item },
            stackable,
            quantity: stackable ? left : 1,
            expectedRevision: getM15ActorRevision(db, campaignId, hero),
            idempotencyKey: `fx:${newId(scope.deps)}`,
          });
        return true;
      }) ?? false,
    heal: (hero, amount) => moveHealth(scope, hero, amount),
    reject,
  };
};

/** What the committed effects show the act to have been, whatever the ruling called it. */
function committedDeed(deed: DeedInput, applied: readonly AppliedWorldEffect[]): DeedInput {
  for (const { effect } of applied)
    if (effect.kind === "entity.status" && effect.entityKind === "npc" && effect.status === "dead")
      return { ...deed, kind: "killing", npcId: effect.entityId };
  if (deed.kind === null)
    for (const { effect } of applied)
      if (
        effect.kind === "entity.status" &&
        effect.entityKind === "location" &&
        (effect.status === "damaged" || effect.status === "destroyed")
      )
        return { ...deed, kind: "destruction" };
  return deed;
}

/** Everyone gets out of a place that is no more, to a neighbouring one if there is one, and trade there ends. */
function evacuate(scope: Scope, locationId: string): void {
  const { db, campaignId } = scope;
  const refuge = db
    .prepare(
      `SELECT route.to_location_id id FROM campaign_location_connections_v28 route
      JOIN campaign_locations_v28 place ON place.campaign_id=route.campaign_id AND place.location_id=route.to_location_id
      WHERE route.campaign_id=? AND route.from_location_id=? AND route.route_state='open' AND route.visibility='public'
        AND place.visibility='public' AND NOT EXISTS(SELECT 1 FROM world_entity_status status
          WHERE status.campaign_id=route.campaign_id AND status.entity_kind='location'
            AND status.entity_id=route.to_location_id AND status.status IN ('destroyed','closed'))
      ORDER BY route.connection_id LIMIT 1`,
    )
    .get(campaignId, locationId) as { id: string } | undefined;
  const staying = new Set(followersOf(db, campaignId).map((follower) => follower.id));
  const people = db
    .prepare(
      `SELECT npc_id id,session_id sessionId FROM campaign_npc_presence_v43
      WHERE campaign_id=? AND location_id=? AND state='present' ORDER BY npc_id`,
    )
    .all(campaignId, locationId) as { id: string; sessionId: string }[];
  for (const person of people) {
    const shops = db
      .prepare("SELECT shop_id id FROM campaign_npc_shop_bindings_v57 WHERE campaign_id=? AND npc_id=?")
      .all(campaignId, person.id) as { id: string }[];
    for (const shop of shops) setStatus(scope, "shop", shop.id, "closed");
    // Followers go where the party goes.
    if (staying.has(person.id)) continue;
    try {
      movePresence(scope, person.sessionId, person.id, refuge?.id ?? null);
    } catch (error) {
      // A stopped room cannot accept presence commands; its people are moved by nobody.
      if (!(error instanceof WorldUnavailableError)) throw error;
    }
  }
}

/** An unavailable NPC leaves every scene, closes its shops and becomes public knowledge. */
function cascadeNpcStatus(scope: Scope, npcId: string, name: string, hidden: boolean, status: string): void {
  if (status !== "alive") {
    partWays(scope, npcId);
    endFate(fateScope(scope), npcId);
    if (status !== "fled")
      for (const plan of activePlans(scope.db, scope.campaignId).filter((value) => value.text.npcId === npcId)) {
        endPlan(scope, plan);
        scope.extra.push({
          effect: { kind: "plan.change", planId: plan.planId, change: "stop" },
          summary: plan.done > 0 && !hidden ? `${name}'s plans come to nothing` : null,
        });
      }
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

const isPresentAt = (scope: Scope, npcId: string, locationId: string): boolean =>
  Boolean(
    scope.db
      .prepare(
        `SELECT 1 FROM campaign_npc_presence_v43 WHERE campaign_id=? AND session_id=? AND npc_id=?
        AND state='present' AND location_id=?`,
      )
      .get(scope.campaignId, scope.sessionId, npcId, locationId),
  );

const combatDeps = ({ deps }: Scope) => ({ clock: deps.clock, ids: deps.ids, rng: deps.rng ?? systemRuntime.rng });
const encounters = (scope: Scope) => createEncounterRepository(scope.db, combatDeps(scope), () => {});

const REFERENCED = { npc: "campaign_npcs_v28", location: "campaign_locations_v28", faction: "campaign_factions_v28" };
type Referenced = keyof typeof REFERENCED;

/** Finds somebody or something by the name a ruling uses for it. */
function findByName(
  scope: Scope,
  kind: Referenced,
  reference: string,
): { id: string; name: string; hidden: boolean; improvised: boolean } | null {
  const wanted = refSlug(reference);
  if (!wanted) return null;
  const rows = scope.db
    .prepare(
      `SELECT entry.${kind}_id id,entry.public_name name,EXISTS(SELECT 1 FROM campaign_generation_accepted_artifacts_v52 made
        WHERE made.campaign_id=entry.campaign_id AND made.server_resource_id=entry.${kind}_id
          AND made.artifact_key LIKE 'ff-npc-%') improvised
      FROM ${REFERENCED[kind]} entry WHERE entry.campaign_id=? ORDER BY entry.${kind}_id`,
    )
    .all(scope.campaignId) as { id: string; name: string; improvised: number }[];
  const found = rows.find((row) => refSlug(row.name) === wanted);
  return found
    ? {
        id: found.id,
        name: found.name,
        hidden: publicNameOf(scope.db, scope.campaignId, kind, found.id)?.hidden ?? false,
        improvised: Boolean(found.improvised),
      }
    : null;
}

/**
 * Replaces names by ids, so one ruling can introduce somebody and act on them. A fact about something the campaign
 * does not know is kept as a detail of the place, with the unknown thing in its predicate, instead of being lost.
 */
function withKnownIds(scope: Scope, effect: WorldEffect): WorldEffect {
  const resolve = (kind: string, id: string): string => {
    if (!(kind in REFERENCED) || publicNameOf(scope.db, scope.campaignId, kind as Referenced, id)) return id;
    const found = findByName(scope, kind as Referenced, id);
    if (found?.hidden) return reject(`${kind} does not exist in this campaign`);
    return found?.id ?? id;
  };
  if (effect.kind === "fact.set" || effect.kind === "fact.retract") {
    const known = { ...effect, subjectId: resolve(effect.subjectKind, effect.subjectId) };
    if (
      known.kind !== "fact.set" ||
      !["player-attempt", "reconcile"].includes(scope.origin) ||
      publicNameOf(scope.db, scope.campaignId, known.subjectKind, known.subjectId)
    )
      return known;
    const here = scope.actorId ? actorLocation(scope, scope.actorId) : null;
    const about = known.subjectKind === "campaign" ? "" : refSlug(known.subjectId);
    return {
      ...known,
      ...(here && known.subjectKind !== "campaign"
        ? { subjectKind: "location" as const, subjectId: here }
        : { subjectKind: "campaign" as const, subjectId: scope.campaignId }),
      // An identifier the model made up says nothing; a plain name does.
      predicate: worldSlug(/^[a-z][a-z-]{2,30}$/.test(about) ? `${about}-${known.predicate}` : known.predicate, 60),
    };
  }
  if (effect.kind === "entity.status") return { ...effect, entityId: resolve(effect.entityKind, effect.entityId) };
  if (effect.kind === "npc.move")
    return {
      ...effect,
      npcId: resolve("npc", effect.npcId),
      locationId: effect.locationId && resolve("location", effect.locationId),
    };
  if ("npcId" in effect && effect.npcId) return { ...effect, npcId: resolve("npc", effect.npcId) };
  return effect;
}

/** Validates one effect against this campaign, writes it and returns its player-safe summary. */
function applyEffect(scope: Scope, effect: WorldEffect): string | null {
  const { db, campaignId } = scope;
  switch (effect.kind) {
    case "fact.set": {
      if (isKeepsakeFact(effect)) reject("belongings change only through item effects");
      if (isPlanFact(effect)) reject("plans change only through plan effects");
      if (isFateFact(effect)) reject("fates change only through fate effects");
      if (isFightGoalFact(effect)) reject("the goal of a fight changes only through goal effects");
      if (isCompanionFact(effect) || isPrincipleFact(effect.predicate)) reject("companions speak for themselves");
      if (isLawFact(effect) || isWantedFact(effect)) reject("the law changes only through law effects");
      if (isDefeatFact(effect) || isDefeatNews(effect)) reject("captives change only through what they do");
      const subject = named(scope, effect.subjectKind, effect.subjectId);
      writeFact(scope, effect);
      if (effect.visibility === "public" && effect.subjectKind === "campaign" && isClueFact(effect.predicate))
        return clueSummary(effect.predicate, effect.value);
      if (effect.visibility === "public" && effect.subjectKind === "campaign" && isComebackFact(effect.predicate))
        return comebackSummary(effect.value);
      return effect.visibility === "gm" || subject.hidden
        ? null
        : `${subject.name}: ${effect.predicate.replaceAll("-", " ")} - ${effect.value}`;
    }
    case "fact.retract": {
      if (isKeepsakeFact(effect)) reject("belongings change only through item effects");
      if (isPlanFact(effect)) reject("plans change only through plan effects");
      if (isFateFact(effect)) reject("fates change only through fate effects");
      if (isFightGoalFact(effect)) reject("the goal of a fight changes only through goal effects");
      if (isCompanionFact(effect) || isPrincipleFact(effect.predicate)) reject("companions speak for themselves");
      if (isLawFact(effect) || isWantedFact(effect)) reject("the law changes only through law effects");
      if (isDefeatFact(effect) || isDefeatNews(effect)) reject("captives change only through what they do");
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
      // Whoever the heroes overpower themselves is theirs to keep, question or let go.
      if (
        effect.entityKind === "npc" &&
        effect.status === "captured" &&
        scope.origin === "player-attempt" &&
        isAutonomousCampaign(db, campaignId)
      )
        return takeCaptive(fateScope(scope), effect.entityId);
      setStatus(scope, effect.entityKind, effect.entityId, effect.status);
      if (effect.entityKind === "npc")
        cascadeNpcStatus(scope, effect.entityId, entity.name, entity.hidden, effect.status);
      if (effect.entityKind === "location" && effect.status === "destroyed") evacuate(scope, effect.entityId);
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
      if (isOutCold(fatesOf(db, campaignId).get(effect.npcId))) reject("the NPC is out cold");
      if (effect.affinity === 0 && effect.trust === 0 && effect.fear === 0) reject("attitude does not change");
      shiftAttitude(scope, effect);
      return npc.hidden ? null : `${npc.name} ${feelingShift(effect, actor.name)}`;
    }
    case "npc.move": {
      const npc = named(scope, "npc", effect.npcId);
      const place = effect.locationId === null ? null : named(scope, "location", effect.locationId);
      if (!isNpcAlive(db, campaignId, effect.npcId)) reject("NPC is not available");
      if (scope.origin !== "gm") requireFree(fateScope(scope), effect.npcId);
      movePresence(scope, scope.sessionId, effect.npcId, effect.locationId);
      if (npc.hidden) return null;
      return place && !place.hidden ? `${npc.name} moves to ${place.name}` : `${npc.name} leaves`;
    }
    case "npc.join": {
      const npc = named(scope, "npc", effect.npcId);
      const actorId = requireActor(scope);
      const actor = named(scope, "actor", actorId);
      if (!isNpcAlive(db, campaignId, effect.npcId)) reject("NPC is not available");
      const here = actorLocation(scope, actorId);
      if (here === null || !isPresentAt(scope, effect.npcId, here)) reject("NPC is not at the character's location");
      if (activeFact(scope, "npc", effect.npcId, TRAVELS_WITH)?.value === actor.name)
        reject("the NPC already travels with the character");
      // Whoever cannot refuse has not agreed to anything either.
      if (isHelpless(fatesOf(db, campaignId).get(effect.npcId)))
        return applyFate(fateScope(scope), { kind: "npc.fate", npcId: effect.npcId, does: "take-along" });
      if (regardFor(db, campaignId, effect.npcId, actorId) <= TRUST_TO_LEAVE)
        reject("the NPC does not trust the character", `${npc.name} does not trust ${actor.name} enough to come along`);
      if (followersOf(db, campaignId).length >= MAX_FOLLOWERS)
        reject("the party has enough followers", `${npc.name} stays behind; the party is already large`);
      applyFate(fateScope(scope), { kind: "npc.fate", npcId: effect.npcId, does: "rise" });
      writeFact(scope, {
        subjectKind: "npc",
        subjectId: effect.npcId,
        predicate: TRAVELS_WITH,
        value: actor.name,
        visibility: npc.hidden ? "gm" : "public",
        significance: "major",
      });
      return npc.hidden ? null : `${npc.name} now travels with ${actor.name}`;
    }
    case "npc.leave": {
      const npc = named(scope, "npc", effect.npcId);
      if (!partWays(scope, effect.npcId)) reject("the NPC is not travelling with the party");
      return npc.hidden ? null : `${npc.name} no longer travels with the party`;
    }
    case "item.take":
      return effect.toActorId ? handOver(scope, effect, effect.toActorId) : partWith(scope, effect);
    case "item.sell":
      return sell(scope, effect);
    case "item.wield":
      return takeInHand(scope, effect.itemId);
    case "item.gain":
      return gainItem(scope, effect.label, effect.quantity);
    case "goal.set":
      return takeOnAim(goalScope(scope), heroName(scope), effect.title, effect.steps);
    case "goal.step": {
      const told = reachStep(goalScope(scope), heroName(scope), effect.goalId, effect.stepId, scope.aimPays);
      scope.aimPays = false;
      thankFor(scope, effect.goalId);
      return told;
    }
    case "companion.change": {
      if (!isAutonomousCampaign(db, campaignId) || scope.origin === "reconcile") reject("companions are the server's");
      return changeCompanion(
        {
          ...companionScope(scope),
          day: timeOfDay(elapsedMinutes(db, campaignId, scope.sessionId)).day,
          takeAim: (title) => {
            const told = takeOnAim(goalScope(scope), heroName(scope), title, [title]);
            return { told, id: aimsOf(db, campaignId, requireActor(scope)).find((aim) => aim.title === title)!.id };
          },
        },
        effect,
        reject,
      );
    }
    case "goal.drop":
      return giveUpAim(goalScope(scope), heroName(scope), effect.goalId);
    case "plan.create":
      return createPlan(scope, effect);
    case "plan.change":
      return changePlan(scope, effect);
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
      if (effect.effects.some((nested) => NEEDS_ACTING_CHARACTER.has(nested.kind)))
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
      if (
        effect.minutes > FIGHT_MINUTES &&
        scope.actorId !== null &&
        actorHasActiveEncounter(db, campaignId, scope.actorId)
      )
        reject("a fight leaves no time to spare", "There is no time for that while the fight lasts");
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
      return effect.minutes === 1 ? "1 minute passes" : `${effect.minutes} minutes pass`;
    }
    case "actor.harm":
      return changeHealth(scope, "harm", effect.severity);
    case "actor.heal":
      return changeHealth(scope, "heal", effect.amount);
    case "condition.set": {
      const actor = named(scope, "actor", effect.actorId);
      if (actorConditions(db, campaignId, effect.actorId).includes(effect.condition))
        reject("the character already has that condition");
      const { label } = ACTOR_CONDITIONS[effect.condition];
      writeFact(scope, {
        subjectKind: "actor",
        subjectId: effect.actorId,
        predicate: conditionPredicate(effect.condition),
        value: label,
        visibility: "public",
        significance: "major",
      });
      if (effect.minutes !== null)
        db.prepare("INSERT INTO world_scheduled_events VALUES(?,?,?,?,?,?,?,'pending',?,NULL)").run(
          newId(scope.deps),
          campaignId,
          scope.sessionId,
          elapsedMinutes(db, campaignId, scope.sessionId) + effect.minutes,
          `${actor.name} is no longer ${label}`,
          "public",
          conditionEnd(effect.actorId, effect.condition),
          scope.commandId,
        );
      return `${actor.name} is ${label}`;
    }
    case "condition.clear": {
      const actor = named(scope, "actor", effect.actorId);
      const held = activeFact(scope, "actor", effect.actorId, conditionPredicate(effect.condition));
      if (!held) return reject("the character does not have that condition");
      supersede(scope, held.factId);
      // Cured early: the timer must neither announce it again nor end a later bout.
      db.prepare("DELETE FROM world_scheduled_events WHERE campaign_id=? AND status='pending' AND effects_json=?").run(
        campaignId,
        conditionEnd(effect.actorId, effect.condition),
      );
      return `${actor.name} is no longer ${ACTOR_CONDITIONS[effect.condition].label}`;
    }
    case "party.travel":
      return travel(scope, effect.destination, effect.near ?? false);
    case "npc.introduce":
      return introduceNpc(scope, effect);
    case "place.introduce":
      return introducePlace(scope, effect);
    case "money.pay":
      return movePurse(scope, -effect.amount);
    case "money.gain":
      return movePurse(scope, effect.amount);
    case "encounter.start": {
      const actorId = requireActor(scope);
      if (publicNameOf(db, campaignId, "actor", effect.npcId)) return startDuel(scope, actorId, effect.npcId);
      const npc = opponentHere(scope, actorId, effect.npcId);
      encounters(scope).initiateCombatFromTarget(gmPrincipal(scope), {
        campaignId,
        sessionId: scope.sessionId,
        actorId,
        target: { kind: "npc", npcId: effect.npcId },
        ...(effect.struckFirst ? { struckFirst: true } : {}),
        idempotencyKey: `fx:${newId(scope.deps)}`,
      });
      return npc.hidden ? null : `Combat begins with ${npc.name}`;
    }
    case "npc.fate":
      return applyFate(fateScope(scope), effect);
    case "law.change":
      return applyLaw(lawScope(scope), effect);
    case "defeat.change":
      return applyDefeat(defeatScope(scope), effect);
    case "fight.join": {
      const actorId = requireActor(scope);
      const npc = opponentHere(scope, actorId, effect.npcId);
      joinBystanderInTransaction(db, combatDeps(scope), gmPrincipal(scope), {
        campaignId,
        sessionId: scope.sessionId,
        actorId,
        npc: { id: effect.npcId, name: npc.name },
      });
      return npc.hidden ? null : `${npc.name} joins the fight against ${named(scope, "actor", actorId).name}`;
    }
    case "fight.stunt":
      return performStunt(scope, effect);
    case "fight.goal":
      return applyFightGoal(fightGoalScope(scope), effect);
    case "fight.leave": {
      const fight = activeEncounterOf(db, campaignId, scope.sessionId) ?? reject("there is no fight");
      const leaving = fight.combatants.find(
        ({ kind, team, combatantId }) =>
          kind === "enemy" && team === "enemies" && npcBehindCombatant(db, campaignId, combatantId) === effect.npcId,
      );
      leaveFightInTransaction(db, combatDeps(scope), {
        encounterId: fight.encounterId,
        combatantId: leaving?.combatantId ?? reject("there is no such opponent"),
      });
      return `${leaving!.name} is out of the fight`;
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
      const yielding =
        effect.reason === "surrender" && scope.origin === "player-attempt"
          ? yieldingIn(db, campaignId, encounter.id, declarationOf(db, scope.sourceId))
          : [];
      encounters(scope).endCombat(gmPrincipal(scope), encounter.id, {
        expectedRevision: encounter.revision,
        idempotencyKey: `fx:${newId(scope.deps)}`,
      });
      for (const npcId of yielding) applyFate(fateScope(scope), { kind: "npc.fate", npcId, does: "yield" });
      return `The fight ends (${effect.reason})`;
    }
  }
}

/** Somebody present and free to fight, who no longer travels with the hero now that it comes to blows. */
function opponentHere(scope: Scope, actorId: string, npcId: string) {
  const npc = named(scope, "npc", npcId);
  if (!isNpcAlive(scope.db, scope.campaignId, npcId)) reject("NPC is not available");
  const location = actorLocation(scope, actorId);
  if (location === null || !isPresentAt(scope, npcId, location)) reject("NPC is not at the character's location");
  requireFree(fateScope(scope), npcId);
  applyFate(fateScope(scope), { kind: "npc.fate", npcId, does: "rise" });
  partWays(scope, npcId);
  return npc;
}

/** One hero turns on another, strikes first, and is remembered for it. */
function startDuel(scope: Scope, actorId: string, targetId: string): string {
  const { db, campaignId, sessionId } = scope;
  if (!isAutonomousCampaign(db, campaignId)) reject("NPC does not exist in this campaign");
  const refusal = duelRefusal(db, campaignId, sessionId, actorId, targetId);
  if (refusal) reject("the heroes may not fight", refusal);
  const [attacker, attacked] = [actorId, targetId].map((id) => ({ id, name: named(scope, "actor", id).name }));
  if (actorHealth(db, campaignId, targetId)?.current === 0)
    reject("the hero is down", `${attacked!.name} is in no state to fight`);
  encounters(scope).initiateCombatFromTarget(gmPrincipal(scope), {
    campaignId,
    sessionId,
    actorId,
    target: { kind: "actor", actorId: targetId },
    struckFirst: true,
    idempotencyKey: `fx:${newId(scope.deps)}`,
  });
  writeFact(scope, duelMemory(attacker!, attacked!, "begun"));
  return `${attacker!.name} and ${attacked!.name} come to blows`;
}

/** The same for the module that keeps the goal of a fight. */
const fightGoalScope = (scope: Scope): FightGoalScope => ({
  db: scope.db,
  campaignId: scope.campaignId,
  sessionId: scope.sessionId,
  origin: scope.origin,
  trickFailed: scope.trickFailed ?? false,
  write: (predicate, value, visibility, major) =>
    writeFact(scope, {
      subjectKind: "campaign",
      subjectId: scope.campaignId,
      predicate,
      value,
      visibility,
      significance: major ? "major" : "minor",
    }),
  drop: (predicate) => {
    const fact = activeFact(scope, "campaign", scope.campaignId, predicate);
    if (fact) supersede(scope, fact.factId);
  },
  changePlan: (planId, change) => changePlan(scope, { kind: "plan.change", planId, change }),
  shelter: (reference) => {
    const { db, campaignId, sessionId, actorId } = scope;
    const here = actorId && actorLocation(scope, actorId);
    const known = publicNameOf(db, campaignId, "npc", reference);
    const npc = known ? { id: reference, ...known } : findByName(scope, "npc", reference);
    if (!here || !npc || npc.hidden || !isNpcAlive(db, campaignId, npc.id) || !isPresentAt(scope, npc.id, here))
      return null;
    try {
      return db.transaction(() => {
        requireFree(fateScope(scope), npc.id);
        const input = { campaignId, sessionId, actorId: actorId!, npc: { id: npc.id, name: npc.name } };
        return joinBystanderInTransaction(db, combatDeps(scope), gmPrincipal(scope), input, "allies");
      })();
    } catch (error) {
      if (isFatal(error)) throw error;
      return null;
    }
  },
  reject,
});

/** Lands a trick through the combat engine, which ends the hero's turn with it. */
function performStunt(scope: Scope, { kind: _, ...stunt }: Extract<WorldEffect, { kind: "fight.stunt" }>): string {
  const encounter = scope.db
    .prepare(
      `SELECT encounter.encounter_id id,root.revision,current.combatant_id hero FROM encounter
      JOIN combat_mutation_revisions_v27 root ON root.encounter_id=encounter.encounter_id
      JOIN combatant current ON current.combatant_id=encounter.current_turn_combatant_id
      WHERE encounter.campaign_id=? AND encounter.session_id=? AND encounter.status='active' AND current.actor_id=?`,
    )
    .get(scope.campaignId, scope.sessionId, scope.actorId) as
    { id: string; revision: number; hero: string } | undefined;
  if (!encounter) return reject("it is not the character's turn in a fight");
  // The opening blow of a fight names the person, who had no place in it yet.
  const target = combatantsOf(scope.db, encounter.id).find(
    (value) =>
      value.combatantId === stunt.targetId ||
      value.actorId === stunt.targetId ||
      refSlug(value.name) === refSlug(stunt.targetId) ||
      (value.kind === "enemy" && npcBehindCombatant(scope.db, scope.campaignId, value.combatantId) === stunt.targetId),
  );
  if (!target) return reject("there is no such opponent");
  const position = stuntPosition(scope.db, scope.campaignId, encounter.id, encounter.hero, {
    combatantId: target.combatantId,
    isStatBlock: target.kind === "enemy",
  });
  const run = stunt.run || (!(stunt.touch ? position.canTouch : position.canThrowAt) && position.canRun);
  const done = encounters(scope).performStunt(gmPrincipal(scope), encounter.id, {
    ...stunt,
    ...(run ? { run } : {}),
    targetId: target.combatantId,
    expectedRevision: encounter.revision,
    idempotencyKey: `autopilot-stunt:${newId(scope.deps)}`,
  });
  scope.trickFailed = !done.landed;
  const { name } = target;
  const hero = named(scope, "actor", scope.actorId!).name;
  if (run && !done.fell) return `${hero} runs toward ${name}, who was too far off for more this turn`;
  if (!done.landed) return `${hero} goes down before reaching ${name}`;
  switch (done.does) {
    case "trip":
      return `${name} is knocked to the ground`;
    case "blind":
      return `${name} cannot see for a moment`;
    case "entangle":
      return `${name} is held fast for a moment`;
    case "frighten":
      return `${name} is shaken with fear`;
    case "disarm":
      return `${name}'s weapon is out of their hands for a moment`;
    case "push":
      return done.pushedFeet ? `${name} is thrown back ${done.pushedFeet} feet` : `${name} is slammed to the ground`;
    case "hurt":
      return `${name} is hurt for ${done.damage} damage${done.felled ? " and falls" : ""}`;
  }
}

/** The stored effect that ends a timed condition; its exact text is how an early cure finds the timer. */
const conditionEnd = (actorId: string, condition: ActorCondition): string =>
  canonical([{ kind: "condition.clear", actorId, condition }]);

function moveHealth(scope: Scope, actorId: string, amount: number): void {
  const { db, campaignId } = scope;
  createActorResourceWriteRepository(
    db,
    scope.deps,
    () => {},
    createActorResourceReadRepository(db),
  ).changeActorResourceForActor(gmPrincipal(scope), campaignId, actorId, {
    kind: "change",
    resourceName: "health",
    amount,
    expectedRevision: getM15ActorRevision(db, campaignId, actorId),
    idempotencyKey: `fx:${newId(scope.deps)}`,
  });
}

/** Rolls the change on the server. A ruling can leave a character on their last legs, but never kill them. */
function changeHealth(scope: Scope, direction: "harm" | "heal", severity: HarmSeverity): string {
  const { db, campaignId } = scope;
  const actorId = requireActor(scope);
  const { name } = named(scope, "actor", actorId);
  if (actorHasActiveEncounter(db, campaignId, actorId)) reject("the fight decides wounds while it lasts");
  const health = actorHealth(db, campaignId, actorId);
  if (!health) return reject("the character has no health to change");
  if (health.current <= 0) reject("the character is already down");
  const now = elapsedMinutes(db, campaignId, scope.sessionId);
  if (direction === "heal") {
    if (health.current >= health.max) reject("the character is unhurt");
    const tended = activeFact(scope, "actor", actorId, TENDED);
    if (tended && now - Number(tended.value) < TENDING_MINUTES)
      reject(
        "the wounds were tended too recently",
        `${name}'s wounds have already been tended; they need time or rest`,
      );
  }
  const [low, high] = SEVERITY_PERCENT[severity];
  const percent = (scope.deps.rng ?? systemRuntime.rng).integer(low, high + 1);
  const rolled = Math.max(1, Math.round((health.max * percent) / 100));
  const amount = Math.min(rolled, direction === "harm" ? health.current - 1 : health.max - health.current);
  if (amount === 0) reject("the character is at their last hit point", `${name} is barely standing`);
  const change = direction === "harm" ? -amount : amount;
  moveHealth(scope, actorId, change);
  if (direction === "heal")
    writeFact(scope, {
      subjectKind: "actor",
      subjectId: actorId,
      predicate: TENDED,
      value: String(now),
      visibility: "gm",
      significance: "minor",
    });
  return `${name} ${direction === "harm" ? "loses" : "recovers"} ${amount} hit ${amount === 1 ? "point" : "points"} (${health.current + change} of ${health.max} left)`;
}

/** What the player said on the turn behind an attempt, with the words a "go ahead" refers back to. */
const declarationOf = (db: DatabaseDriver.Database, turnId: string): string =>
  (
    db
      .prepare(
        `SELECT declaration FROM adventure_turns WHERE id=@turnId OR id=(
          SELECT json_extract(ruling_json,'$.accepts') FROM turn_attempt_executions WHERE turn_id=@turnId)`,
      )
      .all({ turnId }) as { declaration: string }[]
  )
    .map((row) => row.declaration)
    .join(" ");

/** A sum the player did not name, for a player attempt below `full`. */
function unstatedPrice(scope: Scope, price: number): boolean {
  if (scope.origin !== "player-attempt" || price <= UNSTATED_PAYMENT_LIMIT || delegated(scope.db, scope.campaignId))
    return false;
  const stated: string[] =
    declarationOf(scope.db, scope.sourceId)
      .replace(/(\d),(?=\d{3})/g, "$1")
      .match(/\d+/g) ?? [];
  return !stated.includes(String(price));
}

/** Moves whole coins in or out of the acting character's main wallet; it never goes below zero. */
function movePurse(scope: Scope, amount: number): string {
  const { db, campaignId } = scope;
  const actorId = requireActor(scope);
  const { name } = named(scope, "actor", actorId);
  const purse = actorPurse(db, campaignId, actorId);
  if (!purse) return reject("the campaign has no currency");
  const price = -amount;
  if (price > purse.balance)
    reject(
      "the character cannot afford it",
      `${name} cannot pay ${price} ${purse.currency}; they have ${purse.balance} ${purse.currency}`,
    );
  if (unstatedPrice(scope, price))
    reject(
      "a large payment must be named by the player",
      `Nothing was paid. It would cost ${price} ${purse.currency}; say that you pay ${price} to go ahead`,
    );
  createEconomyWriteRepository(db, scope.deps, () => {}, createEconomyReadRepository(db)).settleRuledPayment(
    gmPrincipal(scope),
    {
      campaignId,
      actorId,
      currencyCode: purse.currencyCode,
      deltaMinor: amount * purse.minorPerMajor,
      expectedRevision: getM15ActorRevision(db, campaignId, actorId),
      idempotencyKey: `fx:${newId(scope.deps)}`,
    },
  );
  return `${name} ${amount < 0 ? "pays" : "receives"} ${Math.abs(amount)} ${purse.currency} (${purse.balance + amount} left)`;
}

const heroName = (scope: Scope): string => named(scope, "actor", requireActor(scope)).name;
const goalScope = (scope: Scope): GoalScope => ({
  db: scope.db,
  deps: scope.deps,
  campaignId: scope.campaignId,
  actorId: requireActor(scope),
  gm: gmPrincipal(scope),
  at: scope.at,
  newId: () => newId(scope.deps),
  reject,
});

interface CarriedThing {
  itemId: string;
  name: string;
  quantity: number;
  /** Null for a keepsake the catalogue does not know. */
  entry: { packId: string; packVersion: string; definitionId: string; equipped: number } | null;
}

/** Something the character carries, whether a catalogue item or a keepsake, in at least that number. */
function carried(scope: Scope, actorId: string, itemId: string, quantity: number): CarriedThing {
  const { db, campaignId } = scope;
  let thing: CarriedThing;
  if (isKeepsakeId(itemId)) {
    const keepsake = keepsakesOf(db, campaignId, actorId).find((value) => value.id === itemId);
    if (!keepsake) return reject("the character does not carry that item");
    thing = { itemId, name: keepsake.label, quantity: keepsake.quantity, entry: null };
  } else {
    const entry = db
      .prepare(
        `SELECT item_pack_id packId,item_pack_version packVersion,item_definition_id definitionId,quantity,equipped
        FROM rpg_inventory_entries_v25 WHERE campaign_id=? AND actor_id=? AND entry_id=?`,
      )
      .get(campaignId, actorId, itemId) as
      { packId: string; packVersion: string; definitionId: string; quantity: number; equipped: number } | undefined;
    if (!entry) return reject("the character does not carry that item");
    thing = { itemId, name: named(scope, "item", itemId).name, quantity: entry.quantity, entry };
  }
  if (quantity > thing.quantity) reject("the character does not carry that many");
  return thing;
}

const itemReference = (entry: { packId: string; packVersion: string; definitionId: string }) => ({
  kind: "item" as const,
  packId: entry.packId,
  packVersion: entry.packVersion,
  definitionId: entry.definitionId,
});

/** Changes how many of a keepsake somebody carries; none left ends the fact. */
function countKeepsake(scope: Scope, actorId: string, label: string, change: number): void {
  const predicate = keepsakePredicate(worldSlug(label, 52));
  const held = keepsakesOf(scope.db, scope.campaignId, actorId).find((value) => value.predicate === predicate);
  const quantity = (held?.quantity ?? 0) + change;
  if (quantity <= 0) {
    if (held) supersede(scope, held.factId);
    return;
  }
  writeFact(scope, {
    subjectKind: "actor",
    subjectId: actorId,
    predicate,
    value: keepsakeText(label, quantity),
    visibility: "public",
    significance: "minor",
  });
}

/** Removes something from the character's pack. */
function remove(scope: Scope, actorId: string, thing: CarriedThing, quantity: number): void {
  const { db, campaignId } = scope;
  if (!thing.entry) return countKeepsake(scope, actorId, thing.name, -quantity);
  createInventoryRepository(db, scope.deps, () => {}).mutateInventoryForActor(gmPrincipal(scope), campaignId, actorId, {
    kind: "drop",
    entryId: thing.itemId,
    item: itemReference(thing.entry),
    quantity,
    expectedRevision: getM15ActorRevision(db, campaignId, actorId),
    idempotencyKey: `fx:${newId(scope.deps)}`,
  });
}

function partWith(scope: Scope, effect: { itemId: string; quantity: number }): string {
  const actorId = requireActor(scope);
  const thing = carried(scope, actorId, effect.itemId, effect.quantity);
  const { name } = named(scope, "actor", actorId);
  if (
    thing.entry &&
    scope.origin === "player-attempt" &&
    !delegated(scope.db, scope.campaignId) &&
    isImportantItem(scope.db, thing.entry)
  )
    reject(
      "important items need an explicit drop or gift",
      `${name} still has ${thing.name}. To part with it, say that you drop it or give it to someone`,
    );
  remove(scope, actorId, thing, effect.quantity);
  return `${name} parts with ${thing.name}`;
}

/** Passes something to a hero standing beside the character. It stays in the party, so nothing is lost. */
function handOver(scope: Scope, effect: { itemId: string; quantity: number }, toActorId: string): string {
  const { db, campaignId, sessionId } = scope;
  const actorId = requireActor(scope);
  const thing = carried(scope, actorId, effect.itemId, effect.quantity);
  const { name } = named(scope, "actor", actorId);
  const receiver = companionsOf(db, campaignId, sessionId, actorId).find((companion) => companion.id === toActorId);
  if (!receiver) return reject("the companion is not here", `${name} still has ${thing.name}`);
  if (thing.entry?.equipped)
    reject("an equipped item cannot be handed over", `${name} is still using ${thing.name}; it has to come off first`);
  if (thing.entry)
    createInventoryRepository(db, scope.deps, () => {}).mutateInventoryForActor(
      gmPrincipal(scope),
      campaignId,
      actorId,
      {
        kind: "gift",
        recipientActorId: toActorId,
        entryId: thing.itemId,
        item: itemReference(thing.entry),
        quantity: effect.quantity,
        expectedRevision: getM15ActorRevision(db, campaignId, actorId),
        idempotencyKey: `fx:${newId(scope.deps)}`,
      },
    );
  else {
    countKeepsake(scope, actorId, thing.name, -effect.quantity);
    countKeepsake(scope, toActorId, thing.name, effect.quantity);
  }
  return `${name} gives ${thing.name} to ${receiver.name}`;
}

/** Draws a weapon as part of the act, putting away what was in that hand. */
function takeInHand(scope: Scope, itemId: string): string {
  const { db, campaignId } = scope;
  const actorId = requireActor(scope);
  const { name } = named(scope, "actor", actorId);
  const ready = weaponReadiness(db, campaignId, actorId, itemId) ?? reject("the character has no such weapon");
  if ("refusal" in ready) return reject("the weapon cannot be taken in hand", ready.refusal.replace(/[.]$/u, ""));
  if (ready.inHand) return reject("the weapon is in hand already");
  wieldWeapon(db, scope.deps, { principalId: gmPrincipal(scope), campaignId, actorId }, itemId);
  return `${name} takes the ${ready.name} in hand`;
}

const isMagical = (scope: Scope, itemId: string): boolean =>
  Boolean(
    scope.db
      .prepare(
        `SELECT 1 FROM rpg_inventory_entries_v25 entry JOIN rpg_catalog_definitions definition
          ON definition.pack_id=entry.item_pack_id AND definition.pack_version=entry.item_pack_version
          AND definition.kind='item' AND definition.definition_id=entry.item_definition_id
        WHERE entry.campaign_id=? AND entry.entry_id=?
          AND json_extract(definition.definition_json,'$.mechanics.magic') IS NOT NULL`,
      )
      .get(scope.campaignId, itemId),
  );

/** Sells something at the server's price. Costly things go only when the player's own words name them. */
function sell(scope: Scope, effect: { itemId: string; quantity: number; npcId: string | null }): string {
  const { db, campaignId } = scope;
  const actorId = requireActor(scope);
  const thing = carried(scope, actorId, effect.itemId, effect.quantity);
  const { name } = named(scope, "actor", actorId);
  const kept = `${name} still has ${thing.name}`;
  if (actorHasActiveEncounter(db, campaignId, actorId)) reject("nobody trades in a fight", kept);
  if (effect.npcId) {
    const buyer = named(scope, "npc", effect.npcId);
    const here = actorLocation(scope, actorId);
    if (!isNpcAlive(db, campaignId, effect.npcId) || !here || !isPresentAt(scope, effect.npcId, here))
      reject("the buyer is not here", kept);
    if (isHelpless(fatesOf(db, campaignId).get(effect.npcId))) reject("the buyer is in no state to trade", kept);
    if (regardFor(db, campaignId, effect.npcId, actorId) <= TRUST_TO_LEAVE)
      reject(
        "the buyer refuses to deal with the character",
        buyer.hidden ? kept : `${buyer.name} will not deal with ${name}`,
      );
  }
  if (thing.entry?.equipped)
    reject("an equipped item cannot be sold", `${name} is still using ${thing.name}; it has to come off first`);
  if (thing.entry && isMagical(scope, effect.itemId))
    reject("magic items are not sold by ruling", `${kept}; nobody here can pay what it is worth`);
  if (
    thing.entry &&
    scope.origin === "player-attempt" &&
    !delegated(db, campaignId) &&
    isImportantItem(db, thing.entry) &&
    !namesItem(declarationOf(db, scope.sourceId), thing.name)
  )
    reject("a costly sale must be named by the player", `${kept}. To sell it, say that you sell the ${thing.name}`);
  const purse = actorPurse(db, campaignId, actorId);
  if (!purse) return reject("the campaign has no currency");
  // A keepsake has no price anywhere, and an item the catalogue no longer lists is worth no more.
  const price = salePrice(worthOf(thing.entry ? ordinaryItem(db, campaignId, thing.name) : null, effect.quantity));
  remove(scope, actorId, thing, effect.quantity);
  const settled = movePurse(scope, price);
  return `${name} sells ${keepsakeText(thing.name, effect.quantity)}. ${settled}`;
}

/** Takes stolen goods off a hero again, as many as are still there and not worn or in hand. */
function takeBack(scope: Scope, actorId: string, label: string, asked: number): string | null {
  const { db, campaignId } = scope;
  const item = ordinaryItem(db, campaignId, label);
  const wanted = item?.plural && asked === 1 ? item.bundle : asked;
  const held = item
    ? (db
        .prepare(
          `SELECT entry_id id,quantity FROM rpg_inventory_entries_v25 WHERE campaign_id=? AND actor_id=? AND equipped=0
          AND item_pack_id=? AND item_pack_version=? AND item_definition_id=? ORDER BY rowid DESC`,
        )
        .all(campaignId, actorId, item.reference.packId, item.reference.packVersion, item.reference.definitionId) as {
        id: string;
        quantity: number;
      }[])
    : keepsakesOf(db, campaignId, actorId).filter(({ label: name }) => worldSlug(name, 52) === worldSlug(label, 52));
  let left = wanted;
  for (const { id, quantity } of held) {
    const taken = Math.min(left, quantity);
    if (taken > 0) remove(scope, actorId, carried(scope, actorId, id, taken), taken);
    left -= taken;
  }
  return left < wanted ? keepsakeText(label, item?.plural ? 1 : wanted - left) : null;
}

/** Adds a find to the pack: the ordinary item it names, or a keepsake when the catalogue has no such thing. */
function gainItem(scope: Scope, label: string, asked: number): string {
  const { db, campaignId } = scope;
  const actorId = requireActor(scope);
  const { name } = named(scope, "actor", actorId);
  const item = ordinaryItem(db, campaignId, label);
  // "A quiver of arrows" is the whole bundle; "arrow", five times, is five.
  const quantity = item?.plural && asked === 1 ? item.bundle : asked;
  if (!item) {
    countKeepsake(scope, actorId, label, quantity);
    return `${name} picks up ${label}`;
  }
  const worth = worthOf(item, quantity);
  if (worth > scope.findGold)
    reject(
      "the find is worth too much",
      `${name} does not have ${label}: something worth ${worth} gold has to be bought${
        worth <= EARNED_FIND_GOLD ? " or won with a roll" : ""
      }`,
    );
  scope.findGold -= worth;
  const inventory = createInventoryRepository(db, scope.deps, () => {});
  for (let left = quantity; left > 0; left -= item.stackable ? left : 1)
    try {
      inventory.grantItemToActor(gmPrincipal(scope), campaignId, actorId, {
        item: item.reference,
        stackable: item.stackable,
        quantity: item.stackable ? left : 1,
        expectedRevision: getM15ActorRevision(db, campaignId, actorId),
        idempotencyKey: `fx:${newId(scope.deps)}`,
      });
    } catch (error) {
      if (error instanceof InventoryCapacityError) reject("the pack is full", `${name} cannot carry any more`);
      throw error;
    }
  const known = label.toLowerCase().includes(item.name.toLowerCase());
  return `${name} picks up ${keepsakeText(label, quantity)}${known ? "" : ` (${item.name})`}`;
}

/** Takes the party to a place next door, or to one the server creates there. One journey per command. */
/** The most people a scene holds before the story may not add another, and the most ways out of a place. */
const MAX_PRESENT = 12;
const MAX_WAYS = 16;
const WHO = "who-they-are";

/**
 * Makes somebody the story brought in real, where the character stands. A person the story made before is fetched;
 * one the campaign prepared is not, or naming the quest giver would summon them.
 */
function introduceNpc(scope: Scope, effect: Extract<WorldEffect, { kind: "npc.introduce" }>): string | null {
  const { db, campaignId, sessionId } = scope;
  const actorId = requireActor(scope);
  const here = actorLocation(scope, actorId);
  const name = newcomerName(effect.name);
  if (!name || !here) return reject("that is not somebody who can be introduced");
  const slug = refSlug(name);
  if (
    [actorId, ...companionsOf(db, campaignId, sessionId, actorId).map(({ id }) => id)].some(
      (id) => refSlug(named(scope, "actor", id).name) === slug,
    )
  )
    return reject("that is a hero, not somebody new");
  const known = findByName(scope, "npc", name);
  if (known) {
    if (known.hidden) return reject("that person cannot appear here");
    if (!isNpcAlive(db, campaignId, known.id))
      return reject("that person cannot appear here", `${known.name} is gone and cannot be here`);
    if (isPresentAt(scope, known.id, here)) return reject("that person is already here");
    if (!known.improvised || isHelpless(fatesOf(db, campaignId).get(known.id)))
      return reject("that person is somewhere else", `${known.name} is not here`);
    movePresence(scope, sessionId, known.id, here);
    return `${known.name} is here`;
  }
  const { present } = db
    .prepare(
      `SELECT count(*) present FROM campaign_npc_presence_v43 WHERE campaign_id=? AND session_id=? AND state='present'
      AND location_id=?`,
    )
    .get(campaignId, sessionId, here) as { present: number };
  if (present >= MAX_PRESENT) return reject("the scene is crowded enough");
  const made = scope.deps.introduceNpc?.(gmPrincipal(scope), {
    campaignId,
    sessionId,
    actorId,
    name,
    about: effect.about,
  });
  if (!made) return reject("nobody new can be introduced here");
  if (!isPresentAt(scope, made.npcId, here)) movePresence(scope, sessionId, made.npcId, here);
  writeFact(scope, {
    subjectKind: "npc",
    subjectId: made.npcId,
    predicate: WHO,
    value: effect.about,
    visibility: "public",
    significance: "minor",
  });
  return `${made.name} is here: ${effect.about}`;
}

/** Puts a place the story brought up on the map, next to where the character stands. */
function introducePlace(scope: Scope, effect: Extract<WorldEffect, { kind: "place.introduce" }>): string | null {
  const { db, campaignId, sessionId } = scope;
  const actorId = requireActor(scope);
  const here = actorLocation(scope, actorId);
  if (!here) return reject("the character has no location");
  const name = effect.name.replace(/[.!?;:]+/g, " ").trim();
  if (!name || findByName(scope, "location", name) || knownPlace(db, campaignId, here, name))
    return reject("that place is already on the map");
  const { ways } = db
    .prepare("SELECT count(*) ways FROM campaign_location_connections_v28 WHERE campaign_id=? AND from_location_id=?")
    .get(campaignId, here) as { ways: number };
  if (ways >= MAX_WAYS) return reject("enough ways lead out of here already");
  const near = effect.near ?? true;
  const made = scope.deps.introducePlace?.(gmPrincipal(scope), {
    campaignId,
    sessionId,
    actorId,
    name,
    about: effect.about,
    near,
  });
  if (!made) return reject("no new place can be reached from here");
  writeFact(scope, {
    subjectKind: "location",
    subjectId: made.locationId,
    predicate: "what-it-is",
    value: effect.about,
    visibility: "public",
    significance: "minor",
  });
  return `${made.name} ${near ? "is close by" : "can be reached from here"}: ${effect.about}`;
}

/** "I go to Sosh" leads to where Sosh is, never to a new place called Sosh. */
function whereaboutsOf(scope: Scope, destination: string): KnownPlace | null {
  const { db, campaignId, sessionId } = scope;
  const wanted = refSlug(destination);
  // "Sosh, by the bins" is Sosh; "Miller Road" is a road.
  const means = (name: string) =>
    wanted === name ||
    (wanted.startsWith(`${name}-`) &&
      /^(?:by|at|in|near|beside|behind|under|on|outside|inside|who)-/.test(wanted.slice(name.length + 1)));
  const people = db
    .prepare("SELECT npc_id id,public_name name FROM campaign_npcs_v28 WHERE campaign_id=? ORDER BY npc_id")
    .all(campaignId) as { id: string; name: string }[];
  const person = people.find(({ id, name }) => means(refSlug(name)) && !named(scope, "npc", id).hidden);
  if (!person) return null;
  const at = db
    .prepare(
      `SELECT location_id id FROM campaign_npc_presence_v43 WHERE campaign_id=? AND session_id=? AND npc_id=?
      AND state='present'`,
    )
    .get(campaignId, sessionId, person.id) as { id: string } | undefined;
  const place = at && named(scope, "location", at.id);
  if (!place || place.hidden)
    return reject("that is a person nobody here can place", `Nobody here knows where ${person.name} is`);
  return { id: at.id, name: place.name, hidden: false, connectionId: null };
}

function travel(scope: Scope, destination: string, near: boolean): string {
  const { db, deps, campaignId, sessionId } = scope;
  const actorId = requireActor(scope);
  const { name } = named(scope, "actor", actorId);
  if (scope.travelled) reject("only one journey fits in a turn");
  if (actorHasActiveEncounter(db, campaignId, actorId))
    reject("the fight is not over", `${name} cannot leave mid-fight`);
  const from = locationOfActor(db, campaignId, sessionId, actorId);
  if (!from) return reject("the character has no location");
  const party = travellingParty(db, campaignId, sessionId, actorId);
  const place = knownPlace(db, campaignId, from, destination) ?? whereaboutsOf(scope, destination);
  const here = named(scope, "location", from).name;
  const lost = `${name} finds no way there and is still at ${here}`;
  const followers = [
    ...followersAt(db, campaignId, sessionId, from, party),
    ...captivesAt(db, campaignId, sessionId, from, party),
  ]
    .filter((follower) => !named(scope, "npc", follower.id).hidden)
    .map((follower) => follower.name);
  let arrived: string;
  let ahead: string | null = null;
  if (place) {
    if (place.id === from) return reject("the party is already there", `${name} is already at ${here}`);
    // A known place further off is reached over the roads in between.
    const way = place.hidden ? null : place.connectionId ? [place.connectionId] : wayTo(db, campaignId, from, place.id);
    if (!way) return reject("no open route leads there", lost);
    ahead = walkedAhead(db, { campaignId, sessionId, actorId, way });
    const revision =
      (
        db
          .prepare("SELECT revision FROM world_mutation_revisions_v28 WHERE campaign_id=? AND session_id=?")
          .get(campaignId, sessionId) as { revision: number } | undefined
      )?.revision ?? 0;
    try {
      way.forEach((connectionId, leg) =>
        executeActorTravelInTransaction(
          db,
          deps,
          gmPrincipal(scope),
          sessionId,
          actorId,
          {
            connectionId,
            partyActorIds: party,
            expectedRevision: revision + leg,
            idempotencyKey: `fx:${newId(deps)}`,
          },
          ahead !== null,
        ),
      );
    } catch (error) {
      if (error instanceof WorldUnavailableError) reject("the route is not passable", lost);
      throw error;
    }
    arrived = place.name;
  } else {
    const created = deps.travelToNewPlace?.(gmPrincipal(scope), {
      campaignId,
      sessionId,
      actorId,
      partyActorIds: party,
      destination: destination.replace(/[.!?;:]+/g, " "),
      near,
    });
    if (!created) return reject("no such place can be reached from here", lost);
    arrived = created.name;
  }
  scope.travelled = true;
  const others = [...party.slice(1).map((id) => named(scope, "actor", id).name), ...followers];
  return `${[name, ...others].join(" and ")} ${others.length ? "travel" : "travels"} to ${arrived}${ahead ? `, together with ${ahead}` : ""}`;
}

/** Errors that indicate a defect or storage failure must abort the whole command. */
const isFatal = (error: unknown) =>
  !(error instanceof Error) ||
  ["TypeError", "ReferenceError", "SyntaxError", "SqliteError"].includes(error.constructor.name);

const SERVER_ADDITIONS = 10;

/** Applies each effect in its own savepoint so a rejected one leaves nothing behind. */
function applyEach(
  scope: Scope,
  effects: readonly unknown[],
  applied: AppliedWorldEffect[],
  rejected: RejectedWorldEffect[],
): void {
  // A ruling's own list is cut to size when it is read; the server then adds its people, its journey, a clue
  // and what the world does of its own accord.
  const limit = MAX_WORLD_EFFECTS + (scope.origin === "player-attempt" ? SERVER_ADDITIONS : 0);
  for (const [index, raw] of effects.entries()) {
    const parsed = worldEffectSchema.safeParse(raw);
    if (index >= limit || !parsed.success) {
      rejected.push({
        effect: raw as WorldEffect,
        reason: parsed.success ? "too many effects in one command" : "effect is malformed",
      });
      continue;
    }
    const mark = scope.extra.length;
    let effect = parsed.data;
    try {
      effect = withKnownIds(scope, effect);
      const summary = scope.db.transaction(() => applyEffect(scope, effect))();
      applied.push({ effect, summary }, ...scope.extra.splice(mark));
    } catch (error) {
      scope.extra.length = mark;
      if (isFatal(error)) throw error;
      rejected.push({
        effect,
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

/** Lets the people who were there make up their minds about what the hero did. */
function judge(
  scope: Scope,
  deed: DeedInput,
  witnesses: readonly string[],
  locationId: string | null,
  applied: AppliedWorldEffect[],
  /** The companions who stood with the hero before the act. */
  beside: readonly Companion[],
): void {
  const loot = applied.find(({ effect }) => effect.kind === "item.gain")?.effect;
  // Companions first, so that anybody who leaves over this can say why.
  applied.push(...reactToDeed(companionScope(scope), deed, beside, witnesses).map(companyLine));
  const { summary, npcIds } = witnessDeedInTransaction(deedScope(scope), deed, {
    witnesses,
    locationId,
    loot: loot?.kind === "item.gain" ? loot.label : null,
    settled: new Set(applied.flatMap(({ effect }) => (effect.kind === "npc.attitude" ? [effect.npcId] : []))),
  });
  if (npcIds[0])
    applied.push({
      effect: { kind: "npc.attitude", npcId: npcIds[0], actorId: deed.actorId, affinity: 0, trust: 0, fear: 0 },
      summary,
    });
  const crime = recordCrime(lawScope(scope), deed, locationId, applied);
  if (crime) applied.push({ effect: { kind: "law.change", does: "report", actorId: deed.actorId }, summary: crime });
  applied.push(...scope.extra.splice(0));
}

/**
 * Whoever joins does so before the party sets off, and people met on a journey are met where it ends. Places are
 * put on the map first, so a journey can lead there.
 */
function inOrder(effects: readonly WorldEffect[]): WorldEffect[] {
  const joining = new Set(effects.flatMap((effect) => (effect.kind === "npc.join" ? [refSlug(effect.npcId)] : [])));
  const newcomers = effects.some((effect) => effect.kind === "npc.introduce");
  const rank = (effect: WorldEffect): number => {
    if (effect.kind === "npc.introduce") return joining.has(refSlug(effect.name)) ? 0 : 4;
    // Whoever is taken along, or left behind, is so before the party sets off.
    if (effect.kind === "npc.join" || effect.kind === "npc.fate") return 1;
    // The law is answered on the spot; it comes, or is fought, where the act has led.
    if (effect.kind === "law.change") return effect.does === "visit" || effect.does === "resist" ? 5 : 1;
    if (effect.kind === "place.introduce") return 2;
    return effect.kind === "party.travel" && newcomers ? 3 : 5;
  };
  return effects
    .map((effect, index) => ({ effect, index }))
    .sort((a, b) => rank(a.effect) - rank(b.effect) || a.index - b.index)
    .map(({ effect }) => effect);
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
    const request = canonical({
      sessionId,
      actorId,
      origin,
      sourceId: input.sourceId,
      effects: input.effects,
      ...(input.deed ? { deed: input.deed } : {}),
      ...(input.earned ? { earned: true } : {}),
    });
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
      // The game master's own gifts have no limit.
      findGold: origin !== "player-attempt" ? Infinity : input.earned ? EARNED_FIND_GOLD : FREE_FIND_GOLD,
      aimPays: input.earned ?? false,
      extra: [],
    };
    const applied: AppliedWorldEffect[] = [];
    const rejected: RejectedWorldEffect[] = [];
    const began = elapsedMinutes(db, campaignId, sessionId);
    // The act itself may empty the place or take the hero elsewhere, so who is watching is settled first.
    const { deed } = input;
    const witnesses = deed ? witnessesOf(db, campaignId, sessionId, deed.actorId) : [];
    const scene = deed ? actorLocation(scope, deed.actorId) : null;
    const beside = deed ? companionsBeside(db, campaignId, sessionId, deed.actorId) : [];
    // What was bought happens only if it was paid for, so the price is settled first and as one sum.
    const price = input.effects.reduce((sum, effect) => sum + (effect.kind === "money.pay" ? effect.amount : 0), 0);
    if (price > 0) applyEach(scope, [{ kind: "money.pay", amount: price }], applied, rejected);
    // What is paid for is not a find.
    if (!rejected.length) scope.findGold += price;
    const rest = inOrder(input.effects.filter((effect) => effect.kind !== "money.pay"));
    if (rejected.length) rejected.push(...rest.map((effect) => ({ effect, reason: "the payment was not made" })));
    else {
      applyEach(scope, rest, applied, rejected);
      if (deed) judge(scope, committedDeed(deed, applied), witnesses, scene, applied, beside);
    }
    // Nobody reads the changes of a command that only writes down what a companion is like or said.
    if (!input.effects.length || input.effects.some((effect) => effect.kind !== "companion.change"))
      tend(scope, applied);
    tellDaylight(db, campaignId, sessionId, began, applied);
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
      findGold: Infinity,
      aimPays: false,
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
    if (toMinutes > fromMinutes) {
      for (const { npcId, summary } of wakeSleepers(fateScope(scope, toMinutes)))
        applied.push({ effect: { kind: "npc.fate", npcId, does: "wake" }, summary });
      for (const { summary, npcId, actorId } of spreadNewsInTransaction(deedScope(scope)))
        applied.push({
          effect: { kind: "npc.attitude", npcId, actorId, affinity: 0, trust: 0, fear: 0 },
          summary,
        });
      for (const summary of lawCatchesUp(lawScope(scope)))
        applied.push({ effect: { kind: "law.change", does: "report" }, summary });
      applied.push(...scope.extra.splice(0));
    }
    tend(scope, applied);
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
