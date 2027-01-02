/**
 * What people make of a hero's deeds. The model only says what kind of deed an act was; the server
 * decides who was there to see it, what they think of it, and whom the news has reached.
 */
import type DatabaseDriver from "better-sqlite3";
import type { DeedKind, PrincipleTag } from "@velvet/contracts";
import { isAutonomousCampaign } from "../encounter/enemyTactics.js";
import {
  gossipSampleIncluded,
  propagateFactionWitnessObservations,
  propagateTownGossipObservations,
  propagateWitnessObservations,
  TOWN_GOSSIP_AGENT_ID,
} from "../observations/agentObservationPropagation.js";
import { createAgentObservationRepository } from "../observations/agentObservationRepo.js";
import type { Clock, IdGenerator } from "../../runtime.js";
import { fatesOf, isOutCold } from "./fates.js";
import { publicNameOf } from "./worldStateNames.js";

/** A judged deed. `killing` is never the model's to claim: it follows from someone actually dying. */
export type Deed = DeedKind | "killing";
export interface DeedInput {
  actorId: string;
  /** Null records only that people saw the act, without judging it. */
  kind: Deed | null;
  /** Whom it was done to. */
  npcId: string | null;
  /** How an unjudged act is remembered, after the hero's name. */
  text?: string;
  /** What else it amounts to, for those with principles about it. */
  tags?: readonly PrincipleTag[];
}

interface Shift {
  trust: number;
  affinity: number;
  fear: number;
}
const REACTION: Record<Deed, Shift> = {
  theft: { trust: -8, affinity: -5, fear: 0 },
  destruction: { trust: -10, affinity: -8, fear: 5 },
  violence: { trust: -8, affinity: -8, fear: 6 },
  killing: { trust: -12, affinity: -12, fear: 12 },
  threat: { trust: -6, affinity: -5, fear: 8 },
  kindness: { trust: 4, affinity: 5, fear: 0 },
};
const MAX_SHIFT = 20;
/** Kind acts alone win people over only so far; the rest has to be earned from them directly. */
const KINDNESS_CEILING = 30;
/** How far belonging to a faction colours a member's view of a hero. */
const FACTION_PULL = 20;
/** At or below this regard nobody deals with the hero. */
export const REFUSES_DEALINGS = -20;
const MAX_NEWS = 8;
const MAX_LISTENERS = 12;
const SHARING_ROLES = "('member','leader','ally')";

/** `victim` feels it twice as hard; hearsay counts half. */
export function reactionTo(kind: Deed, how: "victim" | "witness" | "hearsay"): Shift {
  const factor = how === "victim" ? 2 : how === "witness" ? 1 : 0.5;
  const scaled = (value: number) =>
    Math.max(-MAX_SHIFT, Math.min(MAX_SHIFT, Math.trunc(value * factor) || Math.sign(value)));
  const { trust, affinity, fear } = REACTION[kind];
  return { trust: scaled(trust), affinity: scaled(affinity), fear: scaled(fear) };
}

/** Everyone who can see what the hero does now. Read before the act, which may empty the place. */
export const witnessesOf = (
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  actorId: string,
): string[] => {
  const fates = fatesOf(db, campaignId);
  return (
    db
      .prepare(
        `SELECT presence.npc_id id FROM campaign_npc_presence_v43 presence
        JOIN campaign_actor_locations_v28 actor ON actor.campaign_id=presence.campaign_id
          AND actor.session_id=presence.session_id AND actor.actor_id=?
        WHERE presence.campaign_id=? AND presence.session_id=? AND presence.state='present'
          AND (presence.location_id IS NULL OR presence.location_id=actor.location_id)
        ORDER BY presence.npc_id LIMIT ?`,
      )
      .all(actorId, campaignId, sessionId, MAX_LISTENERS) as { id: string }[]
  ).flatMap(({ id }) => (isOutCold(fates.get(id)) ? [] : [id]));
};

const factionsOf = (db: DatabaseDriver.Database, campaignId: string, npcId: string): string[] =>
  (
    db
      .prepare(
        `SELECT faction_id id FROM campaign_npc_faction_memberships_v28
        WHERE campaign_id=? AND npc_id=? AND membership_role IN ${SHARING_ROLES} ORDER BY faction_id`,
      )
      .all(campaignId, npcId) as { id: string }[]
  ).map((row) => row.id);

const reputationOf = (db: DatabaseDriver.Database, campaignId: string, factionId: string, actorId: string): number =>
  (
    db
      .prepare(
        `SELECT coalesce(sum(delta),0) total FROM (
          SELECT delta FROM campaign_reputation_ledger_v28 WHERE campaign_id=? AND faction_id=? AND actor_id=?
          UNION ALL SELECT delta FROM campaign_faction_reputation_v32 WHERE campaign_id=? AND faction_id=? AND actor_id=?)`,
      )
      .get(campaignId, factionId, actorId, campaignId, factionId, actorId) as { total: number }
  ).total;

const relationshipOf = (db: DatabaseDriver.Database, campaignId: string, npcId: string, actorId: string) =>
  (db
    .prepare("SELECT trust,fear FROM campaign_npc_relationships_v32 WHERE campaign_id=? AND npc_id=? AND actor_id=?")
    .get(campaignId, npcId, actorId) as { trust: number; fear: number } | undefined) ?? { trust: 0, fear: 0 };

/** How somebody takes a hero: their own trust, moved by what their faction thinks when it feels strongly. */
export function regardFor(db: DatabaseDriver.Database, campaignId: string, npcId: string, actorId: string): number {
  const pulls = factionsOf(db, campaignId, npcId).map((id) => reputationOf(db, campaignId, id, actorId));
  const pull = pulls.sort((a, b) => Math.abs(b) - Math.abs(a))[0] ?? 0;
  return relationshipOf(db, campaignId, npcId, actorId).trust + Math.max(-FACTION_PULL, Math.min(FACTION_PULL, pull));
}

/** In an autonomous campaign, why nobody keeping this shop will trade with the hero; null when they will. */
export function refusalToDeal(
  db: DatabaseDriver.Database,
  campaignId: string,
  shopId: string,
  actorId: string,
): string | null {
  if (!isAutonomousCampaign(db, campaignId)) return null;
  const keepers = db
    .prepare("SELECT npc_id id FROM campaign_npc_shop_bindings_v57 WHERE campaign_id=? AND shop_id=?")
    .all(campaignId, shopId) as { id: string }[];
  return keepers.length > 0 &&
    keepers.every((keeper) => regardFor(db, campaignId, keeper.id, actorId) <= REFUSES_DEALINGS)
    ? "the shopkeeper refuses to deal with this character"
    : null;
}

export type Attitude = "hostile" | "distrustful" | "friendly" | "devoted" | "neutral";
export interface NpcOpinion {
  attitude: Attitude;
  afraid: boolean;
  /** The hero's deeds this person saw or heard of, newest first. */
  remembers: string[];
}

/** How somebody takes a hero, without what they remember. */
export function attitudeOf(
  db: DatabaseDriver.Database,
  campaignId: string,
  npcId: string,
  actorId: string,
): { attitude: Attitude; afraid: boolean } {
  const regard = regardFor(db, campaignId, npcId, actorId);
  const attitude: Attitude =
    regard <= -50
      ? "hostile"
      : regard <= REFUSES_DEALINGS
        ? "distrustful"
        : regard >= 60
          ? "devoted"
          : regard >= 20
            ? "friendly"
            : "neutral";
  return { attitude, afraid: relationshipOf(db, campaignId, npcId, actorId).fear >= 20 };
}

/** What one person thinks of a hero, in words; null when there is nothing to say. */
export function opinionOf(
  db: DatabaseDriver.Database,
  campaignId: string,
  npcId: string,
  actorId: string,
): NpcOpinion | null {
  const { attitude, afraid } = attitudeOf(db, campaignId, npcId, actorId);
  const remembers = db
    .prepare(
      `SELECT DISTINCT observation.text FROM agent_observations observation
      JOIN world_effect_commands command ON command.command_id=observation.source_command_id
        AND command.timeline_id=(SELECT active_timeline_id FROM campaigns WHERE id=observation.campaign_id)
      WHERE observation.campaign_id=? AND observation.agent_kind='npc' AND observation.agent_id=?
        AND json_extract(command.request_json,'$.deed.actorId')=?
        AND json_extract(command.request_json,'$.deed.kind') IS NOT NULL
      ORDER BY command.rowid DESC LIMIT 2`,
    )
    .all(campaignId, npcId, actorId) as { text: string }[];
  return attitude === "neutral" && !afraid && remembers.length === 0
    ? null
    : { attitude, afraid, remembers: remembers.map((row) => row.text) };
}

interface DeedScope {
  db: DatabaseDriver.Database;
  deps: { clock: Clock; ids: IdGenerator };
  campaignId: string;
  sessionId: string;
  commandId: string;
  /** Changes one person's attitude; `key` makes it happen once. */
  shiftAttitude(npcId: string, actorId: string, shift: Shift, key: string): void;
  shiftReputation(factionId: string, actorId: string, delta: number, reason: string, key: string): void;
}

const reactionKey = (commandId: string, id: string) => `deed:${commandId}:${id}`.slice(0, 128);
const reacted = (scope: DeedScope, commandId: string, id: string): boolean =>
  Boolean(
    scope.db
      .prepare("SELECT 1 FROM world_narrative_commands_v32 WHERE campaign_id=? AND idempotency_key=?")
      .get(scope.campaignId, reactionKey(commandId, id)),
  );

/** Members of a faction at war with the victim's shed no tears for them. */
function atWarWith(scope: DeedScope, factionId: string, victimFactions: readonly string[]): boolean {
  const hostile = scope.db.prepare(
    `SELECT 1 FROM campaign_faction_relations_v32 WHERE campaign_id=? AND relation='hostile'
    AND ((from_faction_id=? AND to_faction_id=?) OR (from_faction_id=? AND to_faction_id=?))`,
  );
  return victimFactions.some((victim) => hostile.get(scope.campaignId, factionId, victim, victim, factionId));
}

export const listed = (names: readonly string[]): string => {
  const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} others`] : names;
  return shown.length === 1 ? shown[0]! : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
};

const timelineOf = (scope: DeedScope) =>
  scope.db
    .prepare(
      `SELECT timeline.id,timeline.revision FROM campaigns campaign
      JOIN campaign_timelines timeline ON timeline.id=campaign.active_timeline_id WHERE campaign.id=?`,
    )
    .get(scope.campaignId) as { id: string; revision: number };

/** The deed as people retell it, with public names only. */
function storyOf(scope: DeedScope, deed: DeedInput, place: string | null, loot: string | null): string {
  const { db, campaignId } = scope;
  const open = (kind: "npc" | "location", id: string | null) => {
    const name = id ? publicNameOf(db, campaignId, kind, id) : null;
    return name && !name.hidden ? name.name : null;
  };
  const hero = publicNameOf(db, campaignId, "actor", deed.actorId)!.name;
  const victim = open("npc", deed.npcId);
  const where = open("location", place);
  const at = where ? ` at ${where}` : "";
  switch (deed.kind) {
    case "theft":
      return `${hero} stole ${loot ?? "from people"}${victim ? ` from ${victim}` : ""}${at}`;
    case "destruction":
      return where ? `${hero} wrecked ${where}` : `${hero} left wreckage behind`;
    case "violence":
      return `${hero} attacked ${victim ?? "someone"}${at}`;
    case "killing":
      return `${hero} killed ${victim ?? "someone"}${at}`;
    case "threat":
      return `${hero} threatened ${victim ?? "people"}${at}`;
    case "kindness":
      return `${hero} helped ${victim ?? "people"}${at}`;
    default:
      return `${hero} ${deed.text}`;
  }
}

/** Records a deed for everyone who saw it and returns the player-safe line about how they took it. */
export function witnessDeedInTransaction(
  scope: DeedScope,
  deed: DeedInput,
  context: {
    witnesses: readonly string[];
    locationId: string | null;
    /** What was taken, if anything. */
    loot: string | null;
    /** People whose feelings the same ruling already settled. */
    settled: ReadonlySet<string>;
  },
): { summary: string | null; npcIds: string[] } {
  const { db, campaignId } = scope;
  const { actorId, kind } = deed;
  // The dead tell nobody; a victim who lives is their own witness.
  const witnesses = context.witnesses.filter((id) => !(kind === "killing" && id === deed.npcId));
  if (witnesses.length === 0 || (kind === null && !deed.text)) return { summary: null, npcIds: [] };
  const timeline = timelineOf(scope);
  const observation = {
    campaignId,
    timelineId: timeline.id,
    sessionId: scope.sessionId,
    sourceCommandId: scope.commandId,
    observedRevision: timeline.revision,
    summary: storyOf(scope, deed, context.locationId, context.loot).slice(0, 500),
    sourceActorId: actorId,
    witnessNpcIds: witnesses,
  };
  propagateWitnessObservations(db, scope.deps, observation);
  if (kind === null) return { summary: null, npcIds: [] };
  propagateFactionWitnessObservations(db, scope.deps, observation);
  propagateTownGossipObservations(db, scope.deps, observation);

  const victimFactions = deed.npcId ? factionsOf(db, campaignId, deed.npcId) : [];
  const grim = kind === "violence" || kind === "killing";
  const indifferent = (factionId: string) => grim && atWarWith(scope, factionId, victimFactions);
  const moved: string[] = [];
  // Word of what befell the victim always gets back to their own people once anybody saw it.
  const factions = new Set(victimFactions);
  for (const npcId of witnesses) {
    const own = factionsOf(db, campaignId, npcId);
    for (const factionId of own) factions.add(factionId);
    if (npcId !== deed.npcId && own.some(indifferent)) continue;
    if (context.settled.has(npcId)) continue;
    if (kind === "kindness" && relationshipOf(db, campaignId, npcId, actorId).trust >= KINDNESS_CEILING) continue;
    scope.shiftAttitude(
      npcId,
      actorId,
      reactionTo(kind, npcId === deed.npcId ? "victim" : "witness"),
      reactionKey(scope.commandId, npcId),
    );
    moved.push(npcId);
  }
  const angered: string[] = [];
  for (const factionId of factions) {
    if (indifferent(factionId)) continue;
    const { trust } = reactionTo(kind, victimFactions.includes(factionId) ? "victim" : "witness");
    scope.shiftReputation(factionId, actorId, trust, observation.summary, reactionKey(scope.commandId, factionId));
    angered.push(factionId);
  }
  const names = (type: "npc" | "faction", ids: readonly string[]) =>
    ids.flatMap((id) => {
      const name = publicNameOf(db, campaignId, type, id);
      return name && !name.hidden ? [name.name] : [];
    });
  const hero = publicNameOf(db, campaignId, "actor", actorId)!.name;
  const people = names("npc", moved);
  const groups = names("faction", angered);
  const verdict = `${kind === "kindness" ? "more" : "less"} of ${hero}`;
  const lines = [
    ...(people.length ? [`${listed(people)} saw it and ${people.length === 1 ? "thinks" : "think"} ${verdict}`] : []),
    ...(groups.length ? [`${listed(groups)} will think ${verdict}`] : []),
  ];
  return { summary: lines.join("; ") || null, npcIds: moved };
}

/**
 * Word gets around as time passes. People standing where a hero now is have heard of recent deeds from
 * the town's gossip or from whoever moved in, and take them half as hard as if they had been there.
 */
export function spreadNewsInTransaction(
  scope: DeedScope,
): { summary: string | null; npcId: string; actorId: string }[] {
  const { db, campaignId, sessionId } = scope;
  if (!isAutonomousCampaign(db, campaignId)) return [];
  const timeline = timelineOf(scope);
  const news = db
    .prepare(
      `SELECT gossip.source_command_id id,gossip.text,gossip.observed_revision revision,
        json_extract(command.request_json,'$.deed.kind') kind,json_extract(command.request_json,'$.deed.actorId') actorId,
        json_extract(command.request_json,'$.deed.npcId') npcId
      FROM world_effect_commands command JOIN agent_observations gossip ON gossip.campaign_id=command.campaign_id
        AND gossip.source_command_id=command.command_id AND gossip.agent_kind='town'
      WHERE command.campaign_id=? AND command.timeline_id=? AND json_extract(command.request_json,'$.deed.kind') IS NOT NULL
      ORDER BY command.rowid DESC LIMIT ?`,
    )
    .all(campaignId, timeline.id, MAX_NEWS) as {
    id: string;
    text: string;
    revision: number;
    kind: Deed;
    actorId: string;
    npcId: string | null;
  }[];
  if (news.length === 0) return [];
  const listeners = db
    .prepare(
      `SELECT DISTINCT presence.npc_id id FROM campaign_npc_presence_v43 presence
      JOIN campaign_actor_locations_v28 actor ON actor.campaign_id=presence.campaign_id
        AND actor.session_id=presence.session_id AND actor.location_id=presence.location_id
      WHERE presence.campaign_id=? AND presence.session_id=? AND presence.state='present'
      ORDER BY presence.npc_id LIMIT ?`,
    )
    .all(campaignId, sessionId, MAX_LISTENERS) as { id: string }[];
  const knows = db.prepare(
    `SELECT MIN(hop_count) hop FROM agent_observations
    WHERE campaign_id=? AND agent_kind='npc' AND agent_id=? AND source_command_id=?`,
  );
  const observations = createAgentObservationRepository(db, scope.deps);
  const heard: { summary: string | null; npcId: string; actorId: string }[] = [];
  const fates = fatesOf(db, campaignId);
  for (const { id: npcId } of listeners.filter(({ id }) => !isOutCold(fates.get(id))))
    for (const item of news) {
      const { hop } = knows.get(campaignId, npcId, item.id) as { hop: number | null };
      // Whoever was there made up their mind on the spot.
      if (hop === 0 || reacted(scope, item.id, npcId)) continue;
      if (hop === null) {
        if (!gossipSampleIncluded(npcId, item.id)) continue;
        observations.record({
          campaignId,
          timelineId: timeline.id,
          agentKind: "npc",
          agentId: npcId,
          sourceCommandId: item.id,
          observedRevision: item.revision,
          channel: "told",
          relayerAgentId: TOWN_GOSSIP_AGENT_ID,
          hopCount: 1,
          text: item.text,
          authority: "rumor",
        });
      }
      if (item.kind === "kindness" && relationshipOf(db, campaignId, npcId, item.actorId).trust >= KINDNESS_CEILING)
        continue;
      const grim = item.kind === "violence" || item.kind === "killing";
      const victims = item.npcId && grim ? factionsOf(db, campaignId, item.npcId) : [];
      if (factionsOf(db, campaignId, npcId).some((factionId) => atWarWith(scope, factionId, victims))) continue;
      scope.shiftAttitude(npcId, item.actorId, reactionTo(item.kind, "hearsay"), reactionKey(item.id, npcId));
      const npc = publicNameOf(db, campaignId, "npc", npcId);
      heard.push({
        npcId,
        actorId: item.actorId,
        summary: npc && !npc.hidden ? `${npc.name} has heard that ${item.text}` : null,
      });
    }
  return heard;
}

/** The hero who first raised a hand against somebody, if one did; a killing is laid at their door. */
export function attackerOf(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  npcId: string,
): string | null {
  const row = db
    .prepare(
      `SELECT json_extract(request_json,'$.deed.actorId') id FROM world_effect_commands
      WHERE campaign_id=? AND session_id=? AND json_extract(request_json,'$.deed.kind')='violence'
        AND json_extract(request_json,'$.deed.npcId')=?
        AND timeline_id=(SELECT active_timeline_id FROM campaigns WHERE id=campaign_id) ORDER BY rowid DESC LIMIT 1`,
    )
    .get(campaignId, sessionId, npcId) as { id: string } | undefined;
  return row?.id ?? null;
}
