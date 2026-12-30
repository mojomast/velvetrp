/**
 * What losing a fight leads to. Who won decides it, without asking a model: the law jails, a companion still standing
 * carries the fallen off, somebody with a grudge holds them, people rob them and beasts leave them for whoever finds
 * them. What was taken and who holds whom are facts, so a rewind takes them back. Gear a hero is built on stays theirs.
 */
import type DatabaseDriver from "better-sqlite3";
import { itemCatalogDefinitionSchema, type WorldEffect, type WorldVisibility } from "@velvet/contracts";
import { combatantsOf, npcBehindCombatant, type AutopilotCombatant } from "../autopilotReadRepo.js";
import { isAutonomousCampaign, isHumanoid } from "../encounter/enemyTactics.js";
import { actorHealth, actorPurse } from "./actorPurse.js";
import { listed, regardFor, REFUSES_DEALINGS } from "./deeds.js";
import { fatesOf } from "./fates.js";
import { resistedOfficer } from "./law.js";
import { keepsakeText } from "./loot.js";
import { followersAt, followersOf } from "./partyFollowers.js";
import { locationOfActor } from "./partyTravel.js";
import { elapsedMinutes, isNpcAlive, sha } from "./worldEffects.js";
import { publicNameOf } from "./worldStateNames.js";

const RECOVERY_MINUTES = 480;
const DAY = 1440;
/** A captor who has had nothing from anybody for this long gives up on it. */
const DAYS_HELD = 3;
/** What a robber leaves a hero, and the most they make off with. */
const LEFT_IN_PURSE = 5;
const MOST_ROBBED = 100;
const MOST_ITEM_GOLD = 10;
/** What a caster cannot do without, however cheap it is. */
const FOCUS = /holy|symbol|focus|component|spellbook|wand|orb|crystal|totem|sprig|yew|staff|rod/iu;

const CAPTIVITY = "captivity";
const HELD = "held-captive";
const MARK = "defeat-mark";
const KEPT_FACT = /^kept-[0-9a-f]{12}$/;
const LOST_FACT = /^lost-to-[0-9a-f]{12}$/;

/** The server's own bookkeeping, which nobody is shown. */
export const isDefeatFact = (fact: { subjectKind: string; predicate: string }) =>
  (fact.subjectKind === "actor" && (fact.predicate === CAPTIVITY || KEPT_FACT.test(fact.predicate))) ||
  (fact.subjectKind === "campaign" && fact.predicate === MARK);
/** What everybody may read, and only a defeat may write. */
export const isDefeatNews = (fact: { subjectKind: string; predicate: string }) =>
  fact.subjectKind === "actor" && (fact.predicate === HELD || LOST_FACT.test(fact.predicate));

export interface TakenItem {
  packId: string;
  packVersion: string;
  definitionId: string;
  stackable: boolean;
  quantity: number;
}
/** A fact holds few words, so these carry identifiers and the rest is looked up. */
interface Captivity {
  captor: string;
  place: string;
  session: string;
  since: number;
  price: number;
}
/** One thing of a hero's that somebody else has, or keeps at a place. */
interface Kept {
  holder: string;
  place: string;
  session: string;
  /** The catalogue item; null for coins. */
  item: string | null;
  quantity: number;
}

/** The parts of a world command this module needs; its writers stay with the command. */
export interface DefeatScope {
  db: DatabaseDriver.Database;
  campaignId: string;
  sessionId: string;
  actorId: string | null;
  origin: string;
  write(
    kind: "actor" | "campaign",
    id: string,
    predicate: string,
    value: string,
    visibility: WorldVisibility,
    major: boolean,
  ): void;
  drop(kind: "actor" | "campaign", id: string, predicate: string): void;
  /** Applies an ordinary effect with the world's own authority, for this hero; null when it is refused. */
  perform(actorId: string, effect: WorldEffect): string | null;
  /** Puts an item back in the pack; false when it cannot go. */
  grant(actorId: string, item: TakenItem): boolean;
  /** Adds hit points. */
  heal(actorId: string, amount: number): void;
  reject(reason: string, playerNotice?: string): never;
}

interface Held<T> {
  actor: string;
  predicate: string;
  value: T;
}
const recordsOf = <T>(db: DatabaseDriver.Database, campaignId: string, pattern: string): Held<T>[] =>
  (
    db
      .prepare(
        `SELECT subject_id actor,predicate,value_text value FROM world_facts WHERE campaign_id=? AND subject_kind='actor'
        AND predicate LIKE ? AND visibility='gm' AND superseded_at IS NULL ORDER BY created_at,rowid`,
      )
      .all(campaignId, pattern) as { actor: string; predicate: string; value: string }[]
  ).map((row) => ({ ...row, value: JSON.parse(row.value) as T }));
const captivesOf = (db: DatabaseDriver.Database, campaignId: string, sessionId: string) =>
  recordsOf<Captivity>(db, campaignId, CAPTIVITY).filter(({ value }) => value.session === sessionId);
const keptOf = (db: DatabaseDriver.Database, campaignId: string, sessionId: string) =>
  recordsOf<Kept>(db, campaignId, "kept-%").filter(({ value }) => value.session === sessionId);

/** Whether a catch-up could have anything to do. */
export const defeatIsBusy = (db: DatabaseDriver.Database, campaignId: string): boolean =>
  isAutonomousCampaign(db, campaignId) &&
  recordsOf(db, campaignId, CAPTIVITY).length + recordsOf(db, campaignId, "kept-%").length > 0;

const whereIs = (db: DatabaseDriver.Database, campaignId: string, sessionId: string, npcId: string): string | null =>
  (
    db
      .prepare(
        `SELECT location_id id FROM campaign_npc_presence_v43 WHERE campaign_id=? AND session_id=? AND npc_id=?
        AND state='present'`,
      )
      .get(campaignId, sessionId, npcId) as { id: string | null } | undefined
  )?.id ?? null;

const short = (text: string) => sha(text).slice(0, 12);
const actorName = (db: DatabaseDriver.Database, campaignId: string, actorId: string) =>
  publicNameOf(db, campaignId, "actor", actorId)!.name;
const npcName = (db: DatabaseDriver.Database, campaignId: string, npcId: string) => {
  const npc = publicNameOf(db, campaignId, "npc", npcId);
  return npc && !npc.hidden ? npc.name : "somebody";
};
const placeName = (db: DatabaseDriver.Database, campaignId: string, placeId: string) => {
  const place = publicNameOf(db, campaignId, "location", placeId);
  return place && !place.hidden ? place.name : "where they fell";
};
const coinWords = (db: DatabaseDriver.Database, campaignId: string, actorId: string, amount: number) =>
  `${amount} ${actorPurse(db, campaignId, actorId)?.currency ?? "gold"}`;
/** The campaign's own version of a catalogue item. */
const catalogItem = (db: DatabaseDriver.Database, campaignId: string, definitionId: string) => {
  const row = db
    .prepare(
      `SELECT definition.pack_id packId,definition.pack_version packVersion,definition.definition_json json
      FROM campaign_catalog_current_pins pin JOIN rpg_catalog_definitions definition
        ON definition.pack_id=pin.pack_id AND definition.pack_version=pin.pack_version
      WHERE pin.campaign_id=? AND definition.kind='item' AND definition.definition_id=? ORDER BY pin.position LIMIT 1`,
    )
    .get(campaignId, definitionId) as { packId: string; packVersion: string; json: string } | undefined;
  if (!row) return null;
  const { name, mechanics } = itemCatalogDefinitionSchema.parse(JSON.parse(row.json));
  return {
    name,
    item: { packId: row.packId, packVersion: row.packVersion, definitionId, stackable: mechanics.stackable },
  };
};
const thingWords = (db: DatabaseDriver.Database, campaignId: string, actorId: string, kept: Kept): string =>
  kept.item === null
    ? coinWords(db, campaignId, actorId, kept.quantity)
    : keepsakeText(catalogItem(db, campaignId, kept.item)?.name ?? "something", kept.quantity);
const goodsWords = (db: DatabaseDriver.Database, campaignId: string, actorId: string, things: readonly Kept[]) =>
  listed(things.map((kept) => thingWords(db, campaignId, actorId, kept)));

/** Cheap, mundane things not in use: never a weapon, armour or what a spell needs. */
function spare(db: DatabaseDriver.Database, campaignId: string, actorId: string) {
  const rows = db
    .prepare(
      `SELECT entry.entry_id entryId,entry.quantity,entry.item_pack_id packId,entry.item_pack_version packVersion,
        entry.item_definition_id definitionId,definition.definition_json json FROM rpg_inventory_entries_v25 entry
      JOIN rpg_catalog_definitions definition ON definition.pack_id=entry.item_pack_id
        AND definition.pack_version=entry.item_pack_version AND definition.kind='item'
        AND definition.definition_id=entry.item_definition_id
      WHERE entry.campaign_id=? AND entry.actor_id=? AND entry.equipped=0 ORDER BY entry.rowid DESC`,
    )
    .all(campaignId, actorId) as (Omit<TakenItem, "stackable"> & { entryId: string; json: string })[];
  const gold = db.prepare(
    `SELECT json_extract(definition_json,'$.mechanics.minorPerMajor') minor FROM rpg_catalog_definitions
    WHERE pack_id=? AND pack_version=? AND kind='currency' AND definition_id=?`,
  );
  return rows.flatMap(({ json, entryId, ...row }) => {
    const parsed = itemCatalogDefinitionSchema.safeParse(JSON.parse(json));
    if (!parsed.success) return [];
    const { name, mechanics } = parsed.data;
    const { price, category, magic, stackable } = mechanics as typeof mechanics & {
      category?: string;
      magic?: unknown;
      price?: { amount: number; currency: { packId: string; packVersion: string; definitionId: string } };
    };
    // Bundles such as arrows are left alone: they are ammunition.
    if (magic || !price || !["gear", "tool"].includes(category ?? "") || FOCUS.test(name) || /\(\d/u.test(name))
      return [];
    const { currency } = price;
    const minor = gold.get(currency.packId, currency.packVersion, currency.definitionId) as
      { minor: number | null } | undefined;
    const worth = price.amount / (minor?.minor || 1);
    return worth > MOST_ITEM_GOLD ? [] : [{ entryId, worth, item: { ...row, name, stackable } }];
  });
}

/** Takes things out of a pack; returns what actually left it. */
const take = (scope: DefeatScope, actorId: string, found: ReturnType<typeof spare>, one: boolean) =>
  found.flatMap(({ entryId, item }) => {
    const quantity = one ? 1 : item.quantity;
    return scope.perform(actorId, { kind: "item.take", itemId: entryId, quantity }) === null
      ? []
      : [{ item: item.definitionId, quantity }];
  });

/** Writes down what somebody has of a hero's, adding to what they had already, and the line everybody can read. */
function keep(scope: DefeatScope, actorId: string, things: readonly Kept[]): void {
  const { db, campaignId, sessionId } = scope;
  for (const kept of things) {
    const predicate = `kept-${short(`${kept.holder}\0${kept.item}`)}`;
    const before = keptOf(db, campaignId, sessionId).find(
      (record) => record.actor === actorId && record.predicate === predicate,
    )?.value;
    const quantity = kept.quantity + (before?.quantity ?? 0);
    scope.write("actor", actorId, predicate, JSON.stringify({ ...kept, quantity }), "gm", false);
  }
  tellLost(scope, actorId, things[0]!.holder);
}
/** Says who has what of a hero's, or takes the line back once they have nothing. */
function tellLost(scope: DefeatScope, actorId: string, holder: string): void {
  const { db, campaignId, sessionId } = scope;
  const predicate = `lost-to-${short(holder)}`;
  const things = keptOf(db, campaignId, sessionId).flatMap(({ actor, value }) =>
    actor === actorId && value.holder === holder ? [value] : [],
  );
  if (!things.length) return scope.drop("actor", actorId, predicate);
  const who = npcName(db, campaignId, holder);
  const line = `${who} has ${goodsWords(db, campaignId, actorId, things)}`;
  scope.write("actor", actorId, predicate, line.slice(0, 300), "public", false);
}

/** Gives heroes their things again; whatever will not go back stays written down. */
function giveBack(scope: DefeatScope, records: readonly Held<Kept>[]): string[] {
  const { db, campaignId } = scope;
  const back = records.filter(({ actor, predicate, value }) => {
    const found = value.item === null ? null : catalogItem(db, campaignId, value.item);
    const returned =
      value.item === null
        ? scope.perform(actor, { kind: "money.gain", amount: value.quantity }) !== null
        : found !== null && scope.grant(actor, { ...found.item, quantity: value.quantity });
    if (returned) scope.drop("actor", actor, predicate);
    return returned;
  });
  for (const { actor, value } of back) tellLost(scope, actor, value.holder);
  return [...new Set(back.map(({ actor }) => actor))].map((actorId) => {
    const things = back.flatMap(({ actor, value }) => (actor === actorId ? [value] : []));
    return `${actorName(db, campaignId, actorId)} gets back ${goodsWords(db, campaignId, actorId, things)}`;
  });
}

const endCaptivity = (scope: DefeatScope, actorId: string): void => {
  scope.drop("actor", actorId, CAPTIVITY);
  scope.drop("actor", actorId, HELD);
};
/** Lets a captive go; their things come back unless they are leaving without them. */
function release(scope: DefeatScope, held: Held<Captivity>, withThings: boolean): string[] {
  endCaptivity(scope, held.actor);
  if (!withThings) return [];
  return giveBack(
    scope,
    keptOf(scope.db, scope.campaignId, scope.sessionId).filter(
      (record) => record.actor === held.actor && record.value.holder === held.value.captor,
    ),
  );
}

/** A captor who has had enough takes what was asked, as far as the purse goes, and sends the captive off. */
function letGoPoorer(scope: DefeatScope, held: Held<Captivity>): string[] {
  const { db, campaignId } = scope;
  const { actor, value } = held;
  const price = Math.min(value.price, actorPurse(db, campaignId, actor)?.balance ?? 0);
  const paid = price > 0 && scope.perform(actor, { kind: "money.pay", amount: price }) !== null;
  return [
    `${npcName(db, campaignId, value.captor)} tires of keeping ${actorName(db, campaignId, actor)} and lets them go${
      paid ? `, ${coinWords(db, campaignId, actor, price)} poorer` : ""
    }`,
    ...release(scope, held, true),
  ];
}

/** What has changed since anybody looked: captors beaten or gone, captives slipped away or held long enough. */
function catchUp(scope: DefeatScope): string[] {
  const { db, campaignId, sessionId } = scope;
  if (
    db
      .prepare("SELECT 1 FROM encounter WHERE campaign_id=? AND session_id=? AND status='active'")
      .get(campaignId, sessionId)
  )
    return [];
  const fates = fatesOf(db, campaignId);
  const beaten = (npcId: string) => !isNpcAlive(db, campaignId, npcId) || fates.has(npcId);
  const lines: string[] = [];
  for (const held of captivesOf(db, campaignId, sessionId)) {
    const { captor, place, since } = held.value;
    const hero = actorName(db, campaignId, held.actor);
    if (beaten(captor)) lines.push(`${hero} is free: ${npcName(db, campaignId, captor)} can hold nobody now`);
    else if (locationOfActor(db, campaignId, sessionId, held.actor) !== place)
      lines.push(`${hero} has slipped away from ${npcName(db, campaignId, captor)}`);
    else if (whereIs(db, campaignId, sessionId, captor) !== place) lines.push(`Nobody is guarding ${hero} any more`);
    else {
      if (elapsedMinutes(db, campaignId, sessionId) - since >= DAYS_HELD * DAY) lines.push(...letGoPoorer(scope, held));
      continue;
    }
    lines.push(...release(scope, held, beaten(captor)));
  }
  const found = keptOf(db, campaignId, sessionId).filter(({ actor, value }) => {
    const { holder, place } = value;
    if (!beaten(holder)) return false;
    const here = locationOfActor(db, campaignId, sessionId, actor);
    // The beaten can be searched where they lie; what a dead one had turns up with them.
    return !isNpcAlive(db, campaignId, holder) || here === place || here === whereIs(db, campaignId, sessionId, holder);
  });
  return [...lines, ...giveBack(scope, found)];
}

interface Victor {
  name: string;
  npcId: string | null;
  humanoid: boolean;
}
const victorsOf = (
  db: DatabaseDriver.Database,
  campaignId: string,
  combatants: readonly AutopilotCombatant[],
): Victor[] =>
  combatants
    .filter((value) => value.team === "enemies" && value.status === "active")
    .map(({ combatantId, name }) => {
      const body = db
        .prepare("SELECT definition_id id FROM encounter_enemy_provenance_v31 WHERE combatant_id=?")
        .get(combatantId) as { id: string } | undefined;
      return {
        name,
        npcId: npcBehindCombatant(db, campaignId, combatantId),
        humanoid: !body || isHumanoid(body.id),
      };
    });

/** Whether a hero ever thwarted a plan of this person's. */
const hindered = (db: DatabaseDriver.Database, campaignId: string, npcId: string): boolean =>
  Boolean(
    db
      .prepare(
        `SELECT 1 FROM world_effect_commands made,json_each(made.request_json,'$.effects') plan,
          world_effect_commands meddled,json_each(meddled.result_json,'$.applied') applied,world_facts progress
        WHERE made.campaign_id=@campaign AND meddled.campaign_id=@campaign AND progress.campaign_id=@campaign
          AND json_extract(plan.value,'$.kind')='plan.create' AND json_extract(plan.value,'$.npcId')=@npc
          AND progress.predicate=json_extract(applied.value,'$.effect.planId')
          AND CASE WHEN json_valid(progress.value_text) THEN json_extract(progress.value_text,'$.commandId') END=made.command_id
          AND meddled.origin='player-attempt' AND json_extract(applied.value,'$.effect.change') IN ('setback','stop')
          AND meddled.timeline_id=(SELECT active_timeline_id FROM campaigns WHERE id=@campaign) LIMIT 1`,
      )
      .get({ campaign: campaignId, npc: npcId }),
  );
/** Whether one of these heroes went for them first. */
const attacked = (db: DatabaseDriver.Database, campaignId: string, npcId: string, heroes: string[]): boolean =>
  Boolean(
    db
      .prepare(
        `SELECT 1 FROM world_effect_commands WHERE campaign_id=? AND json_extract(request_json,'$.deed.kind')='violence'
          AND json_extract(request_json,'$.deed.npcId')=?
          AND json_extract(request_json,'$.deed.actorId') IN (${heroes.map(() => "?").join(",")})
          AND timeline_id=(SELECT active_timeline_id FROM campaigns WHERE id=?) LIMIT 1`,
      )
      .get(campaignId, npcId, ...heroes, campaignId),
  );
const bearsGrudge = (db: DatabaseDriver.Database, campaignId: string, npcId: string, heroes: string[]): boolean =>
  heroes.some((hero) => regardFor(db, campaignId, npcId, hero) <= REFUSES_DEALINGS) ||
  hindered(db, campaignId, npcId) ||
  attacked(db, campaignId, npcId, heroes);

/** What the captor is after. A plan is only named once something of it has been seen. */
function wantsOf(db: DatabaseDriver.Database, campaignId: string, npcId: string, price: string): string {
  const seen = db
    .prepare(
      `SELECT json_extract(plan.value,'$.aim') aim FROM world_facts progress
      JOIN world_effect_commands made ON made.campaign_id=progress.campaign_id
        AND made.command_id=CASE WHEN json_valid(progress.value_text) THEN json_extract(progress.value_text,'$.commandId') END,
        json_each(made.request_json,'$.effects') plan
      WHERE progress.campaign_id=? AND progress.predicate LIKE 'plan-%' AND progress.superseded_at IS NULL
        AND CASE WHEN json_valid(progress.value_text) THEN json_extract(progress.value_text,'$.done') END>0 AND json_extract(plan.value,'$.npcId')=?`,
    )
    .get(campaignId, npcId) as { aim: string } | undefined;
  return seen ? `your word to stay out of their business (${seen.aim}), or ${price}` : `an apology, or ${price}`;
}

/** Somebody at this place who would help, the one who likes the fallen best first. */
function finderAt(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  place: string,
  fought: ReadonlySet<string>,
  heroes: string[],
): { id: string; name: string } | null {
  const fates = fatesOf(db, campaignId);
  const followers = new Set(followersOf(db, campaignId).map((npc) => npc.id));
  const present = db
    .prepare(
      `SELECT npc_id id FROM campaign_npc_presence_v43 WHERE campaign_id=? AND session_id=? AND state='present'
      AND location_id=? ORDER BY npc_id`,
    )
    .all(campaignId, sessionId, place) as { id: string }[];
  return (
    present
      .flatMap(({ id }) => {
        const npc = publicNameOf(db, campaignId, "npc", id);
        const regard = Math.min(...heroes.map((hero) => regardFor(db, campaignId, id, hero)));
        const able = isNpcAlive(db, campaignId, id) && !fought.has(id) && !followers.has(id) && !fates.has(id);
        return npc && !npc.hidden && able && regard >= 0 ? [{ id, name: npc.name, regard }] : [];
      })
      .sort((a, b) => b.regard - a.regard)[0] ?? null
  );
}

const roadFrom = (db: DatabaseDriver.Database, campaignId: string, place: string): string | null =>
  (
    db
      .prepare(
        `SELECT road.to_location_id id FROM campaign_location_connections_v28 road
        JOIN campaign_locations_v28 target ON target.campaign_id=road.campaign_id AND target.location_id=road.to_location_id
        WHERE road.campaign_id=? AND road.from_location_id=? AND road.route_state='open' AND road.visibility='public'
          AND target.visibility<>'gm' ORDER BY road.connection_id LIMIT 1`,
      )
      .get(campaignId, place) as { id: string } | undefined
  )?.id ?? null;

interface Outcome {
  /** One sentence, for the record. */
  story: string;
  /** What the players can do about it now. */
  next: string;
  /** How it may come back later, said to the player. */
  mark: string;
  /** Somebody saw to them, so they are on their feet with more than a breath left. */
  rescued?: boolean;
  /** The time it took has passed already. */
  served?: boolean;
  lines?: string[];
}

/** Robs each fallen hero and says what went; empty when there was nothing worth taking. */
function rob(scope: DefeatScope, foe: Victor, fallen: string[], place: string): string[] {
  const { db, campaignId, sessionId } = scope;
  return fallen.flatMap((actorId) => {
    const balance = actorPurse(db, campaignId, actorId)?.balance ?? 0;
    const share = Math.max(0, Math.min(Math.floor(balance / 3), MOST_ROBBED, balance - LEFT_IN_PURSE));
    const coins = share && scope.perform(actorId, { kind: "money.pay", amount: share }) !== null ? share : 0;
    // Only somebody the campaign knows can be found again, so a nameless robber takes nothing but coin.
    const items = foe.npcId ? take(scope, actorId, spare(db, campaignId, actorId).slice(0, 1), true) : [];
    const things = [...(coins ? [{ item: null, quantity: coins }] : []), ...items].map((thing): Kept => ({
      ...thing,
      holder: foe.npcId ?? "",
      place,
      session: sessionId,
    }));
    if (!things.length) return [];
    if (foe.npcId) keep(scope, actorId, things);
    return [`${actorName(db, campaignId, actorId)}'s ${goodsWords(db, campaignId, actorId, things)}`];
  });
}

/** Keeps each fallen hero, and their spare things, where they are. */
function seize(scope: DefeatScope, captor: Victor & { npcId: string }, fallen: string[], place: string): Outcome {
  const { db, campaignId, sessionId } = scope;
  const prices = fallen.map((actorId) => {
    const balance = actorPurse(db, campaignId, actorId)?.balance ?? 0;
    return Math.max(LEFT_IN_PURSE, Math.min(MOST_ROBBED, Math.floor(balance / 3)));
  });
  const where = placeName(db, campaignId, place);
  const lines = fallen.flatMap((actorId, index) => {
    const price = prices[index]!;
    const wants = wantsOf(db, campaignId, captor.npcId, coinWords(db, campaignId, actorId, price));
    const captivity: Captivity = {
      captor: captor.npcId,
      place,
      session: sessionId,
      since: elapsedMinutes(db, campaignId, sessionId),
      price,
    };
    scope.write("actor", actorId, CAPTIVITY, JSON.stringify(captivity), "gm", false);
    scope.write(
      "actor",
      actorId,
      HELD,
      `by ${captor.name} at ${where}, who wants ${wants}`.slice(0, 300),
      "public",
      true,
    );
    const things = take(scope, actorId, spare(db, campaignId, actorId), false).map((thing): Kept => ({
      ...thing,
      holder: captor.npcId,
      place,
      session: sessionId,
    }));
    if (!things.length) return [];
    keep(scope, actorId, things);
    const whose = actorName(db, campaignId, actorId);
    return [`${captor.name} keeps ${whose}'s ${goodsWords(db, campaignId, actorId, things)} at ${where}`];
  });
  const price = coinWords(db, campaignId, fallen[0]!, Math.max(...prices));
  return {
    story: `The party was defeated by ${captor.name} and comes round at ${where} as their captive; ${captor.name} wants an apology or ${price}`,
    next: "You can try to get away, talk them round, pay, or hold on for help.",
    mark: `${captor.name} once had you at their mercy and held you captive.`,
    lines,
  };
}

/** Decides once for the whole party what follows, and does it. */
function outcomeOf(
  scope: DefeatScope,
  combatants: readonly AutopilotCombatant[],
  fallen: string[],
  place: string,
): Outcome {
  const { db, campaignId, sessionId } = scope;
  const victors = victorsOf(db, campaignId, combatants);
  const foe = victors[0]!;
  const jailed = victors
    .flatMap(({ npcId }) => (npcId && resistedOfficer(db, campaignId, npcId)) || [])
    .find((actorId) => fallen.includes(actorId));
  if (jailed)
    return {
      story: `The party was defeated by ${foe.name} and taken in`,
      next: "",
      mark: `You fought the law and lost to ${foe.name}.`,
      served: true,
      lines: [scope.perform(jailed, { kind: "law.change", does: "come-quietly", actorId: jailed }) ?? ""],
    };
  const fought = new Set(
    combatants.flatMap(({ combatantId }) => npcBehindCombatant(db, campaignId, combatantId) ?? []),
  );
  const heroes = combatants.flatMap((value) => value.actorId ?? []);
  const fates = fatesOf(db, campaignId);
  // Somebody who held back or got clear still stands; somebody who fell, or turned on the party, is no help.
  const spent = new Set(
    combatants
      .filter(
        (value) => value.team === "enemies" || ["unconscious", "stable", "dead", "defeated"].includes(value.status),
      )
      .flatMap(({ combatantId }) => npcBehindCombatant(db, campaignId, combatantId) ?? []),
  );
  const rescuer = followersAt(db, campaignId, sessionId, place, heroes).find(
    ({ id }) => !spent.has(id) && !fates.has(id),
  );
  if (rescuer) {
    const road = roadFrom(db, campaignId, place);
    for (const actorId of fallen)
      if (road && locationOfActor(db, campaignId, sessionId, actorId) === place)
        scope.perform(actorId, { kind: "party.travel", destination: road });
    const away = locationOfActor(db, campaignId, sessionId, fallen[0]!)!;
    return {
      story: `The party was defeated by ${foe.name}, but ${rescuer.name} ${
        away === place
          ? "kept them alive until they came round"
          : `carried them off to ${placeName(db, campaignId, away)}`
      }`,
      next: `${rescuer.name} is with you, waiting to hear what you do now.`,
      mark: `${rescuer.name} got you away from ${foe.name} when you were down.`,
      rescued: true,
    };
  }
  const captor = victors.find(
    (victor): victor is Victor & { npcId: string } =>
      victor.humanoid && victor.npcId !== null && bearsGrudge(db, campaignId, victor.npcId, fallen),
  );
  if (captor) return seize(scope, captor, fallen, place);
  const robber = victors.find((victor) => victor.humanoid);
  if (robber) {
    const taken = rob(scope, robber, fallen, place);
    if (taken.length)
      return {
        story: `The party was defeated by ${robber.name} and robbed of ${listed(taken)}`,
        next: robber.npcId
          ? `You wake where you fell; ${robber.name} has it, and can be found, beaten or talked into giving it back.`
          : "You wake where you fell, lighter than before.",
        mark: `${robber.name} beat you and robbed you.`,
      };
  }
  const finder = robber ? null : finderAt(db, campaignId, sessionId, place, fought, fallen);
  if (finder)
    return {
      story: `The party was defeated by ${foe.name} and left for dead, until ${finder.name} found them; they owe ${finder.name} a favour`,
      next: `${finder.name} is beside you as you wake.`,
      mark: `${finder.name} found you half dead and saw to you, and is owed a favour.`,
      rescued: true,
    };
  return {
    story: `The party was defeated by ${foe.name} and left for dead`,
    next: "You wake where you fell.",
    mark: `${foe.name} beat you and left you for dead.`,
  };
}

/** Settles a lost fight for everybody who fell in it. */
function lose(scope: DefeatScope, encounterId: string): string | null {
  const { db, campaignId, sessionId } = scope;
  const combatants = combatantsOf(db, encounterId);
  const fallen = combatants.flatMap((value) =>
    value.team === "allies" && value.actorId && ["unconscious", "stable"].includes(value.status) ? [value.actorId] : [],
  );
  if (!fallen.length) return null;
  const wake = (share: (max: number) => number) => {
    for (const actorId of fallen) {
      const health = actorHealth(db, campaignId, actorId);
      const target = health ? share(health.max) : 0;
      if (health && health.current < target) scope.heal(actorId, target - health.current);
    }
  };
  // Alive first: whatever happens next happens to somebody who came through.
  wake(() => 1);
  const place = locationOfActor(db, campaignId, sessionId, fallen[0]!);
  const foe = victorsOf(db, campaignId, combatants)[0];
  if (!foe) return null;
  const outcome: Outcome = place
    ? outcomeOf(scope, combatants, fallen, place)
    : {
        story: `The party was defeated by ${foe.name} and left for dead`,
        next: "You wake where you fell.",
        mark: `${foe.name} beat you and left you for dead.`,
      };
  if (outcome.rescued) wake((max) => Math.ceil(max / 4));
  // The law keeps its own time.
  if (!outcome.served) scope.perform(fallen[0]!, { kind: "time.advance", minutes: RECOVERY_MINUTES });
  const story = outcome.story.slice(0, 300);
  scope.write("campaign", campaignId, "party-defeated", story, "public", true);
  const { turnId } = (db
    .prepare(
      "SELECT id turnId FROM adventure_turns WHERE campaign_id=? AND session_id=? AND mode='original' ORDER BY rowid DESC LIMIT 1",
    )
    .get(campaignId, sessionId) ?? { turnId: null }) as { turnId: string | null };
  if (turnId)
    scope.write(
      "campaign",
      campaignId,
      MARK,
      JSON.stringify({ turnId, text: outcome.mark.slice(0, 180) }),
      "gm",
      false,
    );
  return [`${story}.`, ...(outcome.lines ?? []).filter(Boolean).map((line) => `${line}.`), outcome.next]
    .filter(Boolean)
    .join(" ");
}

/** The defeats that came back to be answered, by the turn they happened in. */
export const defeatMarks = (db: DatabaseDriver.Database, campaignId: string): Map<string, string> =>
  new Map(
    (
      db
        .prepare(
          `SELECT value_text value FROM world_facts WHERE campaign_id=? AND subject_kind='campaign' AND predicate=?
          ORDER BY rowid`,
        )
        .all(campaignId, MARK) as { value: string }[]
    ).map((row) => {
      const { turnId, text } = JSON.parse(row.value) as { turnId: string; text: string };
      return [turnId, text];
    }),
  );

/** What a hero can do something about here: their own captivity or a companion's, and things somebody has. */
export interface CaptorScene {
  held: { actorId: string; name: string; by: string; wants: string; price: number }[];
  things: string[];
  /** Whoever has them can no longer object. */
  helpless: boolean;
}
function within(db: DatabaseDriver.Database, campaignId: string, sessionId: string, actorId: string) {
  const here = locationOfActor(db, campaignId, sessionId, actorId);
  const captives = captivesOf(db, campaignId, sessionId).filter(({ value }) => value.place === here);
  const theirs = new Set([actorId, ...captives.map((held) => held.actor)]);
  // Things are at hand where they are kept, or wherever whoever has them is.
  const things = keptOf(db, campaignId, sessionId).filter(
    ({ actor, value }) =>
      theirs.has(actor) && (value.place === here || whereIs(db, campaignId, sessionId, value.holder) === here),
  );
  return { captives, things };
}
export function captorScene(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  actorId: string,
): CaptorScene | null {
  if (!isAutonomousCampaign(db, campaignId)) return null;
  const { captives, things } = within(db, campaignId, sessionId, actorId);
  if (!captives.length && !things.length) return null;
  const fates = fatesOf(db, campaignId);
  return {
    held: captives.map(({ actor, value }) => ({
      actorId: actor,
      name: actorName(db, campaignId, actor),
      by: npcName(db, campaignId, value.captor),
      wants: wantsOf(db, campaignId, value.captor, coinWords(db, campaignId, actor, value.price)),
      price: value.price,
    })),
    things: [...new Set(things.map(({ actor, value }) => `${actor} ${value.holder}`))].map((pair) => {
      const [whose, holder] = pair.split(" ") as [string, string];
      const theirs = things.flatMap(({ actor, value }) => (actor === whose && value.holder === holder ? [value] : []));
      return `${npcName(db, campaignId, holder)} has ${actorName(db, campaignId, whose)}'s ${goodsWords(db, campaignId, whose, theirs)}`;
    }),
    helpless: captives.length === 0 && things.every(({ value }) => fates.has(value.holder)),
  };
}

type Change = Extract<WorldEffect, { kind: "defeat.change" }>;
/** Applies one turn of what a defeat leads to and returns its player-safe summary. */
export function applyDefeat(scope: DefeatScope, effect: Change): string | null {
  const { db, campaignId, sessionId } = scope;
  if (scope.origin === "director" || scope.origin === "reconcile") scope.reject("defeat is not decided this way");
  if (!isAutonomousCampaign(db, campaignId)) scope.reject("the game master decides what defeat leads to here");
  if (effect.does === "report") return catchUp(scope).join(". ") || null;
  if (effect.does === "lost") return lose(scope, effect.encounterId ?? scope.reject("this effect needs a fight"));
  const actorId = scope.actorId ?? scope.reject("this effect needs an acting character");
  const { captives, things } = within(db, campaignId, sessionId, actorId);
  if (!captives.length && !things.length) scope.reject("nothing of the sort is going on here");
  const names = listed(captives.map((held) => actorName(db, campaignId, held.actor)));
  const lines: string[] = [];
  switch (effect.does) {
    case "escape":
      if (!captives.length) return null;
      for (const held of captives) release(scope, held, false);
      return `${names} ${captives.length > 1 ? "are" : "is"} free`;
    case "reclaim":
      return giveBack(scope, things).join(". ") || null;
    case "bargain":
      for (const held of captives) lines.push(`${actorName(db, campaignId, held.actor)} is let go`);
      for (const held of captives) endCaptivity(scope, held.actor);
      lines.push(...giveBack(scope, things));
      return lines.join(". ") || null;
    case "pay": {
      if (!captives.length) return scope.reject("nobody here is asking a price");
      const price = captives.reduce((sum, held) => sum + held.value.price, 0);
      if (scope.perform(actorId, { kind: "money.pay", amount: price }) === null)
        return scope.reject("the price was not paid", `The price is ${coinWords(db, campaignId, actorId, price)}`);
      lines.push(`${coinWords(db, campaignId, actorId, price)} is paid and ${names} goes free`);
      for (const held of captives) lines.push(...release(scope, held, true));
      return lines.join(". ");
    }
    case "failed": {
      if (!captives.length) return null;
      // A botched attempt costs the rest of the day, and a captor's patience only lasts so long.
      scope.perform(actorId, { kind: "time.advance", minutes: DAY });
      lines.push(`${names} ${captives.length > 1 ? "are" : "is"} still held, and a day is lost`);
      for (const held of captivesOf(db, campaignId, sessionId))
        if (elapsedMinutes(db, campaignId, sessionId) - held.value.since >= DAYS_HELD * DAY)
          lines.push(...letGoPoorer(scope, held));
      return lines.join(". ");
    }
  }
}
