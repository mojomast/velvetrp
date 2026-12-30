/**
 * What the law makes of a hero's crimes. Only what somebody saw counts, and it takes them a while to tell. Then the
 * hero is wanted around the place where it happened, somebody of the law comes by now and then, and the hero can pay,
 * serve it, argue, resist or walk off. Everything is kept as facts, so a rewind takes it back.
 */
import type DatabaseDriver from "better-sqlite3";
import type { WorldEffect, WorldVisibility } from "@velvet/contracts";
import { timelineLineage, visibleTurnSql } from "../campaign/timelineLineage.js";
import { isAutonomousCampaign } from "../encounter/enemyTactics.js";
import { actorPurse } from "./actorPurse.js";
import { listed, regardFor, type Deed, type DeedInput } from "./deeds.js";
import { fatesOf, isHelpless } from "./fates.js";
import { followersOf } from "./partyFollowers.js";
import { locationOfActor, wayTo } from "./partyTravel.js";
import { elapsedMinutes, isNpcAlive, sha } from "./worldEffects.js";
import { publicNameOf } from "./worldStateNames.js";

type Crime = Extract<Deed, "theft" | "destruction" | "violence" | "killing">;
const FINES: Record<Crime, number> = { theft: 10, destruction: 20, violence: 25, killing: 100 };
const CALLED: Record<Crime, string> = {
  theft: "theft",
  destruction: "destruction",
  violence: "violence",
  killing: "a killing",
};
const isCrime = (kind: Deed | null): kind is Crime => kind !== null && kind in FINES;

/** What witnesses need to reach the law, whichever comes first. */
const TURNS_TO_TELL = 2;
const MINUTES_TO_TELL = 30;
/** From this fear on nobody dares to tell, and from this regard on nobody wants to. */
const TOO_AFRAID = 40;
const TOO_FOND = 20;
/** Known roads away from the crime that its news reaches. */
const REACH = 2;
const TURNS_BETWEEN_VISITS = 6;
/** The visit that is no longer content with being sent away. */
const LAST_VISIT = 3;
const DAY = 1440;
const NIGHT = 480;
const FINE_PER_DAY = 50;
const MOST_DAYS = 3;
/** Nobody owes more than the longest stay in a cell makes up for. */
const HIGHEST_FINE = FINE_PER_DAY * MOST_DAYS;
const WAIVED = 25;
const FORGOTTEN_BELOW = 5;

type Fact = { id: string; predicate: string; value: string };
interface CrimeRecord {
  kind: Crime;
  place: string;
  /** The world command that holds who saw it and what was taken. */
  command: string;
  /** Tells apart whom it was done to, without room for a whole identifier. */
  victim: string | null;
  minute: number;
  /** The row of the latest turn then. */
  turn: number;
}
interface Bounty {
  place: string;
  session: string;
  fine: number;
  crimes: Crime[];
  /** The world minute since which it has been shrinking. */
  since: number;
  /** The row of the turn it became known. */
  turn: number;
  /** The row of the turn the law last set out over it. */
  called: number | null;
  visits: number;
  /** They have heard the hero out once this visit. */
  talked: boolean;
}
/** On somebody of the law while they are after a hero in person. */
interface Visit {
  actor: string;
  bounty: string;
  /** Where they were before; null for nowhere in particular. */
  from: string | null;
  fought: boolean;
}

const VISIT = "law-visit";
const WANTED = "wanted";
const LAW_FACT = /^(?:(?:crime|bounty|stolen|quiet)-[0-9a-f]{12}|law-visit)$/;
const WANTED_FACT = /^wanted-[0-9a-f]{12}$/;
const about = (fact: { subjectKind: string }) => fact.subjectKind === "actor" || fact.subjectKind === "npc";
/** The server's own bookkeeping, which nobody is shown. */
export const isLawFact = (fact: { subjectKind: string; predicate: string }) =>
  about(fact) && LAW_FACT.test(fact.predicate);
/** What everybody may read: that a hero is wanted, where and for what. */
export const isWantedFact = (fact: { subjectKind: string; predicate: string }) =>
  fact.subjectKind === "actor" && WANTED_FACT.test(fact.predicate);

/** The parts of a world command this module needs; its writers stay with the command. */
export interface LawScope {
  db: DatabaseDriver.Database;
  campaignId: string;
  sessionId: string;
  actorId: string | null;
  origin: string;
  commandId: string;
  write(
    kind: "actor" | "npc",
    id: string,
    predicate: string,
    value: string,
    visibility: WorldVisibility,
    major: boolean,
  ): void;
  drop(kind: "actor" | "npc", id: string, predicate: string): void;
  /** Applies an ordinary effect with the world's own authority, for this hero. */
  perform(actorId: string, effect: WorldEffect): string | null;
  /** Brings in somebody new beside the hero; null when the scene has no room. */
  summon(actorId: string, name: string, about: string): string | null;
  /** Takes back what is still carried of something; null when nothing is. */
  takeBack(actorId: string, label: string, quantity: number): string | null;
  /** Dresses every wound; false when there was none. */
  tend(actorId: string): boolean;
  /** Hands a captive over for good. */
  surrender(npcId: string): string | null;
  reject(reason: string, playerNotice?: string): never;
}

const short = (text: string) => sha(text).slice(0, 12);
const factsLike = (
  db: DatabaseDriver.Database,
  campaignId: string,
  kind: "actor" | "npc",
  pattern: string,
  id: string | null = null,
): Fact[] =>
  db
    .prepare(
      `SELECT subject_id id,predicate,value_text value FROM world_facts WHERE campaign_id=? AND subject_kind=?
      AND predicate LIKE ? AND visibility='gm' AND superseded_at IS NULL AND (? IS NULL OR subject_id=?)
      ORDER BY created_at,rowid`,
    )
    .all(campaignId, kind, pattern, id, id) as Fact[];

interface Held<T> {
  /** The hero, or for a visit the officer. */
  id: string;
  key: string;
  value: T;
}
const read = <T>(rows: Fact[]): Held<T>[] =>
  rows.map((row) => ({ id: row.id, key: row.predicate.split("-").at(-1)!, value: JSON.parse(row.value) as T }));
const crimesOf = (db: DatabaseDriver.Database, campaignId: string, actorId: string | null = null) =>
  read<CrimeRecord>(factsLike(db, campaignId, "actor", "crime-%", actorId));
const bountiesOf = (db: DatabaseDriver.Database, campaignId: string, sessionId: string, actorId: string | null) =>
  read<Bounty>(factsLike(db, campaignId, "actor", "bounty-%", actorId)).filter(
    ({ value }) => value.session === sessionId,
  );
const visitsOf = (db: DatabaseDriver.Database, campaignId: string) =>
  read<Visit>(factsLike(db, campaignId, "npc", VISIT));

const latestTurn = (db: DatabaseDriver.Database, campaignId: string, sessionId: string): number =>
  (
    db
      .prepare("SELECT max(rowid) turn FROM adventure_turns WHERE campaign_id=? AND session_id=? AND mode='original'")
      .get(campaignId, sessionId) as { turn: number | null }
  ).turn ?? 0;
/** Turns completed after a given one. `calm` leaves out those spent fighting: a brawl gives nobody time for errands. */
const turnsSince = (
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  turn: number,
  calm = false,
): number =>
  (
    db
      .prepare(
        `SELECT count(*) n FROM adventure_turns turn WHERE turn.campaign_id=? AND turn.session_id=?
        AND turn.mode='original' AND turn.state='completed' AND turn.rowid>? AND ${visibleTurnSql("turn", "?")}
        ${
          calm
            ? `AND turn.created_at>=COALESCE((SELECT max(updated_at) FROM encounter WHERE campaign_id=turn.campaign_id
              AND session_id=turn.session_id AND status IN ('completed','escaped')),'')`
            : ""
        }`,
      )
      .get(campaignId, sessionId, turn, timelineLineage(db, campaignId)) as { n: number }
  ).n;
const fightingIn = (db: DatabaseDriver.Database, campaignId: string, sessionId: string): boolean =>
  Boolean(
    db
      .prepare("SELECT 1 FROM encounter WHERE campaign_id=? AND session_id=? AND status='active'")
      .get(campaignId, sessionId),
  );

const inReach = (db: DatabaseDriver.Database, campaignId: string, from: string, to: string): boolean =>
  from === to || (wayTo(db, campaignId, from, to)?.length ?? Infinity) <= REACH;
const whereIs = (db: DatabaseDriver.Database, campaignId: string, sessionId: string, npcId: string): string | null =>
  (
    db
      .prepare(
        `SELECT location_id id FROM campaign_npc_presence_v43 WHERE campaign_id=? AND session_id=? AND npc_id=?
        AND state='present'`,
      )
      .get(campaignId, sessionId, npcId) as { id: string | null } | undefined
  )?.id ?? null;

const heroName = (db: DatabaseDriver.Database, campaignId: string, actorId: string) =>
  publicNameOf(db, campaignId, "actor", actorId)?.name ?? "the hero";
const placeName = (db: DatabaseDriver.Database, campaignId: string, locationId: string) => {
  const place = publicNameOf(db, campaignId, "location", locationId);
  return place && !place.hidden ? place.name : "these parts";
};
const seenNames = (db: DatabaseDriver.Database, campaignId: string, npcIds: readonly string[]): string[] =>
  npcIds.flatMap((id) => {
    const npc = publicNameOf(db, campaignId, "npc", id);
    return npc && !npc.hidden ? [npc.name] : [];
  });
const crimeWords = (crimes: readonly Crime[]) => listed([...new Set(crimes)].map((crime) => CALLED[crime]));
const moneyWords = (db: DatabaseDriver.Database, campaignId: string, actorId: string, amount: number) =>
  `${amount} ${actorPurse(db, campaignId, actorId)?.currency ?? "gold"}`;
const cellDays = (fine: number) => Math.min(MOST_DAYS, Math.floor(fine / FINE_PER_DAY));
const cellWords = (fine: number) =>
  ["a night in a cell", "a day in a cell", "two days in a cell", "three days in a cell"][cellDays(fine)]!;

const OFFICIAL =
  /\b(?:guard(?:s?man|s?woman|house|captain)?|watch(?:man|woman)?|sentry|gatekeeper|constable|sheriff|bailiff|marshal|reeve|warden|militia(?:man|woman)?|jailer|gaoler|magistrate|(?:police|peace|law) officer)\b/iu;
/** Whether somebody keeps the law for a living, told by their name, their role or the faction they belong to. */
export function keepsLaw(db: DatabaseDriver.Database, campaignId: string, npcId: string): boolean {
  const words = db
    .prepare(
      `SELECT npc.public_name word FROM campaign_npcs_v28 npc WHERE npc.campaign_id=@campaign AND npc.npc_id=@npc
      UNION ALL SELECT persona.archetype FROM campaign_npcs_v28 npc JOIN characters persona ON persona.id=npc.persona_id
        WHERE npc.campaign_id=@campaign AND npc.npc_id=@npc
      UNION ALL SELECT faction.public_name FROM campaign_npc_faction_memberships_v28 membership
        JOIN campaign_factions_v28 faction ON faction.campaign_id=membership.campaign_id
          AND faction.faction_id=membership.faction_id
        WHERE membership.campaign_id=@campaign AND membership.npc_id=@npc
          AND membership.membership_role IN ('member','leader')`,
    )
    .all({ campaign: campaignId, npc: npcId }) as { word: string | null }[];
  return words.some(({ word }) => OFFICIAL.test(word ?? ""));
}
const ableOfficer = (db: DatabaseDriver.Database, campaignId: string, npcId: string): boolean =>
  isNpcAlive(db, campaignId, npcId) && !fatesOf(db, campaignId).has(npcId);

/** Whether this person started a fight with the heroes, rather than the other way round. */
export function attackedFirst(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  npcId: string,
): boolean {
  // Whoever came in the name of the law was doing their duty.
  if (
    db
      .prepare("SELECT 1 FROM world_facts WHERE campaign_id=? AND subject_kind='npc' AND subject_id=? AND predicate=?")
      .get(campaignId, npcId, VISIT)
  )
    return false;
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM world_effect_commands link JOIN combatant fighter
          ON link.idempotency_key='npc-combatant:'||fighter.combatant_id AND fighter.team='enemies'
        JOIN encounter fight ON fight.encounter_id=fighter.encounter_id AND fight.status IN ('completed','escaped')
        WHERE link.campaign_id=@campaign AND link.session_id=@session
          AND link.timeline_id=(SELECT active_timeline_id FROM campaigns WHERE id=@campaign)
          AND json_extract(link.request_json,'$.npcId')=@npc AND NOT EXISTS(SELECT 1 FROM world_effect_commands blow
            WHERE blow.campaign_id=link.campaign_id AND blow.session_id=link.session_id AND blow.rowid>link.rowid
              AND blow.occurred_at<=fight.updated_at AND json_extract(blow.request_json,'$.deed.kind')='violence'
              AND json_extract(blow.request_json,'$.deed.npcId')=@npc) LIMIT 1`,
      )
      .get({ campaign: campaignId, session: sessionId, npc: npcId }),
  );
}

/** Who saw a crime and is not of the heroes' own company. */
function onlookers(db: DatabaseDriver.Database, campaignId: string, command: string): string[] {
  const own = new Set(followersOf(db, campaignId).map((npc) => npc.id));
  return (
    db
      .prepare(
        `SELECT DISTINCT agent_id id FROM agent_observations WHERE campaign_id=? AND source_command_id=?
        AND agent_kind='npc' AND hop_count=0 ORDER BY agent_id`,
      )
      .all(campaignId, command) as { id: string }[]
  ).flatMap(({ id }) => (own.has(id) ? [] : [id]));
}

/** Who could still tell of a crime: free to go now, or only once they are on their feet again. */
function tellers(db: DatabaseDriver.Database, campaignId: string, crime: Held<CrimeRecord>) {
  const fates = fatesOf(db, campaignId);
  const fear = db.prepare(
    "SELECT fear FROM campaign_npc_relationships_v32 WHERE campaign_id=? AND npc_id=? AND actor_id=?",
  );
  const willing = onlookers(db, campaignId, crime.value.command).filter(
    (id) =>
      isNpcAlive(db, campaignId, id) &&
      !fates.get(id)?.bound &&
      !factsLike(db, campaignId, "npc", `quiet-${crime.key}`, id).length &&
      regardFor(db, campaignId, id, crime.id) < TOO_FOND &&
      ((fear.get(campaignId, id, crime.id) as { fear: number } | undefined)?.fear ?? 0) < TOO_AFRAID,
  );
  return { free: willing.filter((id) => !fates.has(id)), later: willing.filter((id) => fates.has(id)) };
}

/** Remembers a judged deed as a crime when somebody who may tell of it saw it. Returns what the player learns. */
export function recordCrime(
  scope: LawScope,
  deed: DeedInput,
  place: string | null,
  applied: readonly { effect: WorldEffect }[],
): string | null {
  const { db, campaignId, sessionId, commandId } = scope;
  const { actorId, kind } = deed;
  if (!isCrime(kind) || !place || !isAutonomousCampaign(db, campaignId)) return null;
  // Somebody met in the very act is known by the fight that began with them.
  const struck = applied.flatMap(({ effect }) =>
    effect.kind === "encounter.start" && effect.struckFirst && publicNameOf(db, campaignId, "npc", effect.npcId)
      ? [effect.npcId]
      : [],
  )[0];
  const victim = deed.npcId ?? struck ?? null;
  // Heroes who come to blows settle it among themselves.
  if (kind === "violence" && !victim) return null;
  const finishedOff = kind === "killing" && scope.origin === "player-attempt";
  if ((kind === "violence" || kind === "killing") && victim && !finishedOff)
    if (attackedFirst(db, campaignId, sessionId, victim)) return null;
  const record: CrimeRecord = {
    kind,
    place,
    command: commandId,
    victim: victim && short(victim),
    minute: elapsedMinutes(db, campaignId, sessionId),
    turn: latestTurn(db, campaignId, sessionId),
  };
  // Once somebody is dead, nobody counts the blows.
  if (kind === "killing" && record.victim)
    for (const { key, value } of crimesOf(db, campaignId, actorId))
      if (value.kind === "violence" && value.victim === record.victim) scope.drop("actor", actorId, `crime-${key}`);
  const crime = { id: actorId, key: short(`${commandId}\0${actorId}`), value: record };
  const { free, later } = tellers(db, campaignId, crime);
  if (!free.length && !later.length) return null;
  scope.write("actor", actorId, `crime-${crime.key}`, JSON.stringify(record), "gm", false);
  const names = seenNames(db, campaignId, free);
  return names.length ? `${listed(names)} may tell the law of it` : null;
}

/** The place's own record of what a hero owes, and the line everybody can read. */
function setBounty(scope: LawScope, actorId: string, key: string, bounty: Bounty): void {
  const { db, campaignId } = scope;
  const owed = moneyWords(db, campaignId, actorId, bounty.fine);
  scope.write("actor", actorId, `bounty-${key}`, JSON.stringify(bounty), "gm", false);
  scope.write(
    "actor",
    actorId,
    `${WANTED}-${key}`,
    `at ${placeName(db, campaignId, bounty.place)} and nearby for ${crimeWords(bounty.crimes)}; the fine is ${owed}`.slice(
      0,
      300,
    ),
    "public",
    false,
  );
}
function clearBounty(scope: LawScope, actorId: string, key: string): void {
  scope.drop("actor", actorId, `bounty-${key}`);
  scope.drop("actor", actorId, `${WANTED}-${key}`);
  for (const { predicate, value } of factsLike(scope.db, scope.campaignId, "actor", "stolen-%", actorId))
    if ((JSON.parse(value) as { bounty: string }).bounty === key) scope.drop("actor", actorId, predicate);
}
function dropCrime(scope: LawScope, { id, key }: { id: string; key: string }): void {
  scope.drop("actor", id, `crime-${key}`);
  for (const quiet of factsLike(scope.db, scope.campaignId, "npc", `quiet-${key}`))
    scope.drop("npc", quiet.id, quiet.predicate);
}

function becomeKnown(scope: LawScope, crime: Held<CrimeRecord>): string {
  const { db, campaignId, sessionId } = scope;
  const { kind, place, command } = crime.value;
  const near = bountiesOf(db, campaignId, sessionId, crime.id).find(({ value }) =>
    inReach(db, campaignId, value.place, place),
  );
  const key = near?.key ?? short(place);
  const bounty: Bounty = {
    ...(near?.value ?? {
      place,
      session: sessionId,
      visits: 0,
      talked: false,
      turn: latestTurn(db, campaignId, sessionId),
      called: null,
    }),
    fine: Math.min(HIGHEST_FINE, (near?.value.fine ?? 0) + FINES[kind]),
    crimes: [...new Set([...(near?.value.crimes ?? []), kind])],
    since: elapsedMinutes(db, campaignId, sessionId),
  };
  setBounty(scope, crime.id, key, bounty);
  if (kind === "theft")
    scope.write("actor", crime.id, `stolen-${crime.key}`, JSON.stringify({ bounty: key, command }), "gm", false);
  dropCrime(scope, crime);
  return `The law has heard: ${heroName(db, campaignId, crime.id)} is wanted at ${placeName(
    db,
    campaignId,
    bounty.place,
  )} and nearby for ${crimeWords(bounty.crimes)}. The fine is ${moneyWords(db, campaignId, crime.id, bounty.fine)}`;
}

/** Everybody who came for this hero goes back to where they were. */
function endVisit(scope: LawScope, actorId: string): void {
  const { db, campaignId, sessionId } = scope;
  for (const { id, value } of visitsOf(db, campaignId).filter((visit) => visit.value.actor === actorId)) {
    scope.drop("npc", id, VISIT);
    const at = whereIs(db, campaignId, sessionId, id);
    if (ableOfficer(db, campaignId, id) && at && at !== value.from)
      scope.perform(actorId, { kind: "npc.move", npcId: id, locationId: value.from });
  }
}

function raise(scope: LawScope, actorId: string, { key, value }: Held<Bounty>): string {
  const fine = Math.min(HIGHEST_FINE, Math.ceil(value.fine * 1.25));
  setBounty(scope, actorId, key, { ...value, fine });
  const owed = moneyWords(scope.db, scope.campaignId, actorId, fine);
  return `the fine ${fine > value.fine ? "grows to" : "stays at"} ${owed}`;
}

/** Who stands before a hero in the name of the law, and over what. */
function standing(db: DatabaseDriver.Database, campaignId: string, sessionId: string, actorId: string) {
  const here = locationOfActor(db, campaignId, sessionId, actorId);
  const visits = visitsOf(db, campaignId).filter(({ value }) => value.actor === actorId && !value.fought);
  const officers = visits.filter(
    ({ id }) => ableOfficer(db, campaignId, id) && here !== null && whereIs(db, campaignId, sessionId, id) === here,
  );
  const bounty = bountiesOf(db, campaignId, sessionId, actorId).find(({ key }) => key === officers[0]?.value.bounty);
  return bounty ? { officers, bounty } : null;
}

/** What time does to the law: witnesses tell, fines shrink, and nobody waits for a hero who has gone. */
export function lawCatchesUp(scope: LawScope): string[] {
  const { db, campaignId, sessionId } = scope;
  if (!isAutonomousCampaign(db, campaignId) || fightingIn(db, campaignId, sessionId)) return [];
  const lines: string[] = [];
  const now = elapsedMinutes(db, campaignId, sessionId);
  for (const actorId of new Set(visitsOf(db, campaignId).map(({ value }) => value.actor))) {
    const visits = visitsOf(db, campaignId).filter(({ value }) => value.actor === actorId);
    const bounty = bountiesOf(db, campaignId, sessionId, actorId).find(({ key }) => key === visits[0]!.value.bounty);
    if (bounty && standing(db, campaignId, sessionId, actorId)) continue;
    // The hero slipped away, unless it was the officers who could not stay.
    const waiting = visits.some(({ id, value }) => !value.fought && ableOfficer(db, campaignId, id));
    endVisit(scope, actorId);
    if (bounty && waiting)
      lines.push(`${heroName(db, campaignId, actorId)} left the law standing: ${raise(scope, actorId, bounty)}`);
  }
  for (const { id, key, value } of bountiesOf(db, campaignId, sessionId, null)) {
    const days = Math.floor((now - value.since) / DAY);
    if (days < 1) continue;
    let { fine } = value;
    for (let day = 0; day < days && fine >= FORGOTTEN_BELOW; day += 1) fine = Math.floor(fine * 0.9);
    if (fine >= FORGOTTEN_BELOW) setBounty(scope, id, key, { ...value, fine, since: value.since + days * DAY });
    else {
      endVisit(scope, id);
      clearBounty(scope, id, key);
      lines.push(
        `Nobody at ${placeName(db, campaignId, value.place)} looks for ${heroName(db, campaignId, id)} any more`,
      );
    }
  }
  const inSession = db.prepare("SELECT 1 FROM world_effect_commands WHERE command_id=? AND session_id=?");
  for (const crime of crimesOf(db, campaignId)) {
    const { minute, turn, command } = crime.value;
    if (!inSession.get(command, sessionId)) continue;
    if (now - minute < MINUTES_TO_TELL && turnsSince(db, campaignId, sessionId, turn, true) < TURNS_TO_TELL) continue;
    const { free, later } = tellers(db, campaignId, crime);
    if (free.length) lines.push(becomeKnown(scope, crime));
    else if (!later.length) dropCrime(scope, crime);
  }
  return lines;
}

/** Whether `lawCatchesUp` could have anything to do in a room. */
export const lawIsBusy = (db: DatabaseDriver.Database, campaignId: string): boolean =>
  isAutonomousCampaign(db, campaignId) && (crimesOf(db, campaignId).length > 0 || visitsOf(db, campaignId).length > 0);

/** The bounty over which somebody comes to this hero now. */
function dueVisit(db: DatabaseDriver.Database, campaignId: string, sessionId: string, actorId: string) {
  if (visitsOf(db, campaignId).length || fightingIn(db, campaignId, sessionId)) return null;
  const here = locationOfActor(db, campaignId, sessionId, actorId);
  const all = bountiesOf(db, campaignId, sessionId, null);
  const latest = latestTurn(db, campaignId, sessionId);
  // This turn is one of them, though it is not over yet.
  const lately = ({ called }: Bounty) =>
    called !== null && turnsSince(db, campaignId, sessionId, called) + 1 < TURNS_BETWEEN_VISITS;
  if (!here || all.some(({ value }) => lately(value))) return null;
  return (
    all
      .filter(({ id, value }) => id === actorId && latest > value.turn && inReach(db, campaignId, value.place, here))
      .sort((a, b) => b.value.fine - a.value.fine)[0] ?? null
  );
}
export const visitIsDue = (
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  actorId: string,
): boolean => isAutonomousCampaign(db, campaignId) && dueVisit(db, campaignId, sessionId, actorId) !== null;

const NEW_OFFICERS = ["Watch Officer", "Watch Sergeant", "Constable", "Bailiff", "Reeve"];

/** People of the law who can come: those close by first, then whoever the story brought in before, then somebody new. */
function sendOfficers(scope: LawScope, actorId: string, place: string, count: number): string[] {
  const { db, campaignId, sessionId } = scope;
  const here = locationOfActor(db, campaignId, sessionId, actorId)!;
  const heroes = new Set(
    (
      db
        .prepare(
          `SELECT location_id id FROM campaign_actor_locations_v28 WHERE campaign_id=? AND session_id=? AND location_id<>?`,
        )
        .all(campaignId, sessionId, here) as { id: string }[]
    ).map((row) => row.id),
  );
  const following = new Set(followersOf(db, campaignId).map((npc) => npc.id));
  const people = db
    .prepare(
      `SELECT npc.npc_id id,npc.public_name name,EXISTS(SELECT 1 FROM campaign_generation_accepted_artifacts_v52 made
        WHERE made.campaign_id=npc.campaign_id AND made.server_resource_id=npc.npc_id
          AND made.artifact_key LIKE 'ff-npc-%') improvised
      FROM campaign_npcs_v28 npc WHERE npc.campaign_id=? ORDER BY npc.npc_id`,
    )
    .all(campaignId) as { id: string; name: string; improvised: number }[];
  const keepsShop = db.prepare("SELECT 1 FROM campaign_npc_shop_bindings_v57 WHERE campaign_id=? AND npc_id=?");
  const rank = ({ id, improvised }: (typeof people)[number]): number | null => {
    const at = whereIs(db, campaignId, sessionId, id);
    if (at === here) return 0;
    // Nobody leaves a shop untended or vanishes from beside another hero.
    if (keepsShop.get(campaignId, id)) return null;
    if (at) return !heroes.has(at) && inReach(db, campaignId, place, at) ? 1 : null;
    return improvised ? 2 : null;
  };
  const known = people
    .filter(
      (npc) =>
        !following.has(npc.id) &&
        ableOfficer(db, campaignId, npc.id) &&
        publicNameOf(db, campaignId, "npc", npc.id)?.hidden === false &&
        keepsLaw(db, campaignId, npc.id),
    )
    .flatMap((npc) => {
      const order = rank(npc);
      return order === null ? [] : [{ id: npc.id, order }];
    })
    .sort((a, b) => a.order - b.order)
    .slice(0, count);
  const sent = known.map(({ id }) => ({ id, from: whereIs(db, campaignId, sessionId, id) }));
  for (const { id, from } of sent)
    if (from !== here) scope.perform(actorId, { kind: "npc.move", npcId: id, locationId: here });
  const taken = new Set(people.map((npc) => npc.name.toLowerCase()));
  for (const name of NEW_OFFICERS) {
    if (sent.length >= count) break;
    if (taken.has(name.toLowerCase())) continue;
    const id = scope.summon(actorId, name, `Keeps the law around ${placeName(db, campaignId, place)}`.slice(0, 200));
    if (id) sent.push({ id, from: null });
  }
  const bounty = short(place);
  for (const { id, from } of sent)
    scope.write(
      "npc",
      id,
      VISIT,
      JSON.stringify({ actor: actorId, bounty, from, fought: false } satisfies Visit),
      "gm",
      false,
    );
  return sent.map(({ id }) => id);
}

function visit(scope: LawScope, actorId: string): string | null {
  const { db, campaignId, sessionId } = scope;
  const due = dueVisit(db, campaignId, sessionId, actorId) ?? scope.reject("the law has no business here now");
  const { key, value } = due;
  const officers = sendOfficers(scope, actorId, value.place, value.crimes.includes("killing") ? 2 : 1);
  const visits = value.visits + 1;
  // Even when nobody can come the law waits before it tries again, so the rest of the world gets its turn.
  const called = latestTurn(db, campaignId, sessionId);
  setBounty(scope, actorId, key, { ...value, ...(officers.length ? { visits } : {}), talked: false, called });
  if (!officers.length) return null;
  const names = listed(seenNames(db, campaignId, officers));
  const loot = value.crimes.includes("theft") ? ", with whatever was stolen handed back" : "";
  return `${names} ${officers.length > 1 ? "stop" : "stops"} ${heroName(db, campaignId, actorId)} over ${crimeWords(
    value.crimes,
  )}: it takes ${moneyWords(db, campaignId, actorId, value.fine)}, or ${cellWords(value.fine)}${loot}${
    visits >= LAST_VISIT ? ". This time they will not be sent away" : ""
  }`;
}

/** Those of the law who are after a hero fight as one; empty when this person is not one of them. */
export function comradesOf(db: DatabaseDriver.Database, campaignId: string, sessionId: string, npcId: string) {
  const own = visitsOf(db, campaignId).find(({ id }) => id === npcId);
  const at = whereIs(db, campaignId, sessionId, npcId);
  return !own || at === null
    ? []
    : visitsOf(db, campaignId).flatMap(({ id, value }) =>
        id !== npcId &&
        value.actor === own.value.actor &&
        ableOfficer(db, campaignId, id) &&
        whereIs(db, campaignId, sessionId, id) === at
          ? [{ id, name: publicNameOf(db, campaignId, "npc", id)!.name }]
          : [],
      );
}

/** The hero whom this officer fought in the name of the law, whoever struck first. */
export const resistedOfficer = (db: DatabaseDriver.Database, campaignId: string, npcId: string): string | null =>
  visitsOf(db, campaignId).find(({ id, value }) => id === npcId && value.fought)?.value.actor ?? null;

/** Words are over: whoever of them can still fight does. */
function comeToBlows(scope: LawScope, actorId: string, struckFirst: boolean): string | null {
  const { db, campaignId, sessionId } = scope;
  const visits = visitsOf(db, campaignId).filter(({ value }) => value.actor === actorId);
  const bounty = bountiesOf(db, campaignId, sessionId, actorId).find(({ key }) => key === visits[0]?.value.bounty);
  if (!bounty) scope.reject("nobody of the law is here");
  const able = standing(db, campaignId, sessionId, actorId)?.officers[0];
  const line =
    able && !fightingIn(db, campaignId, sessionId)
      ? scope.perform(actorId, {
          kind: "encounter.start",
          npcId: able.id,
          ...(struckFirst ? { struckFirst: true } : {}),
        })
      : null;
  for (const { id, value } of visits)
    scope.write("npc", id, VISIT, JSON.stringify({ ...value, fought: true }), "gm", false);
  // A fight settles whose patience is at an end; the next visit begins with words again.
  setBounty(scope, actorId, bounty!.key, {
    ...bounty!.value,
    visits: 0,
    called: latestTurn(db, campaignId, sessionId),
  });
  return line;
}

function serve(scope: LawScope, actorId: string, { key, value }: Held<Bounty>): string {
  const { db, campaignId, sessionId } = scope;
  const loot = factsLike(db, campaignId, "actor", "stolen-%", actorId).flatMap((fact) => {
    const { bounty, command } = JSON.parse(fact.value) as { bounty: string; command: string };
    return bounty === key ? stolenBy(db, command) : [];
  });
  clearBounty(scope, actorId, key);
  // Whatever else was seen around here comes out as well, and is settled with it.
  for (const crime of crimesOf(db, campaignId, actorId))
    if (inReach(db, campaignId, value.place, crime.value.place)) dropCrime(scope, crime);
  const returned = loot.flatMap(({ label, quantity }) => scope.takeBack(actorId, label, quantity) ?? []);
  endVisit(scope, actorId);
  for (let left = cellDays(value.fine) * DAY || NIGHT; left > 0; left -= DAY)
    scope.perform(actorId, { kind: "time.advance", minutes: Math.min(DAY, left) });
  const hero = heroName(db, campaignId, actorId);
  return [
    `${hero} spends ${cellWords(value.fine)} and is free to go`,
    ...(returned.length ? [`${listed(returned)} ${returned.length > 1 ? "go" : "goes"} back to the owner`] : []),
    ...(scope.tend(actorId) ? [`${hero}'s wounds have been tended`] : []),
  ].join(". ");
}

/** What a theft brought its thief, read from the command that recorded it. */
const stolenBy = (db: DatabaseDriver.Database, command: string) =>
  db
    .prepare(
      `SELECT json_extract(applied.value,'$.effect.label') label,json_extract(applied.value,'$.effect.quantity') quantity
      FROM world_effect_commands command,json_each(command.result_json,'$.applied') applied
      WHERE command.command_id=? AND json_extract(applied.value,'$.effect.kind')='item.gain'`,
    )
    .all(command) as { label: string; quantity: number }[];

/** People whom others are after, by what everybody knows of them. */
const isWanted = (db: DatabaseDriver.Database, campaignId: string, npcId: string): boolean =>
  (
    db
      .prepare(
        `SELECT predicate||' '||value_text words FROM world_facts WHERE campaign_id=? AND subject_kind='npc'
        AND subject_id=? AND visibility='public' AND superseded_at IS NULL`,
      )
      .all(campaignId, npcId) as { words: string }[]
  ).some(({ words }) => /\b(?:wanted|outlaw(?:ed)?|fugitive|bounty)\b/iu.test(words.replaceAll("-", " ")));

function handOver(scope: LawScope, actorId: string, npcId: string): string | null {
  const { db, campaignId, sessionId } = scope;
  const here = locationOfActor(db, campaignId, sessionId, actorId);
  const captive = publicNameOf(db, campaignId, "npc", npcId) ?? scope.reject("there is no such person");
  if (!here || whereIs(db, campaignId, sessionId, npcId) !== here || !isHelpless(fatesOf(db, campaignId).get(npcId)))
    scope.reject("that person is nobody's captive here");
  const officer = lawAt(db, campaignId, sessionId, here!).find((id) => id !== npcId);
  if (!officer) return scope.reject("nobody of the law is here", "There is nobody of the law here to take a captive");
  if (!attackedFirst(db, campaignId, sessionId, npcId) && !isWanted(db, campaignId, npcId))
    scope.reject(
      "the law has nothing against the captive",
      captive.hidden ? undefined : `The law has nothing against ${captive.name}`,
    );
  const line = scope.surrender(npcId);
  const pleased = scope.perform(actorId, {
    kind: "npc.attitude",
    npcId: officer,
    actorId,
    affinity: 5,
    trust: 10,
    fear: 0,
  });
  return [line, pleased].filter(Boolean).join(". ") || null;
}

/** Those of the law who are at a place and fit for duty. */
export const lawAt = (db: DatabaseDriver.Database, campaignId: string, sessionId: string, place: string): string[] =>
  (
    db
      .prepare(
        `SELECT npc_id id FROM campaign_npc_presence_v43 WHERE campaign_id=? AND session_id=? AND state='present'
        AND location_id=? ORDER BY npc_id`,
      )
      .all(campaignId, sessionId, place) as { id: string }[]
  ).flatMap(({ id }) => (keepsLaw(db, campaignId, id) && ableOfficer(db, campaignId, id) ? [id] : []));

/** Applies one turn of a hero's dealings with the law and returns its player-safe summary. */
export function applyLaw(scope: LawScope, effect: Extract<WorldEffect, { kind: "law.change" }>): string | null {
  const { db, campaignId, sessionId } = scope;
  if (scope.origin === "director" || scope.origin === "reconcile") scope.reject("the law is not moved this way");
  if (!isAutonomousCampaign(db, campaignId)) scope.reject("the game master is the law here");
  if (effect.does === "report") return lawCatchesUp(scope).join(". ") || null;
  const actorId = effect.actorId ?? scope.actorId ?? scope.reject("this effect needs an acting character");
  const npcId = () => effect.npcId ?? scope.reject("this effect needs a person");
  if (effect.does === "visit") return visit(scope, actorId);
  if (effect.does === "hand-over") return handOver(scope, actorId, npcId());
  if (effect.does === "resist") return comeToBlows(scope, actorId, true);
  if (effect.does === "hush") {
    const id = npcId();
    const seen = crimesOf(db, campaignId, actorId).filter(({ value }) =>
      onlookers(db, campaignId, value.command).includes(id),
    );
    if (!seen.length) scope.reject("that person has nothing to tell");
    for (const { key } of seen) scope.write("npc", id, `quiet-${key}`, "will not tell", "gm", false);
    const [name] = seenNames(db, campaignId, [id]);
    return name ? `${name} will not tell the law` : null;
  }
  const visitors = visitsOf(db, campaignId).filter(({ value }) => value.actor === actorId);
  const now = standing(db, campaignId, sessionId, actorId);
  // Whoever is beaten by the law ends up in its cells without having said so.
  const beaten = effect.does === "come-quietly" && visitors.some(({ value }) => value.fought);
  const bounty =
    now?.bounty ??
    (beaten
      ? bountiesOf(db, campaignId, sessionId, actorId).find(({ key }) => key === visitors[0]!.value.bounty)
      : undefined) ??
    scope.reject("nobody of the law is here");
  const { key, value } = bounty;
  const hero = heroName(db, campaignId, actorId);
  const several = (now?.officers.length ?? 1) > 1;
  const officer = now
    ? listed(
        seenNames(
          db,
          campaignId,
          now.officers.map(({ id }) => id),
        ),
      )
    : "The law";
  switch (effect.does) {
    case "pay": {
      const paid = scope.perform(actorId, { kind: "money.pay", amount: value.fine });
      clearBounty(scope, actorId, key);
      endVisit(scope, actorId);
      return `${paid}. The law has no more claim on ${hero} here`;
    }
    case "come-quietly":
      return serve(scope, actorId, bounty);
    case "talk-down":
      if (value.fine > WAIVED) {
        const fine = Math.ceil(value.fine / 2);
        setBounty(scope, actorId, key, { ...value, fine, talked: true });
        return `${officer} will settle for ${moneyWords(db, campaignId, actorId, fine)}`;
      }
      clearBounty(scope, actorId, key);
      endVisit(scope, actorId);
      return `${officer} ${several ? "let" : "lets"} the matter rest: ${hero} is no longer wanted here`;
    case "talk-failed":
      setBounty(scope, actorId, key, { ...value, talked: true });
      return `${officer} will not be talked round: the fine stays at ${moneyWords(db, campaignId, actorId, value.fine)}`;
    case "leave": {
      if (value.visits >= LAST_VISIT) {
        const fight = comeToBlows(scope, actorId, false);
        return `${officer} will not let ${hero} walk away again${fight ? `. ${fight}` : ""}`;
      }
      endVisit(scope, actorId);
      return `${officer} ${several ? "let" : "lets"} ${hero} go this time, but ${raise(scope, actorId, bounty)}`;
    }
  }
}

/** The law as a ruling and a player see it while it stands before a hero. */
export interface LawScene {
  officers: { id: string; name: string }[];
  wantedFor: string;
  fine: number;
  insteadOfFine: string;
  /** They have been argued with already, and will not be again. */
  heardOut: boolean;
  /** They will fight rather than be sent away once more. */
  lastWarning: boolean;
}
export function lawScene(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  actorId: string,
): LawScene | null {
  if (!isAutonomousCampaign(db, campaignId)) return null;
  const now = standing(db, campaignId, sessionId, actorId);
  if (!now) return null;
  const { value } = now.bounty;
  return {
    officers: now.officers.map(({ id }) => ({ id, name: publicNameOf(db, campaignId, "npc", id)!.name })),
    wantedFor: crimeWords(value.crimes),
    fine: value.fine,
    insteadOfFine: cellWords(value.fine),
    heardOut: value.talked,
    lastWarning: value.visits >= LAST_VISIT,
  };
}

/** Where a hero is wanted in this room, what for and what it costs; public to the players. */
export const wantedOf = (
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  actorId: string,
): { around: string; fine: number; crimes: string }[] =>
  isAutonomousCampaign(db, campaignId)
    ? bountiesOf(db, campaignId, sessionId, actorId).map(({ value }) => ({
        around: placeName(db, campaignId, value.place),
        fine: value.fine,
        crimes: crimeWords(value.crimes),
      }))
    : [];

/** Who here saw something of this hero's that the law does not know yet. */
export const witnessesToWinOver = (
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  actorId: string,
): { id: string; name: string }[] => {
  const here = locationOfActor(db, campaignId, sessionId, actorId);
  return [
    ...new Set(crimesOf(db, campaignId, actorId).flatMap((crime) => tellers(db, campaignId, crime).free)),
  ].flatMap((id) => {
    const npc = publicNameOf(db, campaignId, "npc", id);
    return npc && !npc.hidden && whereIs(db, campaignId, sessionId, id) === here ? [{ id, name: npc.name }] : [];
  });
};
