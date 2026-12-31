import { changeKindOf } from "./changeKinds.js";
import type DatabaseDriver from "better-sqlite3";
import type {
  ChangeKind,
  ActorCondition,
  WorldEffect,
  WorldStateProjection,
  WorldSubjectKind,
} from "@velvet/contracts";
import { isAutonomousCampaign } from "../encounter/enemyTactics.js";
import { WorldAuthorizationError } from "../world/worldErrors.js";
import {
  applyWorldEffectsInTransaction,
  isMember,
  type ApplyWorldEffectsResult,
  type WorldStateDependencies,
} from "./worldEffects.js";
import { actorConditions } from "./actorCondition.js";
import { actorHealth, actorPurse } from "./actorPurse.js";
import { companionsOf } from "./partyTravel.js";
import { followersOf } from "./partyFollowers.js";
import { keepsakesOf } from "./loot.js";
import { aimsOf, backgroundOf, tiesOf, type HeroAim, type HeroTies } from "./heroGoals.js";
import { opinionOf, type NpcOpinion } from "./deeds.js";
import { openClues, type OpenClue } from "./clues.js";
import { dueChoice, type EarlierChoice } from "./earlierChoices.js";
import { duePlan, isPlanFact, planBriefs, planningMaterial, type PlanBrief, type PlanningMaterial } from "./plans.js";
import { fatesOf, fateWords, isFateFact } from "./fates.js";
import { isFightGoalFact } from "./fightGoals.js";
import { dueWant, isCompanionFact } from "./companions.js";
import { isLawFact, lawScene, type LawScene } from "./law.js";
import { captorScene, isDefeatFact, type CaptorScene } from "./defeat.js";
import { publicNameOf } from "./worldStateNames.js";
import { sleepers } from "./nightWorld.js";

type Named = { id: string; name: string };
/** Identified entities the resolver may name in effects. Server-side only; never a player projection. */
export interface AttemptContext {
  currentLocation: Named | null;
  presentNpcs: (Named & { towardCharacter?: NpcOpinion; asleep?: true; state?: string })[];
  /** Other heroes standing with the acting character. */
  companions: Named[];
  /** NPCs here who joined the party and travel along; also listed as present. */
  followers: Named[];
  /** GM-only NPCs who are here: never part of anything a player may read. */
  hiddenPresentNpcs: (Named & { state?: string })[];
  reachableLocations: (Named & { routeId: string })[];
  actor: {
    id: string;
    name: string;
    items: (Named & { quantity: number })[];
    health: { current: number; max: number } | null;
    money: { amount: number; currency: string } | null;
    conditions: ActorCondition[];
    /** Who the hero is: the goal, ideal, bond and flaw on their page. */
    background: HeroTies["background"];
    /** Lasting aims the player has taken on. */
    aims: HeroAim[];
  };
  /** Somebody of the law who stands before the character and waits for an answer. */
  law?: LawScene;
  /** Captivity, or things taken, that this character can do something about here. */
  captor?: CaptorScene;
  activeClocks: (Named & { filled: number; segments: number; visibility: string })[];
}
export interface AttemptNarrationReceipt {
  summary: string;
  ruling: "automatic" | "check";
  check: {
    ability: string;
    skill: string | null;
    difficulty: string;
    dc: number;
    total: number;
    /** `partial` is a narrow success that cost something. */
    outcome: "success" | "partial" | "failure";
  } | null;
  /** Player-safe summaries of committed effects. */
  effects: string[];
  /** Kinds of the committed effects that have a player-safe summary. */
  effectKinds: WorldEffect["kind"][];
  /** What each line of `effects` is about, in the same order. */
  lineKinds?: ChangeKind[];
  occurredAt: string;
}
export type AttemptPublicReceipt = Omit<AttemptNarrationReceipt, "effectKinds" | "lineKinds">;

/** Something a player must not learn from a ruling, and the subject it belongs to. */
export interface AttemptSecret {
  text: string;
  /** `name` matches whole words; `verbatim` matches the exact wording anywhere. */
  match: "name" | "verbatim";
  subject: { kind: WorldSubjectKind; id: string } | null;
}
/** Shorter GM-only fact values are ordinary words that would match innocent prose. */
const MIN_SECRET_VALUE_LENGTH = 12;

/** What the world does of its own accord around one turn. */
export interface WorldMoves {
  plans: PlanBrief[];
  duePlanId: string | null;
  choice: EarlierChoice | null;
}

export interface AttemptRepository {
  /** Server-side only: hidden NPC and location names, GM-only clock names and fact values. */
  getAttemptSecrets(principalId: string, turnId: string): AttemptSecret[];
  getActorWorldState(principalId: string, campaignId: string, sessionId: string, actorId: string): WorldStateProjection;
  getAttemptContext(principalId: string, turnId: string): AttemptContext | null;
  /** Server-side only: clues still to be found in the room of this turn, missed ones first. */
  getOpenClues(principalId: string, turnId: string): OpenClue[];
  /** Server-side only: what others are up to, and the earlier choice and the plan whose time has come. */
  getWorldMoves(principalId: string, turnId: string): WorldMoves;
  /** Server-side only: what is needed to think up new plans for the people of this campaign. */
  getPlanningMaterial(principalId: string, campaignId: string, sessionId: string): PlanningMaterial | null;
  /**
   * Applies fact.set effects only where no active fact exists; an existing fact is never superseded. One person and
   * one place may be introduced along with them, and the hero may be moved to where the narration took them.
   */
  recordMinorFacts(
    principalId: string,
    input: {
      campaignId: string;
      sessionId: string;
      turnId: string;
      actorId?: string;
      effects: readonly WorldEffect[];
    },
  ): ApplyWorldEffectsResult | null;
  /** What these people think of a hero, for whoever voices them; empty in an assisted campaign. */
  getNpcOpinions(
    principalId: string,
    campaignId: string,
    actorId: string,
    npcs: readonly { npcId: string; name: string }[],
  ): ({ name: string } & NpcOpinion)[];
  /** What a hero cares about and works toward, for whoever tells their story; null in an assisted campaign. */
  getHeroTies(principalId: string, campaignId: string, actorId: string): HeroTies | null;
  getAttemptNarrationReceipt(
    principalId: string,
    campaignId: string,
    commandId: string,
  ): AttemptNarrationReceipt | null;
  getAttemptPublicReceipt(principalId: string, campaignId: string, commandId: string): AttemptPublicReceipt | null;
}

export function createAttemptRepository(
  db: DatabaseDriver.Database,
  deps: WorldStateDependencies,
  guard: () => void,
  getWorldStateForPrompt: (
    principalId: string,
    campaignId: string,
    sessionId: string,
    audience: "player",
    focus: { locationId: string | null; actorId: string | null },
  ) => WorldStateProjection,
): AttemptRepository {
  const locationOf = (campaignId: string, sessionId: string, actorId: string) =>
    (
      db
        .prepare(
          "SELECT location_id id FROM campaign_actor_locations_v28 WHERE campaign_id=? AND session_id=? AND actor_id=?",
        )
        .get(campaignId, sessionId, actorId) as { id: string } | undefined
    )?.id ?? null;
  const name = (campaignId: string, kind: WorldSubjectKind, id: string) =>
    publicNameOf(db, campaignId, kind, id)?.name ?? "unknown";

  function getAttemptNarrationReceipt(
    principalId: string,
    campaignId: string,
    commandId: string,
  ): AttemptNarrationReceipt | null {
    guard();
    const row = db
      .prepare(
        `SELECT result_json json,committed_at at FROM turn_attempt_executions
        WHERE campaign_id=? AND command_id=? AND state='committed'`,
      )
      .get(campaignId, commandId) as { json: string; at: string } | undefined;
    if (!row) return null;
    if (!isMember(db, principalId, campaignId)) throw new WorldAuthorizationError("campaign membership is required");
    const stored = JSON.parse(row.json) as {
      result: Pick<AttemptNarrationReceipt, "summary" | "ruling" | "check"> & { night?: string; noted?: string };
      applied: ApplyWorldEffectsResult["applied"];
      rejected?: ApplyWorldEffectsResult["rejected"];
    };
    const visible = stored.applied.filter((entry) => entry.summary !== null);
    // A refused change the player should know about, so nothing narrates it as done.
    const refused = (stored.rejected ?? []).flatMap((entry) => (entry.playerNotice ? [entry.playerNotice] : []));
    return {
      summary: stored.result.summary,
      ruling: stored.result.ruling,
      check: stored.result.check,
      effects: [
        ...(stored.result.night ? [stored.result.night] : []),
        ...(stored.result.noted ? [stored.result.noted] : []),
        ...visible.map((entry) => entry.summary!),
        ...refused,
      ],
      effectKinds: visible.map((entry) => entry.effect.kind),
      lineKinds: [
        ...(stored.result.night ? ["time" as const] : []),
        ...visible.map((entry) => changeKindOf(entry.effect)),
        ...refused.map(() => "world" as const),
      ],
      occurredAt: row.at,
    };
  }

  return {
    getActorWorldState(principalId, campaignId, sessionId, actorId) {
      guard();
      return getWorldStateForPrompt(principalId, campaignId, sessionId, "player", {
        actorId,
        locationId: locationOf(campaignId, sessionId, actorId),
      });
    },
    getAttemptContext(principalId, turnId) {
      guard();
      const turn = db
        .prepare("SELECT campaign_id campaignId,session_id sessionId,actor_id actorId FROM adventure_turns WHERE id=?")
        .get(turnId) as { campaignId: string; sessionId: string; actorId: string } | undefined;
      if (!turn || !isMember(db, principalId, turn.campaignId)) return null;
      const { campaignId, sessionId, actorId } = turn;
      const locationId = locationOf(campaignId, sessionId, actorId);
      const present = db
        .prepare(
          `SELECT npc_id id FROM campaign_npc_presence_v43 WHERE campaign_id=? AND session_id=? AND state='present'
          AND location_id=? ORDER BY npc_id LIMIT 24`,
        )
        .all(campaignId, sessionId, locationId) as { id: string }[];
      const routes = db
        .prepare(
          `SELECT connection_id routeId,to_location_id id FROM campaign_location_connections_v28
          WHERE campaign_id=? AND from_location_id=? AND visibility<>'gm' ORDER BY connection_id LIMIT 24`,
        )
        .all(campaignId, locationId) as { routeId: string; id: string }[];
      const items = db
        .prepare(
          `SELECT entry_id id,quantity FROM rpg_inventory_entries_v25 WHERE campaign_id=? AND actor_id=?
          ORDER BY entry_id LIMIT 60`,
        )
        .all(campaignId, actorId) as { id: string; quantity: number }[];
      const purse = actorPurse(db, campaignId, actorId);
      const here = present.map(({ id }) => ({ id, ...publicNameOf(db, campaignId, "npc", id)! }));
      const following = new Set(followersOf(db, campaignId).map((follower) => follower.id));
      const fates = fatesOf(db, campaignId);
      const npcs = (hidden: boolean) =>
        here
          .filter((npc) => npc.hidden === hidden)
          .map((npc) => ({
            id: npc.id,
            name: npc.name,
            // Out cold, a captive, or at the heroes' mercy.
            ...(fates.has(npc.id) ? { state: fateWords(fates.get(npc.id)!) } : {}),
          }));
      const sleeping = sleepers(
        db,
        campaignId,
        sessionId,
        here.map((npc) => npc.id),
      );
      const law = lawScene(db, campaignId, sessionId, actorId);
      const captor = captorScene(db, campaignId, sessionId, actorId);
      return {
        ...(law ? { law } : {}),
        ...(captor ? { captor } : {}),
        currentLocation: locationId ? { id: locationId, name: name(campaignId, "location", locationId) } : null,
        presentNpcs: npcs(false).map((npc) => {
          const opinion = opinionOf(db, campaignId, npc.id, actorId);
          return {
            ...npc,
            ...(opinion ? { towardCharacter: opinion } : {}),
            ...(sleeping.has(npc.id) ? { asleep: true as const } : {}),
          };
        }),
        companions: companionsOf(db, campaignId, sessionId, actorId),
        followers: npcs(false).filter((npc) => following.has(npc.id)),
        hiddenPresentNpcs: npcs(true),
        reachableLocations: routes.flatMap(({ id, routeId }) => {
          const place = publicNameOf(db, campaignId, "location", id);
          return place && !place.hidden ? [{ id, routeId, name: place.name }] : [];
        }),
        actor: {
          id: actorId,
          name: name(campaignId, "actor", actorId),
          items: [
            ...items.map(({ id, quantity }) => ({ id, quantity, name: name(campaignId, "item", id) })),
            ...keepsakesOf(db, campaignId, actorId).map(({ id, quantity, label }) => ({ id, quantity, name: label })),
          ],
          health: actorHealth(db, campaignId, actorId),
          money: purse ? { amount: purse.balance, currency: purse.currency } : null,
          conditions: actorConditions(db, campaignId, actorId),
          background: backgroundOf(db, campaignId, actorId),
          aims: aimsOf(db, campaignId, actorId),
        },
        activeClocks: db
          .prepare(
            `SELECT clock_id id,name,filled,segments,visibility FROM world_clocks
            WHERE campaign_id=? AND status='active' ORDER BY rowid DESC LIMIT 12`,
          )
          .all(campaignId) as AttemptContext["activeClocks"],
      };
    },
    getOpenClues(principalId, turnId) {
      guard();
      const turn = db
        .prepare("SELECT campaign_id campaignId,session_id sessionId,actor_id actorId FROM adventure_turns WHERE id=?")
        .get(turnId) as { campaignId: string; sessionId: string; actorId: string } | undefined;
      if (!turn || !isMember(db, principalId, turn.campaignId)) return [];
      const { campaignId, sessionId, actorId } = turn;
      return openClues(db, campaignId, sessionId, locationOf(campaignId, sessionId, actorId));
    },
    getWorldMoves(principalId, turnId) {
      guard();
      const turn = db
        .prepare("SELECT campaign_id campaignId,session_id sessionId,actor_id actorId FROM adventure_turns WHERE id=?")
        .get(turnId) as { campaignId: string; sessionId: string; actorId: string } | undefined;
      if (!turn || !isMember(db, principalId, turn.campaignId)) return { plans: [], duePlanId: null, choice: null };
      const { campaignId, sessionId, actorId } = turn;
      return {
        plans: planBriefs(db, campaignId),
        duePlanId: duePlan(db, campaignId, sessionId)?.planId ?? null,
        // A companion's wish waits for a quiet moment, and comes back the same way.
        choice: dueChoice(db, campaignId, sessionId) ?? dueWant(db, campaignId, sessionId, actorId),
      };
    },
    getPlanningMaterial(principalId, campaignId, sessionId) {
      guard();
      return isMember(db, principalId, campaignId) && isAutonomousCampaign(db, campaignId)
        ? planningMaterial(db, campaignId, sessionId)
        : null;
    },
    getNpcOpinions(principalId, campaignId, actorId, npcs) {
      guard();
      if (!isMember(db, principalId, campaignId) || !isAutonomousCampaign(db, campaignId)) return [];
      return npcs.flatMap(({ npcId, name }) => {
        const opinion = opinionOf(db, campaignId, npcId, actorId);
        return opinion ? [{ name, ...opinion }] : [];
      });
    },
    getHeroTies(principalId, campaignId, actorId) {
      guard();
      return isMember(db, principalId, campaignId) ? tiesOf(db, campaignId, actorId) : null;
    },
    getAttemptSecrets(principalId, turnId) {
      guard();
      const turn = db
        .prepare("SELECT campaign_id campaignId,session_id sessionId,actor_id actorId FROM adventure_turns WHERE id=?")
        .get(turnId) as { campaignId: string; sessionId: string; actorId: string } | undefined;
      if (!turn || !isMember(db, principalId, turn.campaignId)) return [];
      const { campaignId } = turn;
      // The place the actor stands in is already in front of the player.
      const here = locationOf(campaignId, turn.sessionId, turn.actorId);
      const hiddenNames = (kind: "npc" | "location", sql: string) =>
        (db.prepare(sql).all(campaignId) as { id: string }[]).flatMap(({ id }): AttemptSecret[] => {
          const entity = publicNameOf(db, campaignId, kind, id);
          return entity?.hidden && !(kind === "location" && id === here)
            ? [{ text: entity.name, match: "name", subject: { kind, id } }]
            : [];
        });
      const clocks = db
        .prepare("SELECT name FROM world_clocks WHERE campaign_id=? AND visibility='gm' AND status='active'")
        .all(campaignId) as { name: string }[];
      const facts = db
        .prepare(
          `SELECT value_text value,subject_kind kind,subject_id id,predicate FROM world_facts
          WHERE campaign_id=? AND visibility='gm' AND superseded_at IS NULL`,
        )
        .all(campaignId) as { value: string; kind: WorldSubjectKind; id: string; predicate: string }[];
      return [
        ...hiddenNames("npc", "SELECT npc_id id FROM campaign_npcs_v28 WHERE campaign_id=?"),
        ...hiddenNames("location", "SELECT location_id id FROM campaign_locations_v28 WHERE campaign_id=?"),
        ...clocks.map((clock): AttemptSecret => ({ text: clock.name, match: "name", subject: null })),
        ...facts
          .filter(
            (fact) =>
              fact.value.trim().length >= MIN_SECRET_VALUE_LENGTH &&
              !isPlanFact({ subjectKind: fact.kind, predicate: fact.predicate }) &&
              !isFateFact({ subjectKind: fact.kind, predicate: fact.predicate }) &&
              !isLawFact({ subjectKind: fact.kind, predicate: fact.predicate }) &&
              !isFightGoalFact({ subjectKind: fact.kind, predicate: fact.predicate }) &&
              !isDefeatFact({ subjectKind: fact.kind, predicate: fact.predicate }) &&
              !isCompanionFact({ subjectKind: fact.kind, predicate: fact.predicate }),
          )
          .map((fact): AttemptSecret => ({
            text: fact.value,
            match: "verbatim",
            subject: { kind: fact.kind, id: fact.id },
          })),
      ];
    },
    recordMinorFacts(principalId, input) {
      guard();
      return db
        .transaction(() => {
          const key = `reconcile:${input.turnId}`;
          if (
            db
              .prepare("SELECT 1 FROM world_effect_commands WHERE campaign_id=? AND idempotency_key=?")
              .get(input.campaignId, key)
          )
            return null;
          const known = db.prepare(
            `SELECT 1 FROM world_facts WHERE campaign_id=? AND subject_kind=? AND subject_id=? AND predicate=?
            AND superseded_at IS NULL`,
          );
          const seen = new Set<string>();
          // A journey the prose made comes on top of the details.
          const journey = input.actorId ? input.effects.filter((effect) => effect.kind === "party.travel") : [];
          const details = input.effects.filter((effect) => effect.kind !== "party.travel");
          const kept = details.slice(0, 4).filter((effect) => {
            if (effect.kind === "npc.introduce" || effect.kind === "place.introduce") {
              if (!input.actorId || seen.has(effect.kind)) return false;
              seen.add(effect.kind);
              return true;
            }
            if (effect.kind !== "fact.set") return false;
            const identity = `${effect.subjectKind}\0${effect.subjectId}\0${effect.predicate}`;
            if (seen.has(identity)) return false;
            seen.add(identity);
            return !known.get(input.campaignId, effect.subjectKind, effect.subjectId, effect.predicate);
          });
          const effects = [...journey.slice(0, 1), ...kept];
          if (effects.length === 0) return null;
          return applyWorldEffectsInTransaction(db, deps, principalId, {
            campaignId: input.campaignId,
            sessionId: input.sessionId,
            actorId: input.actorId ?? null,
            origin: "reconcile",
            sourceId: input.turnId,
            idempotencyKey: key,
            effects,
          });
        })
        .immediate();
    },
    getAttemptNarrationReceipt,
    getAttemptPublicReceipt(principalId, campaignId, commandId) {
      const receipt = getAttemptNarrationReceipt(principalId, campaignId, commandId);
      if (!receipt) return null;
      const { effectKinds: _kinds, lineKinds: _lines, ...visible } = receipt;
      return visible;
    },
  };
}
