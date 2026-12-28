/**
 * What a hero is about: the ties written on their character, and the aims their player has taken on in play.
 * An aim is an ordinary public quest whose id says whose it is, so the journal, the objectives list and
 * rewinding already know it. The game master proposes the steps; the server stores them and pays for them.
 */
import { createHash } from "node:crypto";
import type DatabaseDriver from "better-sqlite3";
import { isAutonomousCampaign } from "../encounter/enemyTactics.js";
import { createCharacterProgressionRepository } from "../characterProgressionRepo.js";
import { createQuestDomainRepository } from "../quest/questDomainRepo.js";
import { createStoryRepository } from "../storyRepo.js";
import { AIM_QUEST_PREFIX } from "../quest/questReadRepo.js";
import type { WorldDependencies } from "../world/worldWriteRepo.js";
import { publicNameOf } from "./worldStateNames.js";
import { foldName } from "../foldName.js";

/** A hero who chases everything is chasing nothing. */
export const MAX_AIMS = 3;
/** Experience per hero level for a step won with a roll, and on top of it when that step was the last. */
export const STEP_XP = 25;
export const AIM_XP = 50;

/** Every aim of one hero has an id that starts like this. */
const ownedBy = (campaignId: string, actorId: string) =>
  `${AIM_QUEST_PREFIX}${createHash("sha256").update(`${campaignId}\0${actorId}`).digest("hex").slice(0, 32)}:`;

export interface HeroAim {
  id: string;
  title: string;
  steps: { id: string; text: string; done: boolean }[];
}
export interface HeroTies {
  /** From the character's own page; only what the player filled in. */
  background: { goal?: string; ideal?: string; bond?: string; flaw?: string };
  aims: { title: string; steps: { text: string; done: boolean }[] }[];
}

/** The aims a hero is still working toward, oldest first. */
export function aimsOf(db: DatabaseDriver.Database, campaignId: string, actorId: string): HeroAim[] {
  const owner = ownedBy(campaignId, actorId);
  const quests = db
    .prepare(
      `SELECT id,title FROM quests WHERE campaign_id=? AND substr(id,1,?)=? AND status='active' ORDER BY created_at,rowid`,
    )
    .all(campaignId, owner.length, owner) as { id: string; title: string }[];
  const steps = db.prepare(
    `SELECT objective.objective_id id,objective.description text,progress.progress>=objective.target_progress done
    FROM quest_objectives_v33 objective JOIN quest_objective_progress_v33 progress USING(campaign_id,quest_id,objective_id)
    WHERE objective.campaign_id=? AND objective.quest_id=? ORDER BY objective.sort_order`,
  );
  return quests.map((quest) => ({
    ...quest,
    steps: (steps.all(campaignId, quest.id) as { id: string; text: string; done: number }[]).map((step) => ({
      ...step,
      done: Boolean(step.done),
    })),
  }));
}

/** The character page's goal, ideal, bond and flaw, without the ones left empty. */
export function backgroundOf(db: DatabaseDriver.Database, campaignId: string, actorId: string): HeroTies["background"] {
  const row = db
    .prepare(
      `SELECT profile.goal,profile.ideal,profile.bond,profile.flaw FROM campaign_actors actor
      JOIN campaign_characters hero ON hero.id=actor.campaign_character_id
      JOIN character_profiles profile ON profile.character_id=hero.character_id
      WHERE actor.campaign_id=? AND actor.id=?`,
    )
    .get(campaignId, actorId) as Required<HeroTies["background"]> | undefined;
  return Object.fromEntries(Object.entries(row ?? {}).filter(([, text]) => text)) as HeroTies["background"];
}

/** Both of the above for a storyteller, without ids. Null when assisted, or when there is nothing to tell. */
export function tiesOf(db: DatabaseDriver.Database, campaignId: string, actorId: string): HeroTies | null {
  if (!isAutonomousCampaign(db, campaignId)) return null;
  const background = backgroundOf(db, campaignId, actorId);
  const aims = aimsOf(db, campaignId, actorId).map((aim) => ({
    title: aim.title,
    steps: aim.steps.map(({ text, done }) => ({ text, done })),
  }));
  return aims.length || Object.keys(background).length ? { background, aims } : null;
}

export interface GoalScope {
  db: DatabaseDriver.Database;
  deps: WorldDependencies;
  campaignId: string;
  actorId: string;
  /** Campaign authority the quest records are written with. */
  gm: string;
  at: string;
  newId(): string;
  reject(reason: string, playerNotice?: string): never;
}

const quests = (scope: GoalScope) =>
  createQuestDomainRepository(scope.db, { clock: scope.deps.clock, ids: scope.deps.ids, guard: () => {} });
/** Every quest command states the revision it saw and a key of its own. */
const envelope = (scope: GoalScope) => ({
  expectedRevision:
    (
      scope.db.prepare("SELECT revision FROM quest_domain_revisions_v33 WHERE campaign_id=?").get(scope.campaignId) as
        { revision: number } | undefined
    )?.revision ?? 0,
  idempotencyKey: `aim:${scope.newId()}`,
});
const aimOf = (scope: GoalScope, goalId: string): HeroAim =>
  aimsOf(scope.db, scope.campaignId, scope.actorId).find((aim) => aim.id === goalId) ??
  scope.reject("the character has no such aim");

/** Quests hang off a storyline: the campaign's first active one, or a bare one of the hero's when it has none. */
function storylineFor(scope: GoalScope, hero: string): string {
  const { db, campaignId } = scope;
  const first = db
    .prepare(
      "SELECT id FROM quest_storylines WHERE campaign_id=? AND status='active' ORDER BY created_at,rowid LIMIT 1",
    )
    .get(campaignId) as { id: string } | undefined;
  if (first) return first.id;
  const storylineId = scope.newId();
  const revision = db
    .prepare("SELECT revision FROM story_campaign_revisions_v34 WHERE campaign_id=?")
    .get(campaignId) as { revision: number } | undefined;
  createStoryRepository(db, { clock: scope.deps.clock, ids: scope.deps.ids }).createCampaignStorylineGraph(
    scope.gm,
    campaignId,
    {
      storyline: {
        storylineId,
        title: `${hero}'s own aims`.slice(0, 200),
        summary: "What the hero set out to do.",
        nodes: [],
        edges: [],
        plotPoints: [],
        clues: [],
      },
      expectedRevision: revision?.revision ?? 0,
      idempotencyKey: `aim:${scope.newId()}`,
    },
  );
  return storylineId;
}

export function takeOnAim(scope: GoalScope, hero: string, title: string, steps: readonly string[]): string {
  const { db, campaignId, actorId } = scope;
  const current = aimsOf(db, campaignId, actorId);
  if (current.some((aim) => foldName(aim.title) === foldName(title)))
    scope.reject("the character already has that aim");
  if (current.length >= MAX_AIMS)
    scope.reject(
      "the character has enough aims",
      `${hero} is already working toward ${current.length} aims. Give one up to take on "${title}"`,
    );
  const storylineId = storylineFor(scope, hero);
  const questId = `${ownedBy(campaignId, actorId)}${createHash("sha256").update(scope.newId()).digest("hex").slice(0, 32)}`;
  const wanted = steps.filter(
    (step, index) => steps.findIndex((other) => foldName(other) === foldName(step)) === index,
  );
  quests(scope).createCampaignQuest(scope.gm, campaignId, {
    quest: {
      questId,
      storylineId,
      title,
      description: `An aim ${hero} set for themselves.`,
      visibility: "public",
      objectives: wanted.map((description) => ({
        objectiveId: scope.newId(),
        description,
        targetProgress: 1,
        dependencyObjectiveIds: [],
        visibility: "public",
      })),
      rewards: [],
      journalText: `${hero} takes on an aim: ${title}.`,
    },
    ...envelope(scope),
  });
  quests(scope).executeQuestCommand(scope.gm, questId, { kind: "accept", ...envelope(scope) });
  return `${hero} takes on an aim: ${title}. Steps: ${wanted.join("; ")}`;
}

/** Marks a step done. Only a step won with a roll earns experience, and one ruling earns it once. */
export function reachStep(scope: GoalScope, hero: string, goalId: string, stepId: string, earns: boolean): string {
  const aim = aimOf(scope, goalId);
  const step = aim.steps.find((value) => value.id === stepId) ?? scope.reject("the aim has no such step");
  if (step.done) scope.reject("that step is already done");
  quests(scope).executeQuestCommand(scope.gm, goalId, {
    kind: "advance-objective",
    objectiveId: stepId,
    ...envelope(scope),
  });
  const last = aim.steps.every((value) => value.done || value.id === stepId);
  const told = last
    ? `${hero} achieves an aim: ${aim.title}`
    : `${hero} takes a step toward "${aim.title}": ${step.text}`;
  const earned = earns ? grantXp(scope, aim.title, last) : null;
  return earned ? `${told}. ${earned}` : told;
}

export function giveUpAim(scope: GoalScope, hero: string, goalId: string): string {
  const aim = aimOf(scope, goalId);
  quests(scope).executeQuestCommand(scope.gm, goalId, { kind: "abandon", ...envelope(scope) });
  return `${hero} gives up an aim: ${aim.title}`;
}

/** Null where the campaign levels by milestone or the character does not level at all. */
function grantXp(scope: GoalScope, title: string, last: boolean): string | null {
  const character = scope.db
    .prepare(
      `SELECT progression.campaign_character_id id,progression.revision,progression.level,progression.total_xp total
      FROM campaign_actors actor JOIN character_progression_v23 progression
        ON progression.campaign_character_id=actor.campaign_character_id
      JOIN rpg_progression_profiles_v23 profile ON profile.profile_id=progression.profile_id AND profile.mode='xp'
      WHERE actor.campaign_id=? AND actor.id=?`,
    )
    .get(scope.campaignId, scope.actorId) as { id: string; revision: number; level: number; total: number } | undefined;
  if (!character) return null;
  const amount = character.level * (last ? STEP_XP + AIM_XP : STEP_XP);
  createCharacterProgressionRepository(scope.db, scope.deps, () => {}).grantCharacterXp(scope.gm, character.id, {
    amount,
    reason: `${last ? "Achieved" : "Progress toward"}: ${title}`.slice(0, 500),
    expectedRevision: character.revision,
    idempotencyKey: `aim-xp:${scope.newId()}`,
  });
  return `+${amount} experience (${character.total + amount} in all)`;
}

/** Every hero's ties, for the Director; empty in an assisted campaign. */
export function heroesTies(db: DatabaseDriver.Database, campaignId: string): (HeroTies & { name: string })[] {
  const heroes = db
    .prepare("SELECT id FROM campaign_actors WHERE campaign_id=? ORDER BY id LIMIT 6")
    .all(campaignId) as {
    id: string;
  }[];
  return heroes.flatMap(({ id }) => {
    const ties = tiesOf(db, campaignId, id);
    const name = publicNameOf(db, campaignId, "actor", id)?.name;
    return ties && name ? [{ name, ...ties }] : [];
  });
}
