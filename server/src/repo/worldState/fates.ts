/**
 * What becomes of people who were beaten, bound or who gave up. Somebody brought down by hand is out cold instead of
 * dead, and stays at the heroes' mercy until they are finished, freed or left behind. One secret fact on the person
 * says how things stand, so a rewind takes it back with everything else.
 */
import type DatabaseDriver from "better-sqlite3";
import type { AttemptFate, AttemptRuling, ChangeKind, WorldEffect, WorldVisibility } from "@velvet/contracts";
import { combatantsOf, npcBehindCombatant } from "../autopilotReadRepo.js";
import { isAutonomousCampaign, isHumanoid } from "../encounter/enemyTactics.js";
import { reactionTo } from "./deeds.js";
import { changeKindOf } from "./changeKinds.js";
import { isNpcAlive, refSlug } from "./worldEffects.js";
import { publicNameOf, type PublicName } from "./worldStateNames.js";

const STATE = "fate-state";
const FATE = "fate";
/** World minutes somebody knocked out stays down. */
export const MINUTES_OUT_COLD = 60;
/** What waking up beaten does to somebody's view of whoever did it. */
const GRUDGE = { trust: -8, affinity: -8, fear: 10 };

export interface Fate {
  /** The room whose clock they wake by. */
  sessionId: string;
  /** The world minute they come round by themselves; null while they are awake. */
  outUntil: number | null;
  bound: boolean;
  /** The hero who takes them along. */
  along: string | null;
  /** The hero who beat them. */
  by: string | null;
}

export const isFateFact = (fact: { subjectKind: string; predicate: string }) =>
  fact.subjectKind === "npc" && fact.predicate === STATE;

/** Everybody at the heroes' mercy. Nobody ever is in an assisted campaign. */
export function fatesOf(db: DatabaseDriver.Database, campaignId: string): Map<string, Fate> {
  if (!isAutonomousCampaign(db, campaignId)) return new Map();
  const rows = db
    .prepare(
      `SELECT subject_id id,value_text value FROM world_facts WHERE campaign_id=? AND subject_kind='npc'
      AND predicate='${STATE}' AND superseded_at IS NULL ORDER BY subject_id`,
    )
    .all(campaignId) as { id: string; value: string }[];
  return new Map(rows.map((row) => [row.id, JSON.parse(row.value) as Fate]));
}
export const isOutCold = (fate: Fate | undefined): boolean => Boolean(fate && fate.outUntil !== null);
/** Unable to act, fight or walk away. Whoever only gave up still can. */
export const isHelpless = (fate: Fate | undefined): boolean => Boolean(fate && (fate.bound || fate.outUntil !== null));

/** How things stand with somebody, in words a ruling and a player can both read. */
export const fateWords = (fate: Fate): string =>
  [
    isOutCold(fate) ? "out cold" : null,
    fate.bound ? "held captive" : null,
    isHelpless(fate) ? null : "beaten and at the heroes' mercy",
    fate.along ? "taken along by the party" : null,
  ]
    .filter(Boolean)
    .join(" and ");

/** People taken along by one of these heroes, whether they like it or not. They travel, but they fight for nobody. */
export function captivesAt(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  locationId: string,
  actorIds: readonly string[],
): { id: string; name: string }[] {
  return [...fatesOf(db, campaignId)].flatMap(([id, fate]) => {
    const npc = publicNameOf(db, campaignId, "npc", id);
    return npc && fate.along && actorIds.includes(fate.along) && whereIs(db, campaignId, sessionId, id) === locationId
      ? [{ id, name: npc.name }]
      : [];
  });
}

const whereIs = (db: DatabaseDriver.Database, campaignId: string, sessionId: string, npcId: string): string | null =>
  (
    db
      .prepare(
        `SELECT location_id id FROM campaign_npc_presence_v43 WHERE campaign_id=? AND session_id=? AND npc_id=?
        AND state='present'`,
      )
      .get(campaignId, sessionId, npcId) as { id: string | null } | undefined
  )?.id ?? null;

const KILLING = new RegExp(
  [
    "kill(?:s|ing)?",
    "(?:slay|murder|slaughter|execut|behead|decapitat|assassinat)(?:e|s|es|ing)?(?! of\\b)",
    // "I finish my ale" and "finish this fight" kill nobody.
    "finish(?:es|ing)?(?! (?:my|our|up|(?:the|this) (?:fight|brawl))\\b)",
    "(?:cut|slit|slic|slash)(?:s|e|es|ting|ing)? (?:\\S+ ){0,3}throat",
    "to (?:the )?death",
    "end(?:s|ing)? (?:his|her|their|its) life",
  ]
    .map((word) => `\\b${word}\\b`)
    .join("|"),
  "iu",
);
const SPARING =
  /\b(?:not|never|without|instead of|rather than|avoid(?:ing)?|\w+n['’]t)\b(?: \S+){0,3}? (?:kill|slay|murder|finish|execut|behead)\S*/giu;

/** Whether the player says that somebody is to die of this. */
export const meansToKill = (declaration: string): boolean =>
  KILLING.test(declaration.replace(/\s+/gu, " ").replace(SPARING, " "));

interface Blow {
  actorId: string | null;
  at: string;
  /** Struck in a way nobody can hold back: a shot, a throw or something crushing. */
  deadly: boolean;
}
type StoredBlow = {
  resolution?: {
    actingCombatantId: string;
    outcomes: { kind: string; targetId?: string; statusAfter?: string; rangeFeet?: number }[];
  };
  movement?: {
    combatantId: string;
    reactions: { reactorCombatantId: string; outcome: { statusAfter: string } }[];
  };
  stunt?: { targetId: string; felled?: boolean };
};

/** The blow by hand, or trick, that brought a combatant down; null when a spell or something else did. */
function lastBlow(db: DatabaseDriver.Database, encounterId: string, combatantId: string): Blow | null {
  const rows = db
    .prepare(
      `SELECT receipt.canonical_result_json result,command.canonical_request_json request,receipt.occurred_at at
      FROM combat_receipts_v27 receipt JOIN combat_commands_v27 command USING(encounter_id,command_id)
      WHERE receipt.encounter_id=? ORDER BY command.rowid DESC`,
    )
    .iterate(encounterId) as IterableIterator<{ result: string; request: string; at: string }>;
  const heroOf = (id: string | undefined) =>
    (
      db.prepare("SELECT actor_id id FROM combatant WHERE encounter_id=? AND combatant_id=?").get(encounterId, id) as
        { id: string | null } | undefined
    )?.id ?? null;
  let found: { by: string | undefined; at: string; deadly: boolean } | null = null;
  for (const { result, request, at } of rows) {
    const { resolution, movement, stunt } = JSON.parse(result) as StoredBlow;
    const struck = resolution?.outcomes?.find(
      (outcome) => outcome.kind === "damage" && outcome.targetId === combatantId && isFallen(outcome.statusAfter ?? ""),
    );
    const reaction =
      movement?.combatantId === combatantId
        ? movement.reactions.find((value) => isFallen(value.outcome.statusAfter))
        : undefined;
    if (stunt?.felled && stunt.targetId === combatantId)
      found = {
        by: resolution?.actingCombatantId,
        at,
        deadly: (JSON.parse(request) as { stunt?: { heavy?: boolean } }).stunt?.heavy === true,
      };
    else if (struck) found = { by: resolution!.actingCombatantId, at, deadly: struck.rangeFeet !== undefined };
    else if (reaction) found = { by: reaction.reactorCombatantId, at, deadly: false };
    if (found) break;
  }
  return found && { actorId: heroOf(found.by), at: found.at, deadly: found.deadly };
}
const isFallen = (status: string) => status === "defeated" || status === "dead";

/** The turn during which something happened; null for a blow struck from the combat page, which no words go with. */
const turnDuring = (db: DatabaseDriver.Database, campaignId: string, sessionId: string, at: string) =>
  db
    .prepare(
      `SELECT declaration,actor_id actorId FROM adventure_turns WHERE campaign_id=? AND session_id=? AND mode='original'
      AND created_at<=? AND (state NOT IN ('completed','cancelled','failed') OR updated_at>=?) ORDER BY rowid DESC LIMIT 1`,
    )
    .get(campaignId, sessionId, at, at) as { declaration: string; actorId: string } | undefined;

/** What a lost fight does to the person who went down in it: dead, or only out cold. */
export function fallOf(
  db: DatabaseDriver.Database,
  fight: { campaignId: string; sessionId: string; encounterId: string; combatantId: string; npcId: string },
): WorldEffect {
  const { campaignId, sessionId, encounterId, combatantId, npcId } = fight;
  const dead: WorldEffect = { kind: "entity.status", entityKind: "npc", entityId: npcId, status: "dead" };
  const body = db
    .prepare("SELECT definition_id id FROM encounter_enemy_provenance_v31 WHERE combatant_id=?")
    .get(combatantId) as { id: string } | undefined;
  const blow = body && isHumanoid(body.id) ? lastBlow(db, encounterId, combatantId) : null;
  if (!blow || blow.deadly) return dead;
  const turn = turnDuring(db, campaignId, sessionId, blow.at);
  if (turn && meansToKill(turn.declaration)) return dead;
  return { kind: "npc.fate", npcId, does: "lay-low", byActorId: blow.actorId ?? turn?.actorId ?? null };
}

/** The hero may be the one who gives up. */
const HERO_YIELDS = /\b(?:i|we) (?:\S+ )?(?:surrender|yield|give (?:up|in))\b|\b(?:my|our) surrender\b/iu;
/** Whoever still stands against the heroes when the other side gives up. */
export const yieldingIn = (
  db: DatabaseDriver.Database,
  campaignId: string,
  encounterId: string,
  declaration: string,
): string[] =>
  !isAutonomousCampaign(db, campaignId) || HERO_YIELDS.test(declaration)
    ? []
    : combatantsOf(db, encounterId).flatMap((value) => {
        const enemy = value.kind === "enemy" && value.team === "enemies" && value.status === "active";
        return (enemy && npcBehindCombatant(db, campaignId, value.combatantId)) || [];
      });

/** The parts of a world command this module needs; its writers stay with the command. */
export interface FateScope {
  db: DatabaseDriver.Database;
  campaignId: string;
  sessionId: string;
  actorId: string | null;
  origin: string;
  now: number;
  nameOf(npcId: string): PublicName;
  write(npcId: string, predicate: string, value: string, visibility: WorldVisibility, major: boolean): void;
  drop(npcId: string, predicate: string): void;
  shift(npcId: string, actorId: string, by: { trust: number; affinity: number; fear: number }): void;
  partWays(npcId: string): void;
  /** Puts somebody who was nowhere in particular where the hero stands. */
  placeBeside(npcId: string, actorId: string): void;
  /** Takes them out of the story's reach: captured for good. */
  capture(npcId: string): void;
  reject(reason: string, playerNotice?: string): never;
}

function record(scope: FateScope, npcId: string, fate: Fate): void {
  const { name, hidden } = scope.nameOf(npcId);
  // Nobody follows the party of their own will from here on.
  scope.partWays(npcId);
  scope.write(npcId, STATE, JSON.stringify(fate), "gm", false);
  scope.write(npcId, FATE, `${name} is ${fateWords(fate)}`, hidden ? "gm" : "public", fate.bound);
}
/** They are nobody's concern any more. */
export const endFate = (scope: Pick<FateScope, "drop">, npcId: string): void => scope.drop(npcId, STATE);

function comeRound(scope: FateScope, npcId: string, fate: Fate): string {
  record(scope, npcId, { ...fate, outUntil: null });
  if (fate.by) scope.shift(npcId, fate.by, GRUDGE);
  return `${scope.nameOf(npcId).name} comes round`;
}

/** Makes a captive of somebody overpowered by a won roll, who may have been free until now. */
export function takeCaptive(scope: FateScope, npcId: string): string | null {
  const { db, campaignId, sessionId, actorId } = scope;
  const { name, hidden } = scope.nameOf(npcId);
  const fate = fatesOf(db, campaignId).get(npcId);
  if (!isNpcAlive(db, campaignId, npcId)) scope.reject("NPC is not available");
  if (fate?.bound) scope.reject("the NPC is a captive already");
  record(scope, npcId, { ...(fate ?? { sessionId, outUntil: null, along: null, by: actorId }), bound: true });
  return hidden ? null : `${name} is your captive`;
}

/** Hands somebody at the heroes' mercy over to whoever keeps the law. They leave the scene for good. */
export function surrenderToLaw(scope: FateScope, npcId: string): string | null {
  const { name, hidden } = scope.nameOf(npcId);
  if (!fatesOf(scope.db, scope.campaignId).has(npcId)) scope.reject("the NPC is at nobody's mercy");
  scope.capture(npcId);
  return hidden ? null : `${name} is handed over to the law`;
}

/** Applies one turn of somebody's fate and returns its player-safe summary. */
export function applyFate(scope: FateScope, effect: Extract<WorldEffect, { kind: "npc.fate" }>): string | null {
  const { db, campaignId, sessionId } = scope;
  const { npcId, does } = effect;
  const fate = fatesOf(db, campaignId).get(npcId);
  // Whoever acts of their own accord again is at nobody's mercy; most people never were.
  if (does === "rise") {
    if (!fate) return null;
    endFate(scope, npcId);
    scope.drop(npcId, FATE);
    return null;
  }
  if (scope.origin === "director" || scope.origin === "reconcile") scope.reject("fates are not decided this way");
  if (!isAutonomousCampaign(db, campaignId)) scope.reject("the game master decides fates here");
  const { name, hidden } = scope.nameOf(npcId);
  if (!isNpcAlive(db, campaignId, npcId)) scope.reject("NPC is not available");
  const told = (line: string) => (hidden ? null : line);
  const by = effect.byActorId ?? scope.actorId;
  if (does === "lay-low") {
    record(scope, npcId, { sessionId, outUntil: scope.now + MINUTES_OUT_COLD, bound: false, along: null, by });
    if (by) scope.placeBeside(npcId, by);
    return told(`${name} is out cold`);
  }
  if (does === "yield") {
    if (fate) return null;
    record(scope, npcId, { sessionId, outUntil: null, bound: false, along: null, by });
    return told(`${name} gives up`);
  }
  if (!fate) return scope.reject("the NPC is at nobody's mercy");
  switch (does) {
    case "bind":
      // A captive who was taken along stays behind when they are tied up again.
      if (fate.bound && !fate.along) scope.reject("the NPC is a captive already");
      record(scope, npcId, { ...fate, bound: true, along: null });
      return told(fate.bound ? `${name} is left here, tied up` : `${name} is your captive`);
    case "wake":
      if (!isOutCold(fate)) scope.reject("the NPC is awake");
      return told(comeRound(scope, npcId, fate));
    case "take-along": {
      const hero = by ?? scope.reject("this effect needs an acting character");
      if (fate.along === hero) scope.reject("the NPC is taken along already");
      record(scope, npcId, { ...fate, along: hero });
      return told(`${name} is taken along`);
    }
    case "release":
      endFate(scope, npcId);
      scope.write(npcId, FATE, `${name} was let go`, hidden ? "gm" : "public", false);
      // Whoever is awake judges it with everybody else who sees it.
      if (by && isOutCold(fate)) scope.shift(npcId, by, reactionTo("kindness", "victim"));
      return told(`${name} goes free`);
  }
}

/** Refuses what somebody cannot do while out cold or tied up. */
export function requireFree(scope: FateScope, npcId: string): void {
  const fate = fatesOf(scope.db, scope.campaignId).get(npcId);
  if (fate && isHelpless(fate)) {
    const { name, hidden } = scope.nameOf(npcId);
    scope.reject("the NPC is in no state to do that", hidden ? undefined : `${name} is ${fateWords(fate)}`);
  }
}

/** World time passes: the beaten come round, and whoever was left behind unbound is free again. */
export function wakeSleepers(scope: FateScope): { npcId: string; summary: string | null }[] {
  const { db, campaignId, sessionId } = scope;
  const watched = db.prepare(
    "SELECT 1 FROM campaign_actor_locations_v28 WHERE campaign_id=? AND session_id=? AND location_id=?",
  );
  return [...fatesOf(db, campaignId)].flatMap(([npcId, fate]) => {
    if (fate.sessionId !== sessionId || !isNpcAlive(db, campaignId, npcId)) return [];
    if (fate.outUntil !== null && fate.outUntil > scope.now) return [];
    const { name, hidden } = scope.nameOf(npcId);
    const here = Boolean(watched.get(campaignId, sessionId, whereIs(db, campaignId, sessionId, npcId)));
    if (fate.bound || here) {
      if (fate.outUntil === null) return [];
      const summary = comeRound(scope, npcId, fate);
      return [{ npcId, summary: hidden || !here ? null : summary }];
    }
    endFate(scope, npcId);
    if (fate.outUntil !== null && fate.by) scope.shift(npcId, fate.by, GRUDGE);
    const hero = fate.by ? publicNameOf(db, campaignId, "actor", fate.by)?.name : null;
    // The heroes are not there to see it, so only the game master knows.
    scope.write(npcId, FATE, `${name} was beaten${hero ? ` by ${hero}` : ""}, but is up and free again`, "gm", false);
    return [{ npcId, summary: null }];
  });
}

/**
 * Settles before any die is rolled what a ruling does with somebody at the heroes' mercy. Violence against a person
 * who cannot fight back is a killing when that is what was meant, and only rough handling otherwise.
 */
export function fitFate(
  ruling: AttemptRuling,
  declaration: string,
  here: readonly { id: string; name: string }[],
  fates: ReadonlyMap<string, Fate>,
): AttemptRuling {
  const named = (reference: string | null | undefined) =>
    reference
      ? here.find(
          (person) => fates.has(person.id) && (person.id === reference || refSlug(person.name) === refSlug(reference)),
        )
      : undefined;
  if (ruling.kind === "impossible" || ruling.kind === "clarify") return { ...ruling, fate: null };
  const status = (value: string) =>
    ruling.effectsOnSuccess.flatMap((effect) =>
      effect.kind === "entity.status" && effect.entityKind === "npc" && effect.status === value
        ? (named(effect.entityId) ?? [])
        : [],
    )[0];
  const victim =
    ruling.deed?.kind === "violence" ? (named(ruling.deed.npcId) ?? named(ruling.stunt?.target)) : undefined;
  const subject = named(ruling.fate?.npcId);
  const slain = status("dead") ?? (victim && isHelpless(fates.get(victim.id)) && meansToKill(declaration) && victim);
  const taken = status("captured");
  const fate: AttemptFate | null =
    ruling.fate && subject
      ? { npcId: subject.id, does: ruling.fate.does }
      : slain
        ? { npcId: slain.id, does: "finish" }
        : taken
          ? { npcId: taken.id, does: "bind" }
          : null;
  if (!fate) return { ...ruling, fate: null, ...(victim ? { deed: { ...ruling.deed!, npcId: victim.id } } : {}) };
  const deed: AttemptRuling["deed"] =
    fate.does === "finish"
      ? { kind: "violence", npcId: fate.npcId }
      : fate.does === "release"
        ? { kind: "kindness", npcId: fate.npcId }
        : // The blow that put them there was judged when it fell.
          victim?.id === fate.npcId
          ? null
          : ruling.deed;
  // Letting somebody go in so many words is a deed, even when it was only said.
  return { ...ruling, fate, deed, kind: ruling.kind === "conversation" ? "automatic" : ruling.kind };
}

/** The people violence still starts a fight with. */
export const ableToFight = <T extends { id: string }>(
  here: readonly T[],
  fates: ReadonlyMap<string, Fate>,
  fate: AttemptFate | null | undefined,
): T[] => here.filter(({ id }) => !isHelpless(fates.get(id)) && !(fate?.does === "finish" && fate.npcId === id));

/** What the ruling's answer about somebody's fate changes, once the act has worked. */
export const fateMoves = (
  db: DatabaseDriver.Database,
  campaignId: string,
  fate: AttemptFate | null | undefined,
  present: ReadonlySet<string>,
): WorldEffect[] => {
  if (!fate || !present.has(fate.npcId) || !fatesOf(db, campaignId).has(fate.npcId)) return [];
  const { npcId, does } = fate;
  if (does === "hand-over") return [{ kind: "law.change", does, npcId }];
  return does === "finish"
    ? [{ kind: "entity.status", entityKind: "npc", entityId: npcId, status: "dead" }]
    : [{ kind: "npc.fate", npcId, does }];
};

/** What the end of a fight, or the passing of time, did to people's fates and company or told the law during a turn: lines players may read. */
export const fateChangesDuringTurn = (
  db: DatabaseDriver.Database,
  turnId: string,
): { summary: string; kind: ChangeKind }[] =>
  (
    db
      .prepare(
        `SELECT json_extract(applied.value,'$.effect') effect,json_extract(applied.value,'$.summary') summary
        FROM adventure_turns turn
        JOIN world_effect_commands command ON command.campaign_id=turn.campaign_id AND command.session_id=turn.session_id
          AND command.timeline_id=turn.timeline_id AND command.origin IN ('combat','world-tick')
          AND command.occurred_at BETWEEN turn.created_at AND turn.updated_at
        JOIN json_each(command.result_json,'$.applied') applied
        WHERE turn.id=? AND turn.mode='original' AND json_extract(applied.value,'$.effect.kind') IN ('npc.fate','law.change','fight.goal','defeat.change','companion.change','item.wield')
          AND json_extract(applied.value,'$.summary') IS NOT NULL ORDER BY command.rowid`,
      )
      .all(turnId) as { effect: string; summary: string }[]
  ).map((row) => ({ summary: row.summary, kind: changeKindOf(JSON.parse(row.effect) as WorldEffect) }));

/** The same lines on their own. */
export const fatesDuringTurn = (db: DatabaseDriver.Database, turnId: string): string[] =>
  fateChangesDuringTurn(db, turnId).map((change) => change.summary);

/** Who was only knocked out in a fight, by name. */
export const laidLowIn = (db: DatabaseDriver.Database, campaignId: string, outcomeKey: string): string[] =>
  (
    db
      .prepare(
        `SELECT json_extract(applied.value,'$.effect.npcId') id FROM world_effect_commands command,
          json_each(command.result_json,'$.applied') applied
        WHERE command.campaign_id=? AND command.idempotency_key=?
          AND json_extract(applied.value,'$.effect.does')='lay-low'`,
      )
      .all(campaignId, outcomeKey) as { id: string }[]
  ).flatMap(({ id }) => {
    const npc = publicNameOf(db, campaignId, "npc", id);
    return npc && !npc.hidden ? [npc.name] : [];
  });
