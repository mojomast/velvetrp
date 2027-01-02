/**
 * Everything the play screen shows beside the story, for one hero, read in one go. It only reads, and it names
 * nobody and nowhere that players have not been told of. It is read every few seconds by each player, so it asks
 * only about the people and places of one room.
 */
import type DatabaseDriver from "better-sqlite3";
import type { CompanionCard, TableView } from "@velvet/contracts";
import { activeEncounterOf, controllerOf, isPlayableAlly, npcBehindCombatant } from "../autopilotReadRepo.js";
import { conditionsFor } from "../encounter/combatConditionRuntime.js";
import { isAutonomousCampaign } from "../encounter/enemyTactics.js";
import { holdsWeapon, isDisarmed } from "../encounter/stunts.js";
import { ACTOR_CONDITIONS, actorConditions } from "./actorCondition.js";
import { actorHealth, actorPurse } from "./actorPurse.js";
import { companionCards } from "./companions.js";
import { elapsedMinutes, controlsActor, isGm, isMember } from "./worldEffects.js";
import { timeOfDay } from "./dayNight.js";
import { captorScene } from "./defeat.js";
import { attitudeOf } from "./deeds.js";
import { fatesOf, isHelpless, isOutCold, type Fate } from "./fates.js";
import { fightGoalOf, goalProgress, STEPS_NEEDED, type GoalState } from "./fightGoals.js";
import { aimsOf } from "./heroGoals.js";
import { lawScene, wantedOf } from "./law.js";
import { sleepers } from "./nightWorld.js";
import { followersOf } from "./partyFollowers.js";
import { locationOfActor } from "./partyTravel.js";
import { placeLook } from "./placeLook.js";
import { fightIdeasFor, ideasFor } from "./tableIdeas.js";
import { publicNameOf } from "./worldStateNames.js";

type Person = TableView["here"][number];
type Combatant = NonNullable<ReturnType<typeof activeEncounterOf>>["combatants"][number];

const MAX_HERE = 12;
const MAX_PARTY = 12;
const ABOUT_CHARS = 80;
const UNFINISHED = "'declared','proposed','awaiting-confirmation','mechanics-committed','narrating'";
const CONDITION_WORDS: Record<string, string> = {
  prone: "on the ground",
  restrained: "held fast",
  grappled: "held",
  blinded: "cannot see",
  frightened: "shaken",
  stunned: "stunned",
  incapacitated: "reeling",
  unconscious: "out cold",
  paralyzed: "unable to move",
  poisoned: "poisoned",
  charmed: "charmed",
  deafened: "cannot hear",
};

/** One short clause of a public description. */
export function shortAbout(description: string): string | null {
  const sentence = description
    .replace(/\s+/gu, " ")
    .trim()
    .split(/(?<=[.!?])\s/u)[0]!;
  const whole = sentence.replace(/[.!?]+$/u, "");
  if (!whole) return null;
  if (whole.length <= ABOUT_CHARS) return whole;
  const clause = whole.split(/[;:]| - | — |, | who | which /u)[0]!;
  if (clause.length >= 20 && clause.length <= ABOUT_CHARS) return clause;
  return `${whole.slice(0, ABOUT_CHARS).replace(/\s+\S*$/u, "")}…`;
}

const visibleName = (db: DatabaseDriver.Database, campaignId: string, kind: "npc" | "location", id: string) => {
  const found = publicNameOf(db, campaignId, kind, id);
  return found && !found.hidden ? found.name : null;
};

/** What a fight does to somebody, in words. */
function fightStates(db: DatabaseDriver.Database, encounterId: string, round: number, fighter: Combatant): string[] {
  if (fighter.status !== "active") return fighter.status === "fled" ? [] : ["down"];
  return [
    ...[...conditionsFor(db, encounterId, fighter.combatantId, round)].flatMap((value) => CONDITION_WORDS[value] ?? []),
    ...(isDisarmed(db, encounterId, fighter.combatantId) ? ["disarmed"] : []),
  ];
}

const fateStates = (fate: Fate, actorId: string): string[] => [
  ...(isOutCold(fate) ? ["out cold"] : []),
  ...(fate.bound ? [fate.along === actorId ? "your captive" : "held captive"] : []),
  ...(isHelpless(fate) ? [] : ["gave up"]),
  ...(fate.along && !fate.bound ? ["coming along"] : []),
];

function goalView(goal: GoalState, round: number): NonNullable<TableView["fight"]>["goal"] {
  const gone = round - goal.since + (goal.kind === "hold" ? goal.steps : 0);
  const rounds = `round ${Math.min(goal.rounds, gone + 1)} of ${goal.rounds}`;
  const steps = Math.min(STEPS_NEEDED, goal.steps);
  const counted = `${steps} of ${STEPS_NEEDED} done`;
  const [progress, done, of] = {
    hold: [rounds, Math.max(0, Math.min(goal.rounds, gone)), goal.rounds],
    stop: [`${counted}, ${rounds}`, steps, STEPS_NEEDED],
    reach: [counted, steps, STEPS_NEEDED],
    protect: ["They must not go down", 0, 1],
    break: ["Without their leader the others give up", 0, 1],
  }[goal.kind!] as [string, number, number];
  // `goalProgress` is what the story says; the screen shows the goal and its count apart.
  return { text: goal.text || goalProgress(goal, round), progress, done, of };
}

/** Null when the viewer may not look through this hero's eyes, or the hero is not of this room. */
export function tableView(
  db: DatabaseDriver.Database,
  principalId: string,
  campaignId: string,
  sessionId: string,
  actorId: string,
  at: string,
): TableView | null {
  if (!isMember(db, principalId, campaignId)) return null;
  if (!isGm(db, principalId, campaignId) && !controlsActor(db, principalId, campaignId, actorId)) return null;
  const heroes = db
    .prepare(
      `SELECT actor.id id,persona.name name FROM campaign_sessions room
      JOIN session_characters participant ON participant.session_id=room.session_id
      JOIN campaign_characters character ON character.campaign_id=room.campaign_id
        AND character.character_id=participant.character_id
      JOIN campaign_actors actor ON actor.campaign_id=character.campaign_id AND actor.campaign_character_id=character.id
      JOIN characters persona ON persona.id=participant.character_id
      WHERE room.campaign_id=? AND room.session_id=? ORDER BY participant.position`,
    )
    .all(campaignId, sessionId) as { id: string; name: string }[];
  if (!heroes.some((hero) => hero.id === actorId)) return null;

  const autonomous = isAutonomousCampaign(db, campaignId);
  const here = locationOfActor(db, campaignId, sessionId, actorId);
  const place = here ? visibleName(db, campaignId, "location", here) : null;
  const description = place
    ? (
        db
          .prepare("SELECT public_description about FROM campaign_locations_v28 WHERE campaign_id=? AND location_id=?")
          .get(campaignId, here) as { about: string }
      ).about.trim()
    : "";

  // The fight is the viewer's business when their hero is in it or stands where another hero is fighting.
  const encounter = activeEncounterOf(db, campaignId, sessionId);
  const fighting =
    encounter &&
    encounter.combatants.some(
      (value) =>
        value.actorId === actorId ||
        (value.actorId !== null && here !== null && locationOfActor(db, campaignId, sessionId, value.actorId) === here),
    )
      ? encounter
      : null;
  const fighters = (fighting?.combatants ?? []).flatMap((value) =>
    value.kind === "enemy" ? [{ ...value, npcId: npcBehindCombatant(db, campaignId, value.combatantId) }] : [],
  );

  // People
  const present = db
    .prepare(
      `SELECT npc.npc_id id,npc.public_name name,json_extract(metadata.public_state_json,'$.description') about
      FROM campaign_npc_presence_v43 presence
      JOIN campaign_npcs_v28 npc ON npc.campaign_id=presence.campaign_id AND npc.npc_id=presence.npc_id
      LEFT JOIN campaign_npc_metadata_v32 metadata ON metadata.npc_id=npc.npc_id
      WHERE presence.campaign_id=? AND presence.session_id=? AND presence.state='present' AND presence.location_id IS ?
        AND NOT EXISTS(SELECT 1 FROM world_entity_status status WHERE status.campaign_id=presence.campaign_id
          AND status.entity_kind='npc' AND status.entity_id=presence.npc_id AND status.status<>'alive')
      ORDER BY npc.public_name,npc.npc_id LIMIT 40`,
    )
    .all(campaignId, sessionId, here) as { id: string; name: string; about: string | null }[];
  const fates = fatesOf(db, campaignId);
  const known = present.filter((npc) => visibleName(db, campaignId, "npc", npc.id) !== null);
  const sleeping = sleepers(
    db,
    campaignId,
    sessionId,
    known.map((npc) => npc.id),
  );
  const following = new Set(followersOf(db, campaignId).map((npc) => npc.id));
  const person = (npcId: string | null, name: string, about: string | null, fighter?: Combatant): Person => {
    const fate = npcId ? fates.get(npcId) : undefined;
    const felt = autonomous && npcId ? attitudeOf(db, campaignId, npcId, actorId) : null;
    const states = [
      ...(fate ? fateStates(fate, actorId) : []),
      ...(npcId && sleeping.has(npcId) ? ["asleep"] : []),
      ...(fighter && fighting ? fightStates(db, fighting.encounterId, fighting.round, fighter) : []),
    ];
    return {
      name,
      about: about ? shortAbout(about) : null,
      attitude:
        autonomous && fighter?.team === "enemies" && fighter.status === "active"
          ? "hostile"
          : (felt?.attitude ?? "neutral"),
      afraid: felt?.afraid ?? false,
      state: [...new Set(states)].slice(0, 4),
    };
  };
  const inFight = new Set<string>();
  const people: (Person & { fighter: boolean; follower: boolean })[] = [];
  for (const fighter of fighters) {
    if (fighter.status === "fled" || fighter.status === "dead") continue;
    const npc = fighter.npcId ? publicNameOf(db, campaignId, "npc", fighter.npcId) : null;
    if (fighter.npcId) inFight.add(fighter.npcId);
    if (npc?.hidden) continue;
    const about = known.find((value) => value.id === fighter.npcId)?.about ?? null;
    people.push({
      ...person(fighter.npcId, npc?.name ?? fighter.name, about, fighter),
      fighter: true,
      follower: false,
    });
  }
  for (const npc of known)
    if (!inFight.has(npc.id))
      people.push({ ...person(npc.id, npc.name, npc.about), fighter: false, follower: following.has(npc.id) });

  // Party
  const cards = autonomous ? companionCards(db, campaignId, sessionId, actorId) : [];
  const followerNames = new Set(
    followersOf(db, campaignId).flatMap(({ id, name }) => (visibleName(db, campaignId, "npc", id) ? [name] : [])),
  );
  const acting = new Set(
    (
      db
        .prepare(
          `SELECT DISTINCT actor_id id FROM adventure_turns WHERE campaign_id=? AND session_id=? AND mode='original'
          AND state IN (${UNFINISHED})`,
        )
        .all(campaignId, sessionId) as { id: string }[]
    ).map((row) => row.id),
  );
  const playedBefore = db.prepare("SELECT 1 FROM adventure_turns WHERE campaign_id=? AND session_id=? AND actor_id=?");
  const displayName = db.prepare("SELECT display_name name FROM principals WHERE id=?");
  const playedBy = (heroId: string): string | null => {
    const controller = controllerOf(db, campaignId, heroId);
    if (controller === null) return null;
    // A hero nobody has played yet, whom the server may move, is nobody's.
    if (
      heroId !== actorId &&
      !playedBefore.get(campaignId, sessionId, heroId) &&
      isPlayableAlly(db, campaignId, sessionId, heroId, actorId)
    )
      return null;
    return (displayName.get(controller) as { name: string } | undefined)?.name ?? null;
  };
  const party = heroes.slice(0, MAX_PARTY).map((hero): TableView["party"][number] => {
    const there = locationOfActor(db, campaignId, sessionId, hero.id);
    const health = actorHealth(db, campaignId, hero.id);
    const fighter = fighting?.combatants.find((value) => value.actorId === hero.id);
    const player = playedBy(hero.id);
    const card: CompanionCard | undefined =
      player === null ? cards.find((value) => value.name === hero.name && value.principles.length) : undefined;
    return {
      actorId: hero.id,
      name: hero.name,
      you: hero.id === actorId,
      playedBy: player,
      place: there ? visibleName(db, campaignId, "location", there) : null,
      health: health ? { current: health.current, max: health.max } : null,
      conditions: [
        ...new Set([
          ...actorConditions(db, campaignId, hero.id).map((value) => ACTOR_CONDITIONS[value].label),
          ...(fighter && fighting ? fightStates(db, fighting.encounterId, fighting.round, fighter) : []),
        ]),
      ].slice(0, 8),
      acting: acting.has(hero.id),
      companion: card ?? null,
    };
  });

  // Fight
  let fight: TableView["fight"] = null;
  const goal = fighting && autonomous ? fightGoalOf(db, campaignId, fighting.encounterId) : null;
  if (fighting) {
    const current = fighting.combatants.find((value) => value.combatantId === fighting.currentCombatantId);
    const behind =
      current?.kind === "enemy" ? fighters.find((value) => value.combatantId === current.combatantId) : null;
    const hidden = behind?.npcId ? visibleName(db, campaignId, "npc", behind.npcId) === null : false;
    fight = {
      round: fighting.round,
      turnOf: current && !hidden ? current.name : null,
      yourTurn: current?.actorId === actorId,
      goal: goal?.kind && goal.state === "open" ? goalView(goal, fighting.round) : null,
    };
  }

  const aims = autonomous ? aimsOf(db, campaignId, actorId) : [];
  return {
    scene: place ? { place, description: description || null, look: placeLook(place, description) } : null,
    time: autonomous ? timeOfDay(elapsedMinutes(db, campaignId, sessionId)) : null,
    here: people.slice(0, MAX_HERE).map(({ fighter: _fighter, follower: _follower, ...value }) => value),
    followers: cards.filter((card) => followerNames.has(card.name)).slice(0, 6),
    party,
    aims: aims.slice(0, 6).map((aim) => ({
      title: aim.title,
      steps: aim.steps.slice(0, 8).map(({ text, done }) => ({ text, done })),
    })),
    clocks: db
      .prepare(
        `SELECT name,filled,segments FROM world_clocks WHERE campaign_id=? AND status='active' AND visibility='public'
        ORDER BY updated_at DESC,rowid DESC LIMIT 6`,
      )
      .all(campaignId) as TableView["clocks"],
    wanted: wantedOf(db, campaignId, sessionId, actorId)
      .slice(0, 4)
      .map((entry) => ({ ...entry, currency: actorPurse(db, campaignId, actorId)?.currency ?? "gold" })),
    fight,
    played: Boolean(playedBefore.get(campaignId, sessionId, actorId)),
    ideas: !autonomous
      ? []
      : fighting
        ? fightIdeasFor({
            round: fighting.round,
            enemies: fighters.flatMap((value) =>
              value.team === "enemies" &&
              value.status === "active" &&
              (!value.npcId || visibleName(db, campaignId, "npc", value.npcId) !== null)
                ? [
                    {
                      name: value.name,
                      down: conditionsFor(db, fighting.encounterId, value.combatantId, fighting.round).has("prone"),
                      armed: holdsWeapon(db, fighting.encounterId, value.combatantId),
                    },
                  ]
                : [],
            ),
            goal: goal?.kind && goal.state === "open" ? { text: goal.text, kind: goal.kind } : null,
            badlyHurt: party.some(
              (hero) => hero.you && hero.health !== null && hero.health.current * 3 <= hero.health.max,
            ),
          })
        : ideasFor({
            turns: turnsPlayed(db, campaignId, sessionId),
            officer: lawScene(db, campaignId, sessionId, actorId)?.officers[0]?.name ?? null,
            held: captorScene(db, campaignId, sessionId, actorId) !== null,
            people: people
              .filter((value) => !value.follower)
              .map((value) => ({
                name: value.name,
                asleep: value.state.includes("asleep") || value.state.includes("out cold"),
                captive: value.state.includes("your captive") || value.state.includes("held captive"),
              })),
            companion: party.find((hero) => !hero.you && hero.place === place && place !== null)?.name ?? null,
            aim: aims.flatMap((aim) => aim.steps.filter((step) => !step.done).map((step) => step.text))[0] ?? null,
            clue: latestClue(db, campaignId),
            ways: here ? unseenWays(db, campaignId, sessionId, here) : [],
            place,
          }),
    at,
  };
}

const turnsPlayed = (db: DatabaseDriver.Database, campaignId: string, sessionId: string): number =>
  (
    db
      .prepare(
        `SELECT count(*) n FROM adventure_turns WHERE campaign_id=? AND session_id=? AND mode='original'
        AND state='completed'`,
      )
      .get(campaignId, sessionId) as { n: number }
  ).n;

const latestClue = (db: DatabaseDriver.Database, campaignId: string): string | null =>
  (
    db
      .prepare(
        `SELECT value_text value FROM world_facts WHERE campaign_id=? AND subject_kind='campaign'
        AND visibility='public' AND superseded_at IS NULL AND (predicate LIKE 'clue-%' OR predicate LIKE 'found-late-%')
        ORDER BY created_at DESC,rowid DESC LIMIT 1`,
      )
      .get(campaignId) as { value: string } | undefined
  )?.value ?? null;

/** Open ways from here to places players may know of and no hero has been to. */
function unseenWays(db: DatabaseDriver.Database, campaignId: string, sessionId: string, here: string): string[] {
  const rows = db
    .prepare(
      `SELECT DISTINCT route.to_location_id id FROM campaign_location_connections_v28 route
      WHERE route.campaign_id=? AND route.from_location_id=? AND route.visibility<>'gm' AND route.route_state='open'
        AND NOT EXISTS(SELECT 1 FROM campaign_location_discoveries_v28 seen WHERE seen.campaign_id=route.campaign_id
          AND seen.location_id=route.to_location_id)
        AND NOT EXISTS(SELECT 1 FROM campaign_actor_locations_v28 hero WHERE hero.campaign_id=route.campaign_id
          AND hero.session_id=? AND hero.location_id=route.to_location_id)
      ORDER BY route.to_location_id LIMIT 6`,
    )
    .all(campaignId, here, sessionId) as { id: string }[];
  return rows.flatMap(({ id }) => visibleName(db, campaignId, "location", id) ?? []);
}
