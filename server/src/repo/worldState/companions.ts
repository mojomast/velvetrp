/**
 * What the people who travel with a hero stand for. Each has a few principles and one thing they want; the server
 * decides from the judged deed how they take it, says so, and warns before anybody leaves. Companions are followers
 * and allied heroes nobody plays. Everything is kept as world facts, so a rewind takes it back; their trust in a
 * hero is the NPC relationship, or for a hero companion a number beside the rest.
 */
import type DatabaseDriver from "better-sqlite3";
import type { AttemptRuling, CompanionCard, PrincipleTag, WorldEffect, WorldVisibility } from "@velvet/contracts";
import { isPlayableAlly } from "../autopilotReadRepo.js";
import { timelineLineage, visibleTurnSql } from "../campaign/timelineLineage.js";
import { isAutonomousCampaign } from "../encounter/enemyTactics.js";
import type { DeedInput } from "./deeds.js";
import type { EarlierChoice } from "./earlierChoices.js";
import { aimsOf, MAX_AIMS } from "./heroGoals.js";
import { followersOf, TRUST_TO_LEAVE } from "./partyFollowers.js";
import { companionsOf, locationOfActor } from "./partyTravel.js";
import { publicNameOf } from "./worldStateNames.js";

export const TRUST_TO_WARN = -10;
export const TRUST_TO_HELP = 25;
/** Turns between two times anybody speaks up, and together before they say what they want. */
const VOICE_EVERY = 3;
export const TOGETHER_BEFORE_ASKING = 10;
/** Follower: on top of what any witness thinks. Hero: small enough that objecting and threatening to go are two scenes. */
const AGAINST = { npc: -8, actor: -8 };
const FOR = 6;
/** Standing by principle wins people over only so far. */
const PRAISE_CEILING = 50;
export const HELPED_WITH_WANT = { trust: 20, affinity: 10, fear: 0 };
const WANT = "want:";

export type CompanionKind = "npc" | "actor";
export interface Companion {
  kind: CompanionKind;
  id: string;
  name: string;
  hidden: boolean;
}
export interface Principle {
  /** Completes a sentence that starts with their name. */
  line: string;
  for: readonly PrincipleTag[];
  against: readonly PrincipleTag[];
}
interface State {
  /** Turns played when they joined. */
  since: number;
  trust: number;
  voicedAt?: number;
  /** The command that warned they are close to leaving. */
  warned?: string;
  parted?: true;
  helpedDay?: number;
  /** The aim that stands for what they asked of the hero. */
  aim?: string;
  skills?: string[];
}

export const isCompanionFact = (fact: { subjectKind: string; predicate: string }) =>
  (fact.subjectKind === "npc" || fact.subjectKind === "actor") && fact.predicate.startsWith("companion-");
export const isPrincipleFact = (predicate: string) => predicate.startsWith("principle-");

const factOf = (db: DatabaseDriver.Database, campaignId: string, who: Pick<Companion, "kind" | "id">, name: string) =>
  (
    db
      .prepare(
        `SELECT value_text value FROM world_facts WHERE campaign_id=? AND subject_kind=? AND subject_id=?
        AND predicate=? AND superseded_at IS NULL`,
      )
      .get(campaignId, who.kind, who.id, name) as { value: string } | undefined
  )?.value;
const stateOf = (
  db: DatabaseDriver.Database,
  campaignId: string,
  who: Pick<Companion, "kind" | "id">,
): State | null => {
  const value = factOf(db, campaignId, who, "companion-state");
  return value ? (JSON.parse(value) as State) : null;
};

/** A hero who went their own way stays where they are when the others move on. */
export const hasParted = (db: DatabaseDriver.Database, campaignId: string, actorId: string): boolean =>
  Boolean(stateOf(db, campaignId, { kind: "actor", id: actorId })?.parted);

const turnsPlayed = (db: DatabaseDriver.Database, campaignId: string, sessionId: string): number =>
  (
    db
      .prepare(
        `SELECT count(*) n FROM adventure_turns turn WHERE turn.campaign_id=? AND turn.session_id=?
        AND turn.mode='original' AND turn.state='completed' AND ${visibleTurnSql("turn", "?")}`,
      )
      .get(campaignId, sessionId, timelineLineage(db, campaignId)) as { n: number }
  ).n;

const named = (db: DatabaseDriver.Database, campaignId: string, kind: CompanionKind, id: string): Companion | null => {
  const found = publicNameOf(db, campaignId, kind, id);
  return found ? { kind, id, name: found.name, hidden: found.hidden } : null;
};

/** The companions standing with a hero. A hero somebody plays is a person, not one of these. */
export function companionsBeside(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  actorId: string,
): Companion[] {
  const here = locationOfActor(db, campaignId, sessionId, actorId);
  if (!isAutonomousCampaign(db, campaignId) || here === null) return [];
  const others = companionsOf(db, campaignId, sessionId, actorId);
  const played = db.prepare("SELECT 1 FROM adventure_turns WHERE campaign_id=? AND session_id=? AND actor_id=?");
  const heroes = others.filter(
    ({ id }) => !played.get(campaignId, sessionId, id) && isPlayableAlly(db, campaignId, sessionId, id, actorId),
  );
  const leaders = new Set(
    [actorId, ...others.map(({ id }) => id)].map((id) => named(db, campaignId, "actor", id)?.name),
  );
  const present = db.prepare(
    `SELECT 1 FROM campaign_npc_presence_v43 WHERE campaign_id=? AND session_id=? AND npc_id=? AND state='present'
    AND location_id=?`,
  );
  const followers = followersOf(db, campaignId).filter(
    ({ id, leader }) => leaders.has(leader) && present.get(campaignId, sessionId, id, here),
  );
  return [
    ...followers.map(({ id }) => named(db, campaignId, "npc", id)!),
    ...heroes.map(({ id }) => named(db, campaignId, "actor", id)!),
  ];
}

const relationship = (db: DatabaseDriver.Database, campaignId: string, npcId: string, actorId: string): number =>
  (
    db
      .prepare("SELECT trust FROM campaign_npc_relationships_v32 WHERE campaign_id=? AND npc_id=? AND actor_id=?")
      .get(campaignId, npcId, actorId) as { trust: number } | undefined
  )?.trust ?? 0;
const trustOf = (db: DatabaseDriver.Database, campaignId: string, who: Companion, actorId: string): number =>
  who.kind === "npc" ? relationship(db, campaignId, who.id, actorId) : (stateOf(db, campaignId, who)?.trust ?? 0);

const PROVISIONAL: Partial<Record<PrincipleTag, Principle>> = {
  theft: { line: "will not have you steal", for: [], against: ["theft"] },
  violence: { line: "will not have you hurt people", for: [], against: ["violence", "killing"] },
  killing: { line: "will not have you kill", for: ["sparing"], against: ["killing"] },
  threat: { line: "will not have you threaten people", for: [], against: ["threat"] },
  destruction: { line: "will not have you wreck things", for: [], against: ["destruction"] },
  kindness: { line: "likes to see you help people", for: ["kindness", "sparing"], against: [] },
};

/** Their own principles, or until somebody has thought of those, one from the first deed they saw this hero do. */
export function principlesOf(
  db: DatabaseDriver.Database,
  campaignId: string,
  who: Pick<Companion, "kind" | "id">,
  actorId: string,
): Principle[] {
  const own = [1, 2, 3].flatMap((slot): Principle[] => {
    const value = factOf(db, campaignId, who, `companion-principle-${slot}`);
    if (!value) return [];
    const stored = JSON.parse(value) as { l: string; f: PrincipleTag[]; a: PrincipleTag[] };
    return [{ line: stored.l, for: stored.f, against: stored.a }];
  });
  if (own.length || who.kind !== "npc") return own;
  const seen = db
    .prepare(
      `SELECT json_extract(command.request_json,'$.deed.kind') kind FROM agent_observations observation
      JOIN world_effect_commands command ON command.command_id=observation.source_command_id
        AND command.timeline_id=(SELECT active_timeline_id FROM campaigns WHERE id=observation.campaign_id)
      WHERE observation.campaign_id=? AND observation.agent_kind='npc' AND observation.agent_id=?
        AND observation.hop_count=0 AND json_extract(command.request_json,'$.deed.actorId')=?
        AND json_extract(command.request_json,'$.deed.kind') IS NOT NULL ORDER BY command.rowid LIMIT 1`,
    )
    .get(campaignId, who.id, actorId) as { kind: PrincipleTag } | undefined;
  const first = seen && PROVISIONAL[seen.kind];
  return first ? [first] : [];
}

const forbidding = (principles: readonly Principle[], tags: readonly PrincipleTag[]) =>
  principles.find((principle) => principle.against.some((tag) => tags.includes(tag)));

const PROMISE_BROKEN =
  /\b(?:betray(?:s|ing)?|(?:break(?:s|ing)?|go(?:es|ing)? back on|renege(?:s|ing)? on) (?:(?:my|our|the|a|that) )?(?:\S+ )?(?:promise|word|oath|vow|deal|bargain))\b/iu;
const KEPT =
  /\b(?:not|never|without|refuse to|\w+n['’]t)\b(?: \S+){0,2}? (?:betray|break|breaking|go back|going back|renege)\S*/giu;

/** What an act amounts to beyond the judged deed: somebody spared, or a promise broken in so many words. */
export function principleTags(ruling: AttemptRuling, declaration: string, failed: boolean): PrincipleTag[] {
  if (failed) return [];
  return [
    ...(ruling.fate?.does === "release" ? ["sparing" as const] : []),
    ...(PROMISE_BROKEN.test(declaration.replace(/\s+/gu, " ").replace(KEPT, " ")) ? ["promise-breaking" as const] : []),
  ];
}

export interface Objection {
  companion: Companion;
  line: string;
}

/** Who would stop the hero before a grave deed; the one asked about is no judge of it. */
export function objectionTo(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  actorId: string,
  tags: readonly PrincipleTag[],
  victimId: string | null,
): Objection | null {
  for (const companion of companionsBeside(db, campaignId, sessionId, actorId)) {
    if (companion.hidden || companion.id === victimId) continue;
    const principle = forbidding(principlesOf(db, campaignId, companion, actorId), tags);
    if (principle) return { companion, line: principle.line };
  }
  return null;
}

/** The parts of a world command this module needs; its writers stay with the command. */
export interface CompanionScope {
  db: DatabaseDriver.Database;
  campaignId: string;
  sessionId: string;
  commandId: string;
  write(kind: CompanionKind, id: string, predicate: string, value: string, visibility: WorldVisibility): void;
  drop(kind: CompanionKind, id: string, predicate: string): void;
  shift(npcId: string, actorId: string, by: { trust: number; affinity: number; fear: number }): void;
}

const save = (scope: CompanionScope, who: Companion, state: State): void =>
  scope.write(who.kind, who.id, "companion-state", JSON.stringify(state), "gm");
const ensure = (scope: CompanionScope, who: Companion): State => {
  const known = stateOf(scope.db, scope.campaignId, who);
  if (known) return known;
  const state = { since: turnsPlayed(scope.db, scope.campaignId, scope.sessionId), trust: 0 };
  save(scope, who, state);
  return state;
};

/** Says a principle out loud: from now on the players know it. */
function voice(scope: CompanionScope, who: Companion, line: string): void {
  const slug = line.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  scope.write(who.kind, who.id, `principle-${slug.slice(0, 40).replace(/^-+|-+$/g, "")}`, line, "public");
  save(scope, who, { ...ensure(scope, who), voicedAt: turnsPlayed(scope.db, scope.campaignId, scope.sessionId) });
}

const lastVoiced = (db: DatabaseDriver.Database, campaignId: string): number =>
  (
    db
      .prepare(
        `SELECT max(json_extract(value_text,'$.voicedAt')) at FROM world_facts
        WHERE campaign_id=? AND predicate='companion-state' AND superseded_at IS NULL`,
      )
      .get(campaignId) as { at: number | null }
  ).at ?? -VOICE_EVERY;

/**
 * How the companions who saw a deed take it. Everybody's trust moves; only one of them says anything, and not
 * more often than every few turns. Returns the lines for "What changed".
 */
export function reactToDeed(
  scope: CompanionScope,
  deed: DeedInput,
  beside: readonly Companion[],
  witnesses: readonly string[],
): string[] {
  const { db, campaignId, sessionId } = scope;
  const tags = [...(deed.kind ? [deed.kind] : []), ...(deed.tags ?? [])];
  const reactions = beside.flatMap((who) => {
    if (who.id === deed.npcId || (who.kind === "npc" && !witnesses.includes(who.id))) return [];
    const principles = principlesOf(db, campaignId, who, deed.actorId);
    const against = forbidding(principles, tags);
    const upheld = against ? undefined : principles.find((value) => value.for.some((tag) => tags.includes(tag)));
    return against || upheld ? [{ who, against: Boolean(against), line: (against ?? upheld)!.line }] : [];
  });
  if (!reactions.length) return [];
  const speaks =
    turnsPlayed(db, campaignId, sessionId) - lastVoiced(db, campaignId) >= VOICE_EVERY
      ? [...reactions].sort((a, b) => Number(b.against) - Number(a.against)).find(({ who }) => !who.hidden)
      : undefined;
  const lines: string[] = [];
  const hero = publicNameOf(db, campaignId, "actor", deed.actorId)!.name;
  for (const reaction of reactions) {
    const { who, against, line } = reaction;
    const state = ensure(scope, who);
    // Why they are upset is remembered, so that leaving can say so.
    if (against) scope.write(who.kind, who.id, "companion-grievance", line, "gm");
    const by = against ? AGAINST[who.kind] : trustOf(db, campaignId, who, deed.actorId) < PRAISE_CEILING ? FOR : 0;
    if (by && who.kind === "npc") scope.shift(who.id, deed.actorId, { trust: by, affinity: 0, fear: 0 });
    else if (by) {
      save(scope, who, { ...state, trust: Math.max(-100, Math.min(100, state.trust + by)) });
      if (!who.hidden) lines.push(`${who.name} thinks ${by > 0 ? "more" : "less"} of ${hero}`);
    }
    if (reaction !== speaks) continue;
    voice(scope, who, line);
    lines.unshift(against ? `${who.name} ${line}` : `${who.name} ${line}, and approves`);
  }
  return lines;
}

/** Whether a follower whose trust has run out stays a little longer: nobody leaves without having said they might. */
export function staysToWarn(scope: CompanionScope, npcId: string, trustChange: number): boolean {
  if (!isAutonomousCampaign(scope.db, scope.campaignId)) return false;
  const warned = stateOf(scope.db, scope.campaignId, { kind: "npc", id: npcId })?.warned;
  return trustChange >= 0 || !warned || warned === scope.commandId;
}

export const whyLeaving = (db: DatabaseDriver.Database, campaignId: string, who: Companion): string => {
  const grievance = factOf(db, campaignId, who, "companion-grievance");
  return grievance ? `: ${who.name} ${grievance}` : "";
};

/**
 * Run after every change to the world: takes note of whoever has newly joined, warns when somebody is close to
 * leaving, and lets a hero companion who has had enough stay behind.
 */
export function tendCompanions(scope: CompanionScope, actorId: string | null): string[] {
  const { db, campaignId, sessionId, commandId } = scope;
  if (!isAutonomousCampaign(db, campaignId)) return [];
  if (actorId) for (const who of companionsBeside(db, campaignId, sessionId, actorId)) ensure(scope, who);
  const leaders = new Map(
    (
      db
        .prepare("SELECT actor_id id FROM campaign_actor_locations_v28 WHERE campaign_id=? AND session_id=?")
        .all(campaignId, sessionId) as { id: string }[]
    ).map(({ id }) => [publicNameOf(db, campaignId, "actor", id)?.name, id]),
  );
  const following = new Map(followersOf(db, campaignId).map(({ id, leader }) => [id, leaders.get(leader)]));
  const known = db
    .prepare(
      `SELECT subject_kind kind,subject_id id FROM world_facts WHERE campaign_id=? AND predicate='companion-state'
      AND superseded_at IS NULL ORDER BY subject_id`,
    )
    .all(campaignId) as { kind: CompanionKind; id: string }[];
  return known.flatMap(({ kind, id }): string[] => {
    const who = named(db, campaignId, kind, id);
    const leader = kind === "npc" ? following.get(id) : null;
    if (!who || leader === undefined) return [];
    const state = stateOf(db, campaignId, who)!;
    const trust = leader === null ? state.trust : relationship(db, campaignId, id, leader);
    const { warned, parted, ...rest } = state;
    if (trust > TRUST_TO_WARN) {
      if (warned || parted) save(scope, who, rest);
      return [];
    }
    if (!warned) {
      save(scope, who, { ...state, warned: commandId });
      const why = factOf(db, campaignId, who, "companion-grievance");
      const because = why ? ` ${who.name} ${why}.` : "";
      return who.hidden ? [] : [`${who.name} is close to leaving.${because} One more thing like that and they go.`];
    }
    if (kind === "actor" && trust <= TRUST_TO_LEAVE && !parted && warned !== commandId) {
      save(scope, who, { ...state, parted: true });
      return who.hidden ? [] : [`${who.name} will not travel on with you${whyLeaving(db, campaignId, who)}`];
    }
    return [];
  });
}

const skill = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, " ");

/** A companion who is fond enough of the hero and able to help with this roll, once a day each. */
export function helperFor(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  actorId: string,
  roll: { skill: string | null; deed: PrincipleTag | null; day: number },
): Companion | null {
  return (
    companionsBeside(db, campaignId, sessionId, actorId).find((who) => {
      const state = stateOf(db, campaignId, who);
      if (who.hidden || state?.helpedDay === roll.day) return false;
      if (trustOf(db, campaignId, who, actorId) < TRUST_TO_HELP) return false;
      const trade = roll.skill !== null && (state?.skills ?? []).some((value) => skill(value) === skill(roll.skill!));
      const cause = principlesOf(db, campaignId, who, actorId).some(
        (value) => roll.deed !== null && value.for.includes(roll.deed),
      );
      return trade || cause;
    }) ?? null
  );
}

/** What somebody who has travelled with the hero long enough now asks of them; null when nobody is due. */
export function dueWant(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  actorId: string,
): EarlierChoice | null {
  if (!isAutonomousCampaign(db, campaignId) || aimsOf(db, campaignId, actorId).length >= MAX_AIMS) return null;
  const now = turnsPlayed(db, campaignId, sessionId);
  for (const who of companionsBeside(db, campaignId, sessionId, actorId)) {
    const state = stateOf(db, campaignId, who);
    const want = factOf(db, campaignId, who, "companion-want");
    if (who.hidden || !want || !state || state.aim || now - state.since < TOGETHER_BEFORE_ASKING) continue;
    return {
      turnId: `${WANT}${who.kind}:${who.id}`,
      text: `${who.name} has travelled with you a while and wants to ${want}. ${who.name} brings it up now and asks for help.`,
      turnsAgo: now - state.since,
    };
  }
  return null;
}

/** The effect that tells a companion's request, when this is what came back. */
export function askedBy(answers: string, text: string): WorldEffect | null {
  if (!answers.startsWith(WANT)) return null;
  const [kind, ...id] = answers.slice(WANT.length).split(":");
  return {
    kind: "companion.change",
    does: "ask",
    companionKind: kind as CompanionKind,
    companionId: id.join(":"),
    text,
  };
}

/** Whose wish this aim stands for. */
export function askerOf(db: DatabaseDriver.Database, campaignId: string, aimId: string): Companion | null {
  const row = db
    .prepare(
      `SELECT subject_kind kind,subject_id id FROM world_facts WHERE campaign_id=? AND predicate='companion-state'
      AND superseded_at IS NULL AND json_extract(value_text,'$.aim')=?`,
    )
    .get(campaignId, aimId) as { kind: CompanionKind; id: string } | undefined;
  return row ? named(db, campaignId, row.kind, row.id) : null;
}

/** A hero companion's thanks; an NPC's is theirs to feel as anybody does. */
export function rememberHelp(scope: CompanionScope, who: Companion): void {
  const state = ensure(scope, who);
  save(scope, who, { ...state, trust: Math.min(100, state.trust + HELPED_WITH_WANT.trust) });
}

/** Applies one server-written change. `takeAim` sets the hero's aim and returns its id and the line telling it. */
export function changeCompanion(
  scope: CompanionScope & { day: number; takeAim(title: string): { id: string; told: string } },
  effect: Extract<WorldEffect, { kind: "companion.change" }>,
  reject: (reason: string) => never,
): string | null {
  const { db, campaignId } = scope;
  const who = named(db, campaignId, effect.companionKind, effect.companionId) ?? reject("there is no such companion");
  const state = ensure(scope, who);
  switch (effect.does) {
    case "learn": {
      if (factOf(db, campaignId, who, "companion-principle-1")) reject("they have their principles already");
      effect.principles?.forEach((value, index) =>
        scope.write(
          who.kind,
          who.id,
          `companion-principle-${index + 1}`,
          JSON.stringify({ l: value.line, f: value.for, a: value.against }),
          "gm",
        ),
      );
      if (effect.want) scope.write(who.kind, who.id, "companion-want", effect.want, "gm");
      if (effect.skills?.length) save(scope, who, { ...state, skills: effect.skills });
      return null;
    }
    case "voice":
      voice(scope, who, effect.line ?? reject("there is nothing to say"));
      return null;
    case "help":
      save(scope, who, { ...state, helpedDay: scope.day });
      return `${who.name} helps without being asked: advantage on the roll`;
    case "ask": {
      const want = factOf(db, campaignId, who, "companion-want") ?? reject("they ask for nothing");
      const aim = scope.takeAim(`Help ${who.name} ${want}`.slice(0, 120));
      save(scope, who, { ...state, aim: aim.id });
      return `${effect.text} ${aim.told}`;
    }
  }
}

/** The party as the players see it: what has been said aloud, and a word for how each one feels. No numbers. */
export function companionCards(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  actorId: string,
): CompanionCard[] {
  if (!isAutonomousCampaign(db, campaignId)) return [];
  const beside = companionsBeside(db, campaignId, sessionId, actorId);
  const hero = publicNameOf(db, campaignId, "actor", actorId)?.name;
  // Followers left somewhere else are still part of the party.
  const away = followersOf(db, campaignId).flatMap(({ id, leader }) => {
    const who = leader === hero && !beside.some((value) => value.id === id) ? named(db, campaignId, "npc", id) : null;
    return who ? [who] : [];
  });
  const said = db.prepare(
    `SELECT value_text value FROM world_facts WHERE campaign_id=? AND subject_kind=? AND subject_id=?
    AND predicate LIKE 'principle-%' AND visibility='public' AND superseded_at IS NULL ORDER BY created_at,rowid`,
  );
  return [...beside, ...away]
    .filter((who) => !who.hidden && !(who.kind === "actor" && hasParted(db, campaignId, who.id)))
    .map((who) => {
      const trust = trustOf(db, campaignId, who, actorId);
      return {
        name: who.name,
        feeling:
          trust >= TRUST_TO_HELP
            ? "devoted"
            : trust <= TRUST_TO_WARN
              ? "close to leaving"
              : trust < 0
                ? "wary"
                : "friendly",
        principles: (said.all(campaignId, who.kind, who.id) as { value: string }[]).map((row) => row.value),
      };
    });
}

/**
 * The cards for one player's view of a room, seen from the hero of theirs who acted last: another of their heroes
 * may be a companion. Empty before anybody has acted.
 */
export function partyCards(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  principalId: string,
): CompanionCard[] {
  const acted = db
    .prepare(
      `SELECT turn.actor_id id FROM adventure_turns turn JOIN campaign_actor_private_state private
        ON private.campaign_id=turn.campaign_id AND private.actor_id=turn.actor_id
      WHERE turn.campaign_id=? AND turn.session_id=? AND private.controller_principal_id=? ORDER BY turn.rowid DESC LIMIT 1`,
    )
    .get(campaignId, sessionId, principalId) as { id: string } | undefined;
  return acted ? companionCards(db, campaignId, sessionId, acted.id) : [];
}

/** Companions nobody has thought through yet, for whoever invents what people are like. */
export function companionsToDescribe(db: DatabaseDriver.Database, campaignId: string) {
  if (!isAutonomousCampaign(db, campaignId)) return [];
  const rows = db
    .prepare(
      `SELECT subject_kind kind,subject_id id FROM world_facts state WHERE campaign_id=? AND predicate='companion-state'
      AND superseded_at IS NULL AND NOT EXISTS(SELECT 1 FROM world_facts own WHERE own.campaign_id=state.campaign_id
        AND own.subject_kind=state.subject_kind AND own.subject_id=state.subject_id
        AND own.predicate='companion-principle-1' AND own.superseded_at IS NULL) ORDER BY created_at,rowid`,
    )
    .all(campaignId) as { kind: CompanionKind; id: string }[];
  const following = new Set(followersOf(db, campaignId).map(({ id }) => id));
  const about = db.prepare(
    `SELECT persona.archetype role,COALESCE(private.private_goals,'') goals FROM campaign_npcs_v28 npc
    JOIN characters persona ON persona.id=npc.persona_id
    LEFT JOIN campaign_npc_private_state_v28 private ON private.campaign_id=npc.campaign_id AND private.npc_id=npc.npc_id
    WHERE npc.campaign_id=? AND npc.npc_id=?
    UNION ALL SELECT persona.archetype,'' FROM campaign_actors actor
    JOIN campaign_characters hero ON hero.id=actor.campaign_character_id
    JOIN characters persona ON persona.id=hero.character_id WHERE actor.campaign_id=? AND actor.id=?`,
  );
  const saw = db.prepare(
    `SELECT DISTINCT text FROM agent_observations WHERE campaign_id=? AND agent_kind='npc' AND agent_id=?
    ORDER BY rowid DESC LIMIT 3`,
  );
  return rows.flatMap(({ kind, id }) => {
    const who = named(db, campaignId, kind, id);
    if (!who || (kind === "npc" && !following.has(id))) return [];
    const known = about.get(campaignId, id, campaignId, id) as { role: string; goals: string } | undefined;
    return [
      {
        companionKind: kind,
        companionId: id,
        name: who.name,
        about: [known?.role, known?.goals].filter(Boolean).join(". ").slice(0, 300),
        saw: kind === "npc" ? (saw.all(campaignId, id) as { text: string }[]).map((row) => row.text) : [],
      },
    ];
  });
}
