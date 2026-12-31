/**
 * How a finished story went, turn by turn: where each hero was, how they fared, what hour it was and how a fight
 * stood. None of it is stored for this purpose. It is worked out from the records of what happened (journeys, hours
 * that passed, wounds, the moves of a fight), so old stories have it too, and a rewound stretch is not in it.
 */
import type DatabaseDriver from "better-sqlite3";
import type { StoryReplay, StoryReplayFight, StoryReplayTurn } from "@velvet/contracts";
import { combatantsOf, npcBehindCombatant } from "../autopilotReadRepo.js";
import { timelineLineage } from "../campaign/timelineLineage.js";
import { isAutonomousCampaign } from "../encounter/enemyTactics.js";
import { actorHealth } from "./actorPurse.js";
import { timeOfDay } from "./dayNight.js";
import { isComeback } from "./earlierChoices.js";
import { aimsOf } from "./heroGoals.js";
import { locationOfActor } from "./partyTravel.js";
import { placeLook } from "./placeLook.js";
import { controlsActor, elapsedMinutes, isGm, isMember } from "./worldEffects.js";
import { publicNameOf } from "./worldStateNames.js";

type Db = DatabaseDriver.Database;
/** A turn as the viewer has read it. */
export interface ToldTurn {
  turnId: string;
  actorId: string;
  /** Everything that was said and told in it, searched for the names of known people. */
  text: string;
}
/** What the records add to each told turn, in the same order. */
export interface StoryRecord extends Omit<StoryReplay, "turns" | "cut"> {
  turns: (Pick<StoryReplayTurn, "hero" | "major" | "people" | "time" | "heroes" | "fight"> & { turnId: string })[];
}

type Health = { current: number; max: number };
/** Something that is so from this moment on. */
interface Since<T> {
  at: string;
  value: T;
}
/** What held at a moment; `before` is what held until the first record. */
function heldAt<T>(records: readonly Since<T>[], at: string, before: T): T {
  let value = before;
  for (const record of records) {
    if (record.at > at) break;
    value = record.value;
  }
  return value;
}

/** Whether something recorded at this moment still happened, after every rewind. */
function rememberedMoments(db: Db, campaignId: string): (at: string) => boolean {
  const born = db.prepare("SELECT created_at at FROM campaign_timelines WHERE id=?");
  const segments = (JSON.parse(timelineLineage(db, campaignId)) as { timelineId: string; at: string | null }[]).map(
    ({ timelineId, at }, index, all) => ({
      from: index === all.length - 1 ? "" : ((born.get(timelineId) as { at: string } | undefined)?.at ?? ""),
      until: at,
    }),
  );
  return (at) => segments.some(({ from, until }) => at >= from && (until === null || at <= until));
}

const TERRAIN: Record<string, string> = {
  floor: ".",
  wall: "#",
  door: "d",
  water: "w",
  rubble: "r",
  sand: "s",
  grass: "g",
  stone: "t",
};

/** Null when the viewer neither plays a hero in this room nor runs the game. */
export function storyRecord(
  db: Db,
  principalId: string,
  campaignId: string,
  sessionId: string,
  told: readonly ToldTurn[],
): StoryRecord | null {
  if (!isMember(db, principalId, campaignId)) return null;
  const heroes = db
    .prepare(
      `SELECT actor.id actorId,persona.name name FROM campaign_sessions room
      JOIN session_characters participant ON participant.session_id=room.session_id
      JOIN campaign_characters character ON character.campaign_id=room.campaign_id
        AND character.character_id=participant.character_id
      JOIN campaign_actors actor ON actor.campaign_id=character.campaign_id AND actor.campaign_character_id=character.id
      JOIN characters persona ON persona.id=participant.character_id
      WHERE room.campaign_id=? AND room.session_id=? ORDER BY participant.position LIMIT 12`,
    )
    .all(campaignId, sessionId) as { actorId: string; name: string }[];
  // Whoever runs the game sees every turn, but not what no hero has seen: the file is for others to read too.
  const own = heroes.filter(
    ({ actorId }) => isGm(db, principalId, campaignId) || controlsActor(db, principalId, campaignId, actorId),
  );
  if (!own.length) return null;
  const autonomous = isAutonomousCampaign(db, campaignId);
  const remembered = rememberedMoments(db, campaignId);
  const kept = <T extends { at: string }>(rows: unknown[]) => (rows as T[]).filter((row) => remembered(row.at));

  // Places
  const journeys = kept<{ at: string; actorId: string; start: string | null; end: string }>(
    db
      .prepare(
        `SELECT command.created_at at,COALESCE(party.actor_id,command.actor_id) actorId,road.from_location_id start,
          json_extract(event.event_json,'$.destinationLocationId') end
        FROM world_events_v28 event
        JOIN world_commands_v28 command ON command.campaign_id=event.campaign_id AND command.session_id=event.session_id
          AND command.command_id=event.command_id
        LEFT JOIN world_travel_party_members_v28 party ON party.campaign_id=command.campaign_id
          AND party.session_id=command.session_id AND party.command_id=command.command_id
        LEFT JOIN campaign_location_connections_v28 road ON road.campaign_id=command.campaign_id
          AND road.connection_id=json_extract(command.canonical_request_json,'$.locationConnectionId')
        WHERE event.campaign_id=? AND event.session_id=? AND event.event_type='travelled' ORDER BY event.rowid`,
      )
      .all(campaignId, sessionId),
  );
  const placed = kept<{ at: string; actorId: string; end: string | null }>(
    db
      .prepare(
        `SELECT command.created_at at,command.actor_id actorId,
          COALESCE(json_extract(command.canonical_request_json,'$.locationId'),
            json_extract(event.event_json,'$.locationId')) end
        FROM world_events_v28 event
        JOIN world_commands_v28 command ON command.campaign_id=event.campaign_id AND command.session_id=event.session_id
          AND command.command_id=event.command_id
        WHERE event.campaign_id=? AND event.session_id=? AND event.event_type='actor_location_set' ORDER BY event.rowid`,
      )
      .all(campaignId, sessionId),
  );
  const seenBy = new Set<string>();
  const whereabouts = new Map(
    heroes.map(({ actorId }) => {
      const moves: Since<string | null>[] = [
        ...journeys.filter((move) => move.actorId === actorId).map(({ at, end }) => ({ at, value: end })),
        ...placed.filter((move) => move.actorId === actorId && move.end).map(({ at, end }) => ({ at, value: end })),
      ].sort((a, b) => a.at.localeCompare(b.at));
      const now = locationOfActor(db, campaignId, sessionId, actorId);
      const before = moves.length ? (journeys.find((move) => move.actorId === actorId)?.start ?? null) : now;
      if (own.some((hero) => hero.actorId === actorId))
        for (const id of [before, now, ...moves.map((move) => move.value)]) if (id) seenBy.add(id);
      return [actorId, { moves, before }] as const;
    }),
  );
  const placeAt = (actorId: string, at: string): string | null => {
    const { moves, before } = whereabouts.get(actorId)!;
    return heldAt(moves, at, before);
  };
  const places: StoryReplay["places"] = [];
  const known = new Map<string, number | null>();
  const placeNumber = (id: string | null): number | null => {
    if (id === null) return null;
    if (!known.has(id)) {
      const name = publicNameOf(db, campaignId, "location", id);
      const words = db
        .prepare("SELECT public_description about FROM campaign_locations_v28 WHERE campaign_id=? AND location_id=?")
        .get(campaignId, id) as { about: string } | undefined;
      // Of a place none of the viewer's heroes has been to, only the name is known.
      const about = seenBy.has(id) ? (words?.about.trim() ?? "") : "";
      known.set(id, name && !name.hidden ? places.length : null);
      if (name && !name.hidden)
        places.push({ name: name.name, look: placeLook(name.name, about), description: about || null });
    }
    return known.get(id)!;
  };

  // Hours, counted back from now, so that the latest are right whatever an old record left out
  const hours = kept<{ at: string; minutes: number }>(
    db
      .prepare(
        `SELECT command.created_at at,elapsed.elapsed_minutes minutes FROM world_travel_elapsed_v60 elapsed
          JOIN world_commands_v28 command USING(campaign_id,session_id,command_id)
          WHERE elapsed.campaign_id=@campaignId AND elapsed.session_id=@sessionId
        UNION ALL
        SELECT rest.occurred_at,CASE rest.rest_kind WHEN 'long' THEN 480 ELSE 60 END FROM rpg_rest_receipts_v25 rest
          WHERE rest.campaign_id=@campaignId AND rest.actor_id IN (SELECT value FROM json_each(@heroes))
        UNION ALL
        SELECT receipt.occurred_at,receipt.minutes FROM dm_world_time_receipts receipt JOIN dm_runs run USING(run_id)
          WHERE run.campaign_id=@campaignId AND run.session_id=@sessionId
        UNION ALL
        SELECT command.occurred_at,json_extract(applied.value,'$.effect.minutes') FROM world_effect_commands command,
          json_each(command.result_json,'$.applied') applied
          WHERE command.campaign_id=@campaignId AND command.session_id=@sessionId
            AND json_extract(applied.value,'$.effect.kind')='time.advance'
            -- "Night falls" carries the same effect again.
            AND json_extract(applied.value,'$.summary') GLOB '[0-9]*'
        ORDER BY 1 DESC`,
      )
      .all({ campaignId, sessionId, heroes: JSON.stringify(heroes.map((hero) => hero.actorId)) }),
  );
  const now = elapsedMinutes(db, campaignId, sessionId);
  const minutesAt = (at: string) =>
    Math.max(
      0,
      hours.reduce((left, passed) => (passed.at > at ? left - passed.minutes : left), now),
    );

  // Health: every command on a hero's resources tells what it left, and so does every blow of a fight
  const fared = new Map(
    heroes.map(({ actorId }) => {
      const now = actorHealth(db, campaignId, actorId);
      const records = kept<{ at: string; current: number; max: number | null }>(
        db
          .prepare(
            `SELECT receipt.occurred_at at,json_extract(resource.value,'$.current') current,
              json_extract(resource.value,'$.max') max FROM rpg_m15_receipts_v25 receipt,
              json_each(receipt.canonical_result_json,'$.resources') resource
            WHERE receipt.campaign_id=@campaignId AND receipt.actor_id=@actorId
              AND 'health' IN (json_extract(resource.value,'$.name'),json_extract(resource.value,'$.resourceId'),
                json_extract(resource.value,'$.resourceName'))
            UNION ALL
            SELECT event.occurred_at,json_extract(event.event_json,'$.hitPoints'),fighter.maximum_hit_points
            FROM combatant fighter JOIN combat_events_v27 event ON event.encounter_id=fighter.encounter_id
              AND event.event_type='combatant_state_changed'
              AND json_extract(event.event_json,'$.combatantId')=fighter.combatant_id
            WHERE fighter.campaign_id=@campaignId AND fighter.actor_id=@actorId ORDER BY 1`,
          )
          .all({ campaignId, actorId }),
      ).flatMap(({ at, current, max }): Since<Health>[] =>
        typeof current === "number" ? [{ at, value: { current, max: max ?? now?.max ?? current } }] : [],
      );
      // Nobody records the start: heroes set out unhurt.
      return [actorId, { records, before: now && records.length ? { current: now.max, max: now.max } : now, now }];
    }),
  );
  const healthAt = (actorId: string, at: string, last: boolean): Health | null => {
    const { records, before, now } = fared.get(actorId)!;
    return last ? now : heldAt(records, at, before);
  };

  const fights = fightsOf(db, campaignId, sessionId, own, heroes, remembered);
  const settled = db.prepare(
    "SELECT created_at start,updated_at end FROM adventure_turns WHERE campaign_id=? AND id=?",
  );
  const attempt = db.prepare(
    `SELECT json_extract(applied.value,'$.effect') effect FROM turn_attempt_executions attempt,
      json_each(attempt.result_json,'$.applied') applied
    WHERE attempt.campaign_id=? AND attempt.turn_id=? AND attempt.state='committed'
      AND json_extract(applied.value,'$.summary') IS NOT NULL`,
  );
  const people = knownPeople(db, campaignId);

  const turns = told.flatMap((turn, index): StoryRecord["turns"] => {
    const hero = heroes.findIndex(({ actorId }) => actorId === turn.actorId);
    const span = settled.get(campaignId, turn.turnId) as { start: string; end: string } | undefined;
    if (hero < 0 || !span) return [];
    const last = index === told.length - 1;
    const effects = (attempt.all(campaignId, turn.turnId) as { effect: string }[]).map(
      ({ effect }) => JSON.parse(effect) as Record<string, unknown>,
    );
    const beside = (actorId: string) => {
      const place = placeAt(actorId, span.end);
      return place !== null && place === placeAt(turn.actorId, span.end);
    };
    return [
      {
        turnId: turn.turnId,
        hero,
        major: effects.some(
          (effect) =>
            effect.visibility !== "gm" &&
            (effect.significance === "major" ||
              effect.kind === "entity.status" ||
              (effect.kind === "fact.set" && isComeback(String(effect.predicate)))),
        ),
        people: people.flatMap(({ name, said }) => (said.test(turn.text) ? [name] : [])).slice(0, 12),
        time: autonomous ? timeOfDay(minutesAt(span.end)) : null,
        heroes: heroes.map(({ actorId }) => ({
          place: placeNumber(placeAt(actorId, span.end)),
          health: healthAt(actorId, span.end, last),
        })),
        fight: fights.at(turn.actorId, beside, span.start, span.end, (actorId) => healthAt(actorId, span.end, last)),
      },
    ];
  });
  const shown = new Set(turns.flatMap((turn) => (turn.fight ? [turn.fight.id] : [])));
  return {
    title: publicNameOf(db, campaignId, "campaign", campaignId)?.name ?? "A story",
    heroes,
    places,
    maps: fights.maps.filter((map) => shown.has(map.fight)),
    turns,
    aims: autonomous
      ? own
          .flatMap(({ actorId, name }) =>
            aimsOf(db, campaignId, actorId).map((aim) => ({
              hero: name,
              title: aim.title,
              open: aim.steps
                .filter((step) => !step.done)
                .slice(0, 8)
                .map((step) => step.text),
            })),
          )
          .slice(0, 12)
      : [],
  };
}

/** Everybody whose name players may know, with a way to find them in a text. */
function knownPeople(db: Db, campaignId: string): { name: string; said: RegExp }[] {
  const ids = db
    .prepare("SELECT npc_id id FROM campaign_npcs_v28 WHERE campaign_id=? ORDER BY public_name LIMIT 400")
    .all(campaignId) as { id: string }[];
  return ids.flatMap(({ id }) => {
    const known = publicNameOf(db, campaignId, "npc", id);
    if (!known || known.hidden) return [];
    const exact = known.name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    return [{ name: known.name, said: new RegExp(`(?<![\\p{L}\\p{N}])${exact}(?![\\p{L}\\p{N}])`, "iu") }];
  });
}

const OUT_WORDS: Record<string, string> = {
  dead: "dead",
  defeated: "down",
  unconscious: "down",
  stable: "down",
  fled: "gone",
  escaped: "gone",
  surrendered: "gave up",
};
const fares = ({ current, max }: Health): string =>
  current >= max ? "unhurt" : current * 2 > max ? "hurt" : "badly hurt";

function fightsOf(
  db: Db,
  campaignId: string,
  sessionId: string,
  own: readonly { actorId: string }[],
  heroes: readonly { actorId: string }[],
  remembered: (at: string) => boolean,
) {
  const maps: StoryReplay["maps"] = [];
  const rows = db
    .prepare(
      `SELECT encounter_id id,status FROM encounter WHERE campaign_id=? AND session_id=? AND status<>'preparing'
      ORDER BY rowid`,
    )
    .all(campaignId, sessionId) as { id: string; status: string }[];
  const fights = rows.flatMap(({ id, status }, number) => {
    const events = (
      db
        .prepare(
          `SELECT occurred_at at,event_json json FROM combat_events_v27 WHERE encounter_id=?
          ORDER BY resulting_revision,rowid`,
        )
        .all(id) as { at: string; json: string }[]
    )
      .filter(({ at }) => remembered(at))
      .map(({ at, json }) => ({
        at,
        ...(JSON.parse(json) as { kind: string; combatantId?: string; hitPoints?: number; status?: string }),
      }));
    if (!events.length) return [];
    const fighters = combatantsOf(db, id).map((fighter) => {
      const npc = fighter.actorId ? null : npcBehindCombatant(db, campaignId, fighter.combatantId);
      return { ...fighter, hidden: npc ? (publicNameOf(db, campaignId, "npc", npc)?.hidden ?? true) : false };
    });
    const map = db
      .prepare(
        `SELECT map_id id,width,height,tiles_json tiles FROM tactical_maps_v58
        WHERE campaign_id=? AND session_id=? AND encounter_id=? ORDER BY map_revision DESC LIMIT 1`,
      )
      .get(campaignId, sessionId, id) as { id: string; width: number; height: number; tiles: string } | undefined;
    const seen = new Set(
      map
        ? (
            db
              .prepare(
                `SELECT DISTINCT x||','||y square FROM tactical_map_exploration_v58
                WHERE map_id=? AND actor_id IN (SELECT value FROM json_each(?))`,
              )
              .all(map.id, JSON.stringify(own.map((hero) => hero.actorId))) as { square: string }[]
          ).map(({ square }) => square)
        : [],
    );
    if (map && seen.size) {
      const rows = Array.from({ length: map.height }, () => Array.from({ length: map.width }, () => " "));
      for (const { position, terrain } of JSON.parse(map.tiles) as {
        position: { x: number; y: number };
        terrain: string;
      }[])
        if (seen.has(`${position.x},${position.y}`)) rows[position.y]![position.x] = TERRAIN[terrain] ?? ".";
      maps.push({ fight: number, rows: rows.map((row) => row.join("")) });
    }
    const tokens = new Map(
      (map
        ? (db
            .prepare(
              `SELECT COALESCE(token.combatant_id,fighter.combatant_id) id,token.x,token.y,token.hidden
              FROM tactical_map_tokens_v58 token LEFT JOIN combatant fighter ON fighter.actor_id=token.actor_id
                AND fighter.encounter_id=? WHERE token.map_id=?`,
            )
            .all(id, map.id) as { id: string; x: number; y: number; hidden: number }[])
        : []
      ).map((token) => [token.id, token]),
    );
    const steps = (
      db
        .prepare(
          `SELECT combatant_id id,occurred_at at,from_x fromX,from_y fromY,to_x x,to_y y
          FROM combat_movement_transitions_v63 WHERE encounter_id=? ORDER BY occurred_at,rowid`,
        )
        .all(id) as { id: string; at: string; fromX: number; fromY: number; x: number; y: number }[]
    ).filter(({ at }) => remembered(at));
    return [{ number, events, fighters, tokens, steps, seen, ended: status !== "active" }];
  });
  type Fight = (typeof fights)[number];

  function stood(fight: Fight, at: string, health: (actorId: string) => Health | null): StoryReplayFight {
    const past = fight.events.filter((event) => event.at <= at);
    const order = fight.fighters.map((fighter) => fighter.combatantId);
    let round = 1;
    let turn = -1;
    for (const event of past) {
      if (event.kind !== "turn_advanced" && event.kind !== "initiative_resolved") continue;
      const next = order.indexOf(event.combatantId ?? "");
      if (event.kind === "turn_advanced" && next <= turn) round += 1;
      turn = next;
    }
    const whole = past.length === fight.events.length;
    return {
      id: fight.number,
      round,
      over: past.some((event) => event.kind === "encounter_completed") || (whole && fight.ended),
      units: fight.fighters.flatMap((fighter) => {
        const token = fight.tokens.get(fighter.combatantId);
        // Somebody players know nothing of is not even counted.
        if (fighter.hidden || token?.hidden) return [];
        const hero = heroes.findIndex((value) => value.actorId === fighter.actorId);
        const latest = past.filter((event) => event.combatantId === fighter.combatantId && event.status).at(-1);
        const moves = fight.steps.filter((step) => step.id === fighter.combatantId);
        const step = moves.filter((move) => move.at <= at).at(-1);
        // Shoves leave no step behind, so at the end the token itself is right.
        const [x, y] =
          whole && token
            ? [token.x, token.y]
            : step
              ? [step.x, step.y]
              : moves[0]
                ? [moves[0].fromX, moves[0].fromY]
                : token
                  ? [token.x, token.y]
                  : [-1, -1];
        const status = latest?.status ?? "active";
        const out = status !== "active";
        const fit = (hero >= 0 && fighter.actorId ? health(fighter.actorId) : null) ?? {
          current: latest?.hitPoints ?? fighter.maximumHitPoints,
          max: fighter.maximumHitPoints,
        };
        return [
          {
            name: fighter.name,
            hero: hero < 0 ? null : hero,
            foe: fighter.team === "enemies",
            state: out ? (OUT_WORDS[status] ?? "down") : fares(fit),
            out,
            at: fight.seen.has(`${x},${y}`) ? ([x, y] as [number, number]) : null,
          },
        ];
      }),
    };
  }

  return {
    maps,
    /** The fight this turn belongs to: its hero fights, or stands where another hero does. */
    at(
      actorId: string,
      beside: (actorId: string) => boolean,
      start: string,
      end: string,
      health: (actorId: string) => Health | null,
    ): StoryReplayFight | null {
      const fight = fights
        .filter(
          ({ events, fighters }) =>
            events[0]!.at <= end &&
            events.at(-1)!.at >= start &&
            fighters.some(({ actorId: one }) => one !== null && (one === actorId || beside(one))),
        )
        .at(-1);
      return fight ? stood(fight, end, health) : null;
    },
  };
}
