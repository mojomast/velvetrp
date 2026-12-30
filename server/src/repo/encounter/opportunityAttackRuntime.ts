import type DatabaseDriver from "better-sqlite3";
import { opportunityAttackReactionSchema, resourceIdSchema, type MapPoint } from "@velvet/contracts";
import type { IdGenerator, RandomNumberGenerator } from "../../runtime.js";
import { resolveCampaignRuleset } from "../../rulesets/campaignBinding.js";
import {
  DND_5E_UNARMED_STRIKE,
  planDnd5eAttackConditions,
  planDnd5eUnderwaterAttack,
  type ConditionId,
} from "../../rulesets/index.js";
import { pointKey } from "../../map/types.js";
import { activeCombatMapTiles, underwaterTerrain, underwaterDamageAdjustment } from "./combatEnvironment.js";
import { resolveSrdEquipment } from "../srdEquipmentRuntime.js";
import {
  absorbDamage,
  actionBlockingConditions,
  conditionsFor,
  interruptConcentrationAfterDamage,
  readActorExhaustion,
} from "./combatConditionRuntime.js";
import { adjustedCombatDamage, resolveCombatDamageAdjustment } from "./damageAdjustment.js";
import { consumeCombatMarker, hasCombatMarker } from "./combatMarkerRuntime.js";
import { conditionsWhenStruck, woundsHamperAttack } from "./storyWounds.js";
import { combatantArmorClass } from "./combatantArmorClass.js";
import { EncounterConflictError } from "./encounterErrors.js";
import { canonical, digest, recordStateEvent, sealReceipt } from "./actionExecution/shared.js";
import { knockedOut } from "./actionExecution/survival.js";
import { primaryAttackStep } from "./monsterTurnPlanner.js";
import {
  claimReactionBudget,
  selectReactionWindow,
  type ReactionCandidate,
  type ReactionEvent,
} from "./reaction/index.js";

export type OpportunityAttackDeps = { ids: IdGenerator; rng: RandomNumberGenerator };
export type ReactionAvailability = { combatantId: string; round: number; available: boolean; used: boolean };
const adjacent = (a: MapPoint, b: MapPoint) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= 1;
/** The innate `leaves-reach` reaction every combatant may take against an enemy. */
const OPPORTUNITY_ATTACK_TRIGGER = Object.freeze({
  event: "leaves-reach" as const,
  subject: "enemy" as const,
  maxDistanceFeet: 5,
});
const OPPORTUNITY_ATTACK_RESPONSE_ID = "opportunity-attack";

export function readReactionAvailability(
  db: DatabaseDriver.Database,
  encounterId: string,
  round: number,
): ReactionAvailability[] {
  return (
    db
      .prepare(
        `SELECT combatant.combatant_id,reaction.used FROM combatant LEFT JOIN combat_reaction_usage_v63 reaction
    ON reaction.encounter_id=combatant.encounter_id AND reaction.combatant_id=combatant.combatant_id AND reaction.round_number=? WHERE combatant.encounter_id=?
    AND combatant.status='active' ORDER BY combatant.combatant_id`,
      )
      .all(round, encounterId) as any[]
  ).map((row) => ({ combatantId: row.combatant_id, round, available: row.used !== 1, used: row.used === 1 }));
}

/**
 * Commits what the reactions did to the mover. Combatant state changes only under a combat command, so a
 * move made on the map, which has none, gets one for the revision it already advanced to.
 */
function recordWound(
  db: DatabaseDriver.Database,
  deps: OpportunityAttackDeps,
  input: Parameters<typeof resolveOpportunityAttacks>[2],
  mover: any,
  hitPointsBefore: number,
  reactions: readonly unknown[],
): void {
  const { encounterId, campaignId, occurredAt: at } = input;
  let command = input.command;
  if (!command) {
    const { revision } = db
      .prepare("SELECT revision FROM combat_mutation_revisions_v27 WHERE encounter_id=?")
      .get(encounterId) as { revision: number };
    command = { commandId: resourceIdSchema.parse(deps.ids.nextId()), revision };
    const movement = {
      combatantId: mover.combatant_id,
      from: input.from,
      to: input.to,
      reactions,
      fell: mover.status !== "active",
    };
    const request = canonical({ type: "map_move", transitionId: input.transitionId });
    db.prepare("INSERT INTO combat_commands_v27 VALUES(?,?,?,?,?,?,?,?,?,?)").run(
      encounterId,
      command.commandId,
      mover.actor_id,
      "resolve_action",
      `map-move:${input.transitionId}`.slice(0, 128),
      request,
      digest(JSON.parse(request)),
      revision - 1,
      revision,
      at,
    );
    sealReceipt(db, encounterId, command.commandId, revision, at, { campaignId, encounterId, movement });
  }
  recordStateEvent(
    db,
    deps,
    encounterId,
    mover.combatant_id,
    mover.hit_points,
    mover.status,
    at,
    command.commandId,
    command.revision,
  );
  const wounded = db
    .prepare(
      `UPDATE combatant SET hit_points=?,status=?,state_revision=state_revision+1,updated_at=?
      WHERE encounter_id=? AND combatant_id=? AND hit_points=?`,
    )
    .run(mover.hit_points, mover.status, at, encounterId, mover.combatant_id, hitPointsBefore);
  if (wounded.changes !== 1) throw new EncounterConflictError("opportunity attack target changed before commit");
  if (mover.actor_id)
    db.prepare(
      "UPDATE rpg_actor_resources SET current=? WHERE campaign_id=? AND actor_id=? AND name='health' AND current=?",
    ).run(mover.hit_points, campaignId, mover.actor_id, hitPointsBefore);
  interruptConcentrationAfterDamage(
    db,
    deps.ids,
    deps.rng,
    campaignId,
    encounterId,
    mover.combatant_id,
    hitPointsBefore - mover.hit_points,
    mover.status,
    at,
  );
}

/** Resolves automatic opportunity attacks. No client command can invoke this function. */
export function resolveOpportunityAttacks(
  db: DatabaseDriver.Database,
  deps: OpportunityAttackDeps,
  input: {
    encounterId: string;
    campaignId: string;
    round: number;
    movingCombatantId: string;
    from: MapPoint;
    to: MapPoint;
    transitionId: string;
    disengaged: boolean;
    occurredAt: string;
    /** The combat command this movement belongs to; a move on the map has none of its own. */
    command?: { commandId: string; revision: number };
  },
): unknown[] {
  if (input.disengaged || (input.from.x === input.to.x && input.from.y === input.to.y)) return [];
  const transition = db
    .prepare(
      `SELECT 1 FROM combat_movement_transitions_v63
    WHERE transition_id=? AND encounter_id=? AND combatant_id=? AND round_number=?
      AND from_x=? AND from_y=? AND to_x=? AND to_y=?`,
    )
    .get(
      input.transitionId,
      input.encounterId,
      input.movingCombatantId,
      input.round,
      input.from.x,
      input.from.y,
      input.to.x,
      input.to.y,
    );
  if (!transition) throw new EncounterConflictError("opportunity attack movement transition is unavailable");
  let binding: ReturnType<typeof resolveCampaignRuleset>;
  try {
    binding = resolveCampaignRuleset(db, input.campaignId);
  } catch {
    throw new EncounterConflictError("opportunity attack ruleset is unavailable");
  }
  if (binding.rulesetId !== "dnd-5e") return [];
  const mover = db
    .prepare("SELECT * FROM combatant WHERE encounter_id=? AND combatant_id=? AND status='active'")
    .get(input.encounterId, input.movingCombatantId) as any;
  if (!mover) throw new EncounterConflictError("opportunity attack mover is unavailable");
  const reactors = db
    .prepare(`SELECT * FROM combatant WHERE encounter_id=? AND status='active' AND team<>? ORDER BY combatant_id`)
    .all(input.encounterId, mover.team) as any[];
  const moverToken = db
    .prepare(
      "SELECT x,y FROM tactical_map_tokens_v58 WHERE combatant_id=? AND map_id=(SELECT map_id FROM tactical_maps_v58 WHERE encounter_id=? AND active=1)",
    )
    .get(input.movingCombatantId, input.encounterId) as { x: number; y: number } | undefined;
  // Tactical movement can exist without a combatant token (for example during
  // legacy map setup). In that case there is no authoritative reach proof, so
  // movement succeeds without advertising or resolving an opportunity attack.
  if (!moverToken) return [];
  const tiles = activeCombatMapTiles(db, input.encounterId);
  // The mover is attacked at the position it is leaving, before the token move commits.
  const moverTerrain = tiles?.get(pointKey(input.from))?.terrain ?? null;
  const reactorById = new Map<string, any>();
  const reactorImmersed = new Map<string, boolean>();
  const candidates: ReactionCandidate[] = [];
  for (const reactor of reactors) {
    const token = db
      .prepare(
        "SELECT x,y FROM tactical_map_tokens_v58 WHERE combatant_id=? AND map_id=(SELECT map_id FROM tactical_maps_v58 WHERE encounter_id=? AND active=1)",
      )
      .get(reactor.combatant_id, input.encounterId) as { x: number; y: number } | undefined;
    if (!token) return [];
    reactorImmersed.set(
      reactor.combatant_id,
      underwaterTerrain(tiles?.get(pointKey({ x: token.x, y: token.y }))?.terrain),
    );
    const before = input.from,
      after = input.to;
    if (!adjacent(before, { x: token.x, y: token.y }) || adjacent(after, { x: token.x, y: token.y })) continue;
    // Whoever cannot act cannot react, and a bow is no answer to someone stepping away.
    const conditions = conditionsFor(db, input.encounterId, reactor.combatant_id, input.round);
    if ([...actionBlockingConditions].some((condition) => conditions.has(condition))) continue;
    reactorById.set(reactor.combatant_id, reactor);
    candidates.push({
      reactorCombatantId: reactor.combatant_id,
      reactorTeam: reactor.team,
      subjectTeam: mover.team,
      distanceFeet: 5,
      source: "innate",
      responseKind: "maneuver",
      responseId: OPPORTUNITY_ATTACK_RESPONSE_ID,
      trigger: OPPORTUNITY_ATTACK_TRIGGER,
    });
  }
  const event: ReactionEvent = {
    kind: "leaves-reach",
    encounterId: input.encounterId,
    campaignId: input.campaignId,
    round: input.round,
    occurredAt: input.occurredAt,
    subjectCombatantId: input.movingCombatantId,
    sourceCombatantId: null,
  };
  const window = selectReactionWindow(event, candidates);
  const results: unknown[] = [];
  const unhurt = mover.hit_points as number;
  for (const entry of window) {
    if (mover.status !== "active") break;
    const reactor = reactorById.get(entry.reactorCombatantId)!;
    if (!claimReactionBudget(db, input.encounterId, reactor.combatant_id, input.round, input.occurredAt)) continue;
    let attackBonus = 0,
      damageModifier = 0,
      proficiencyBonus = 2,
      die = { count: 1, sides: 6, modifier: 0 },
      attackAbility = 10,
      damageType = "physical";
    if (reactor.actor_id) {
      const worn = resolveSrdEquipment(db, input.campaignId, reactor.actor_id).weapon;
      // Without a melee weapon in hand the reaction is a fist, which every creature always has.
      const weapon = worn?.properties.some((value) => value.property === "ammunition") ? null : worn;
      damageType = weapon ? weapon.damage.type : DND_5E_UNARMED_STRIKE.damageType;
      die = { ...(weapon ? weapon.damage.die : DND_5E_UNARMED_STRIKE.damageDie), modifier: 0 };
      const ability = db
        .prepare(
          "SELECT value FROM rpg_character_attributes a JOIN campaign_actors c ON c.sheet_id=a.sheet_id WHERE c.campaign_id=? AND c.id=? AND a.attribute_id=?",
        )
        .get(input.campaignId, reactor.actor_id, weapon?.attackAbility ?? DND_5E_UNARMED_STRIKE.attackAbility) as
        { value: number } | undefined;
      if (!ability) throw new EncounterConflictError("opportunity attack ability is unavailable");
      attackAbility = ability.value;
      damageModifier =
        binding.module.abilityModifier(ability.value) + (weapon ? 0 : DND_5E_UNARMED_STRIKE.flatDamageBonus);
      const sheet = db
        .prepare(
          "SELECT progression.level FROM campaign_actors actor JOIN character_progression_v23 progression ON progression.actor_id=actor.id WHERE actor.campaign_id=? AND actor.id=?",
        )
        .get(input.campaignId, reactor.actor_id) as { level: number } | undefined;
      proficiencyBonus = binding.module.proficiencyBonus(sheet?.level ?? 1);
    } else {
      const step = primaryAttackStep(db, input.encounterId, reactor.combatant_id);
      if (!step) continue;
      attackBonus = step.attackBonus;
      damageType = step.damageType;
      die = { ...step.damageDie, modifier: 0 };
      damageModifier = step.damageModifier;
    }
    const attackerBenefit =
      hasCombatMarker(db, input.encounterId, reactor.combatant_id, "helped") ||
      hasCombatMarker(db, input.encounterId, reactor.combatant_id, "hidden");
    const underwater =
      reactorImmersed.get(reactor.combatant_id) === true
        ? planDnd5eUnderwaterAttack({ kind: "melee", hasSwimSpeed: false, weapon: "" })
        : null;
    const attackPlan = planDnd5eAttackConditions({
      attacker: [...conditionsFor(db, input.encounterId, reactor.combatant_id, input.round)] as ConditionId[],
      target: [...conditionsWhenStruck(db, input.campaignId, input.encounterId, mover, input.round)] as ConditionId[],
      kind: "melee",
      attackerExhaustion: reactor.actor_id ? readActorExhaustion(db, input.campaignId, reactor.actor_id) : 0,
      attackerHampered: woundsHamperAttack(db, input.campaignId, reactor.actor_id),
      attackerBenefit,
      underwaterDisadvantage: underwater?.disadvantage === true,
    });
    const first = deps.rng.integer(1, 21);
    if (first < 1 || first > 20) throw new Error("combat RNG returned an out-of-range d20");
    const roll =
      attackPlan.mode === "normal"
        ? first
        : attackPlan.mode === "advantage"
          ? Math.max(first, deps.rng.integer(1, 21))
          : Math.min(first, deps.rng.integer(1, 21));
    const attack = binding.module.mechanics!.resolveAttack({
      rolls: [roll],
      abilityScore: attackAbility,
      proficiencyBonus,
      flatBonus: attackBonus - proficiencyBonus,
      armorClass: combatantArmorClass(db, input.encounterId, input.campaignId, mover, input.occurredAt),
    });
    const critical = attack.critical || (attackPlan.autoCritical && attack.hit);
    if (attackerBenefit) {
      consumeCombatMarker(db, input.encounterId, reactor.combatant_id, "helped");
      consumeCombatMarker(db, input.encounterId, reactor.combatant_id, "hidden");
    }
    const rolls = attack.hit
      ? Array.from({ length: die.count * (critical ? 2 : 1) }, () => deps.rng.integer(1, die.sides + 1))
      : [];
    const damage = attack.hit
      ? binding.module.mechanics!.resolveDamageRoll({ dice: [die], rolls: [rolls], modifier: damageModifier, critical })
          .total
      : 0;
    const adjustedDamage = adjustedCombatDamage(
      damage,
      (() => {
        const base = resolveCombatDamageAdjustment(db, input.campaignId, mover, damageType, input.occurredAt);
        return underwaterDamageAdjustment(base, damageType, moverTerrain);
      })(),
    );
    const absorbed = absorbDamage(db, input.encounterId, mover.combatant_id, adjustedDamage, input.occurredAt);
    const hp = Math.max(0, mover.hit_points - absorbed.hitPointDamage);
    const status = mover.actor_id
      ? mover.hit_points > 0 && hp === 0
        ? (knockedOut(db, input.campaignId, input.encounterId, mover.combatant_id) ?? "unconscious")
        : mover.status
      : hp === 0
        ? "defeated"
        : mover.status;
    const reaction = opportunityAttackReactionSchema.parse({
      reactionId: resourceIdSchema.parse(deps.ids.nextId()),
      reactorCombatantId: reactor.combatant_id,
      targetCombatantId: mover.combatant_id,
      round: input.round,
      trigger: "left-reach",
    });
    const result = {
      ...reaction,
      outcome: {
        hit: attack.hit,
        attackRoll: roll,
        damage,
        hitPointsBefore: mover.hit_points,
        hitPointsAfter: hp,
        statusAfter: status,
      },
    };
    results.push(result);
    mover.hit_points = hp;
    mover.status = status;
  }
  if (mover.hit_points !== unhurt) recordWound(db, deps, input, mover, unhurt, results);
  return results;
}
