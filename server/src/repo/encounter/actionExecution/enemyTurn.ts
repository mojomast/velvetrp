import type DatabaseDriver from "better-sqlite3";
import {
  resourceIdSchema,
  combatEnemyTurnCommandRequestSchema,
  combatActionResolutionSchema,
  type CombatEnemyTurnCommandRequest,
  type CombatActionResolution,
} from "@velvet/contracts";
import {
  EncounterAuthorizationError,
  EncounterConflictError,
  EncounterStaleError,
  EncounterTurnError,
  EncounterUnavailableError,
} from "../encounterErrors.js";
import type { EncounterCombatSnapshot } from "../encounterReadRepo.js";
import { consumeDndTurnCost, isDndCombat } from "../combatActionPlan.js";
import { buildCombatCompositionPlan, type CombatantStateChange } from "../combatCompositionPlan.js";
import { executeCombatCompositionPlan } from "../combatCompositionExecutor.js";
import { resolveCampaignRuleset } from "../../../rulesets/campaignBinding.js";
import { planDnd5eAttackConditions, planDnd5eUnderwaterAttack, type ConditionId } from "../../../rulesets/index.js";
import { combatantArmorClass } from "../combatantArmorClass.js";
import {
  extendMovementByDash,
  MELEE_REACH_FEET,
  moveCombatantInTransaction,
  movementLeft,
  planMovement,
  readBattlefield,
  standUpInTransaction,
  type MovementEvidence,
} from "../combatReach.js";
import {
  absorbDamage,
  applyCombatCondition,
  conditionsFor,
  interruptConcentrationAfterDamage,
} from "../combatConditionRuntime.js";
import { adjustedCombatDamage, resolveCombatDamageAdjustment } from "../damageAdjustment.js";
import { conditionsWhenStruck } from "../storyWounds.js";
import { consumeCombatMarker, hasCombatMarker } from "../combatMarkerRuntime.js";
import { combatantTerrains, underwaterTerrain, underwaterDamageAdjustment } from "../combatEnvironment.js";
import { isMonsterKnockdown, planMonsterTurn } from "../monsterTurnPlanner.js";
import { moraleDue, moraleKey } from "../enemyTactics.js";
import { npcBehindCombatant, combatantsOf } from "../../autopilotReadRepo.js";
import { applyWorldEffectsInTransaction } from "../../worldState/worldEffects.js";
import type { WorldEffect } from "@velvet/contracts";
import { resolveHitTimeShield } from "../reaction/index.js";
import {
  advanceRevision,
  beginProtocol,
  canonical,
  gm,
  id,
  now,
  recordStateEvent,
  sealReceipt,
  type EncounterResult,
  type EncounterWriteDependencies,
} from "./shared.js";
import { dndDamageStatus } from "./survival.js";
import { persistTurnAdvance, planTurnAdvance } from "./turn.js";

/** d20 an enemy must meet to keep fighting. */
const MORALE_DC = 10;

/**
 * Records the one morale check and its consequences: an NPC who ran is marked fled; a surrender ends
 * the fight through the ordinary `encounter.end` effect, leaving the enemy alive.
 */
function recordMorale(
  db: DatabaseDriver.Database,
  deps: EncounterWriteDependencies,
  principalId: string,
  encounter: { campaign_id: string; session_id: string; encounter_id: string },
  combatantId: string,
  morale: "held" | "flee" | "surrender",
  revision: number,
): void {
  const campaignId = encounter.campaign_id;
  const npcId = npcBehindCombatant(db, campaignId, combatantId);
  const effects: WorldEffect[] = [];
  if (morale === "flee" && npcId)
    effects.push({ kind: "entity.status", entityKind: "npc", entityId: npcId, status: "fled" });
  if (morale === "surrender") {
    const name = combatantsOf(db, encounter.encounter_id).find((value) => value.combatantId === combatantId)!.name;
    effects.push(
      { kind: "encounter.end", reason: "surrender" },
      {
        kind: "fact.set",
        subjectKind: npcId ? "npc" : "campaign",
        subjectId: npcId ?? campaignId,
        predicate: "surrendered",
        value: `${name} surrendered to the party`.slice(0, 300),
        visibility: "public",
        significance: "major",
      },
      ...(npcId ? [{ kind: "npc.fate" as const, npcId, does: "yield" as const }] : []),
    );
  }
  applyWorldEffectsInTransaction(db, deps, principalId, {
    campaignId,
    sessionId: encounter.session_id,
    actorId: null,
    origin: "combat",
    sourceId: `${encounter.encounter_id}:${revision}`,
    idempotencyKey: moraleKey(combatantId),
    effects,
  });
}

export function createExecuteCombatEnemyTurn(db: DatabaseDriver.Database, deps: EncounterWriteDependencies) {
  return (
    p: string,
    combatIdInput: string,
    input: CombatEnemyTurnCommandRequest,
  ): EncounterResult<{
    campaignId: string;
    encounterId: string;
    resolution: CombatActionResolution;
    combat: EncounterCombatSnapshot;
  }> => {
    deps.assertFactoryMutation();
    const combatId = resourceIdSchema.parse(combatIdInput),
      command = combatEnemyTurnCommandRequestSchema.parse(input),
      request = canonical(command);
    return db
      .transaction(() => {
        const encounter = db.prepare("SELECT * FROM encounter WHERE encounter_id=?").get(combatId) as any;
        if (!encounter) throw new EncounterUnavailableError("combat unavailable");
        if (!gm(db, p, encounter.campaign_id))
          throw new EncounterAuthorizationError("enemy turn requires GM authority");
        const replay = db
          .prepare(
            `SELECT command_type,canonical_request_json FROM combat_commands_v27 WHERE encounter_id=? AND idempotency_key=?`,
          )
          .get(combatId, command.idempotencyKey) as any;
        if (replay) {
          if (replay.command_type !== "resolve_action" || replay.canonical_request_json !== request)
            throw new EncounterConflictError("idempotency key was reused");
          const receipt = db
            .prepare(
              "SELECT canonical_result_json FROM combat_receipts_v27 WHERE encounter_id=? AND command_id=(SELECT command_id FROM combat_commands_v27 WHERE encounter_id=? AND idempotency_key=? )",
            )
            .get(combatId, combatId, command.idempotencyKey) as any;
          if (!receipt) throw new Error("enemy turn receipt is unavailable");
          return JSON.parse(receipt.canonical_result_json);
        }
        const root = db
          .prepare("SELECT revision FROM combat_mutation_revisions_v27 WHERE encounter_id=?")
          .get(combatId) as any;
        if (!root || root.revision !== command.expectedRevision)
          throw new EncounterStaleError("combat revision is stale");
        if (encounter.status !== "active" || encounter.current_turn_combatant_id === null)
          throw new EncounterTurnError("combat has no current turn");
        if (!isDndCombat(db, encounter.campaign_id))
          throw new EncounterConflictError("enemy turn is only available for D&D combat");
        let current = db
          .prepare("SELECT * FROM combatant WHERE encounter_id=? AND combatant_id=? AND status='active'")
          .get(combatId, encounter.current_turn_combatant_id) as any;
        if (!current || current.combatant_kind !== "enemy")
          throw new EncounterTurnError("current turn is not an enemy");
        const plan = planMonsterTurn(db, combatId, current, encounter.round_number);
        // Morale is rolled by the server, once per enemy per fight, and only where the AI runs the game.
        const due = plan.autonomous && !plan.blocked ? moraleDue(db, combatId, current, plan.temperament) : null;
        let morale: "held" | "flee" | "surrender" | null = null;
        if (due) {
          const roll = deps.rng.integer(1, 21);
          if (!Number.isInteger(roll) || roll < 1 || roll > 20)
            throw new Error("combat RNG returned an out-of-range d20");
          // Someone fighting for the party can lose heart, but gives up nobody's cause but their own.
          morale = roll >= MORALE_DC ? "held" : current.team === "allies" ? "flee" : due;
        }
        const fleeing = morale === "flee";
        let target = fleeing || morale === "surrender" ? null : plan.target;
        const at = now(deps);
        // Where the ground is known, an attacker closes in first: on the preferred target within reach
        // this turn, otherwise at a run toward the one it wants most.
        let movement: MovementEvidence | null = null,
          movementCommandId: string | null = null,
          dashed = false;
        const field = target && plan.sequence.length > 0 ? readBattlefield(db, encounter.campaign_id, combatId) : null;
        if (field) {
          standUpInTransaction(db, combatId, current.combatant_id);
          const ground = planMovement(field, current.combatant_id);
          const budget = movementLeft(db, combatId, current.combatant_id);
          const wanted = target;
          let move = null;
          target = null;
          for (const candidate of plan.ranked) {
            move = ground.strike(candidate.combatant_id, MELEE_REACH_FEET, budget);
            if (!move) continue;
            target = candidate;
            break;
          }
          if (!target) {
            move = ground.approach(
              wanted.combatant_id,
              MELEE_REACH_FEET,
              movementLeft(db, combatId, current.combatant_id, true),
            );
            if (move) {
              extendMovementByDash(db, combatId, current.combatant_id);
              dashed = true;
            }
          }
          if (move?.feet) {
            movementCommandId = id(deps);
            movement = moveCombatantInTransaction(db, deps, field, {
              campaignId: encounter.campaign_id,
              round: encounter.round_number,
              combatantId: current.combatant_id,
              actorId: null,
              move,
              at,
              command: { commandId: movementCommandId, revision: root.revision + 1 },
            });
          }
          if (movement?.fell) target = null;
          current = db
            .prepare("SELECT * FROM combatant WHERE encounter_id=? AND combatant_id=?")
            .get(combatId, current.combatant_id) as any;
        }
        let outcome: any = null,
          legalActionId = "end-turn",
          targetIds: string[] = [];
        // SRD multiattack: one ordered attack outcome per declared step. A target
        // that is killed by an earlier step ends the sequence.
        const outcomes: any[] = [];
        let anyHit = false,
          totalDamage = 0,
          finalStatus = (target?.status as string | undefined) ?? "active",
          finalHitPoints = (target?.hit_points as number | undefined) ?? 0;
        if (target && plan.sequence.length > 0) {
          let armorClass: number;
          try {
            armorClass = combatantArmorClass(db, combatId, encounter.campaign_id, target, at);
          } catch {
            armorClass = NaN;
          }
          if (Number.isInteger(armorClass)) {
            const attackerBenefit =
              hasCombatMarker(db, combatId, current.combatant_id, "helped") ||
              hasCombatMarker(db, combatId, current.combatant_id, "hidden");
            const terrain = combatantTerrains(db, combatId, [current.combatant_id, target.combatant_id]);
            const attackerImmersed = underwaterTerrain(terrain.get(current.combatant_id)),
              targetImmersed = underwaterTerrain(terrain.get(target.combatant_id));
            const underwater = attackerImmersed
              ? planDnd5eUnderwaterAttack({ kind: "melee", hasSwimSpeed: false, weapon: "" })
              : null;
            const attackPlan = planDnd5eAttackConditions({
              attacker: [...conditionsFor(db, combatId, current.combatant_id, encounter.round_number)] as ConditionId[],
              target: [
                ...conditionsWhenStruck(db, encounter.campaign_id, combatId, target, encounter.round_number),
              ] as ConditionId[],
              kind: "melee",
              attackerBenefit,
              underwaterDisadvantage: underwater?.disadvantage === true,
            });
            if (attackerBenefit) {
              consumeCombatMarker(db, combatId, current.combatant_id, "helped");
              consumeCombatMarker(db, combatId, current.combatant_id, "hidden");
            }
            const profile = plan.enemy.mechanics.combatProfile!;
            const binding = resolveCampaignRuleset(db, encounter.campaign_id);
            legalActionId = plan.legalActionId;
            targetIds = [target.combatant_id];
            const running = { ...target };
            for (const step of plan.sequence) {
              const diceCount = attackPlan.mode === "normal" ? plan.attackRollCount : Math.max(2, plan.attackRollCount);
              const rolls = Array.from({ length: diceCount }, () => deps.rng.integer(1, 21));
              if (rolls.some((value) => !Number.isInteger(value) || value < 1 || value > 20))
                throw new Error("combat RNG returned an out-of-range d20");
              const attackRoll = attackPlan.mode === "disadvantage" ? Math.min(...rolls) : Math.max(...rolls);
              const attack = binding.module.mechanics!.resolveAttack({
                rolls: [attackRoll],
                abilityScore: 10,
                proficiencyBonus: profile.proficiencyBonus,
                flatBonus: step.attackBonus - profile.proficiencyBonus,
                armorClass,
              });
              const rolledCritical = attack.critical || (attackPlan.autoCritical && attack.hit);
              // True hit-time window: an actor-backed target may spend its reaction
              // (including a readied Shield) before the triggering hit is finalized.
              const shield =
                target.actor_id && attack.hit
                  ? resolveHitTimeShield(db, deps, {
                      encounterId: combatId,
                      campaignId: encounter.campaign_id,
                      round: encounter.round_number,
                      reactorCombatantId: target.combatant_id,
                      sourceCombatantId: current.combatant_id,
                      attackTotal: attack.total,
                      armorClass,
                      hit: attack.hit,
                      critical: rolledCritical,
                      occurredAt: at,
                    })
                  : null;
              const hit = shield ? shield.plan.hit : attack.hit,
                critical = shield ? shield.plan.critical : rolledCritical;
              const die = step.damageDie,
                damageRolls = hit
                  ? Array.from({ length: die.count * (critical ? 2 : 1) }, () => deps.rng.integer(1, die.sides + 1))
                  : [];
              if (damageRolls.some((value) => !Number.isInteger(value) || value < 1 || value > die.sides))
                throw new Error("combat RNG returned an out-of-range damage die");
              const damage = hit
                ? binding.module.mechanics!.resolveDamageRoll({
                    dice: [die],
                    rolls: [damageRolls],
                    modifier: step.damageModifier,
                    critical,
                  }).total
                : 0;
              const adjustment = resolveCombatDamageAdjustment(db, encounter.campaign_id, running, step.damageType, at);
              // SRD 5.1: fully immersed targets have resistance to fire.
              const underwaterAdjustment = underwaterDamageAdjustment(
                adjustment,
                step.damageType,
                targetImmersed ? "water" : null,
              );
              const adjustedDamage = adjustedCombatDamage(damage, underwaterAdjustment);
              const absorbed = absorbDamage(db, combatId, target.combatant_id, adjustedDamage, at),
                hitPointsAfter = Math.max(0, running.hit_points - absorbed.hitPointDamage);
              const statusAfter = dndDamageStatus(db, running, hitPointsAfter, absorbed.hitPointDamage);
              anyHit = anyHit || hit;
              // Damage soaked up by temporary hit points still shakes concentration.
              totalDamage += adjustedDamage;
              finalStatus = statusAfter;
              finalHitPoints = hitPointsAfter;
              outcomes.push({
                kind: "damage",
                targetId: target.combatant_id,
                damageType: step.damageType,
                requested: damage,
                adjustment: underwaterAdjustment,
                applied: running.hit_points - hitPointsAfter,
                temporaryHitPointsAbsorbed: adjustedDamage - absorbed.hitPointDamage,
                temporaryHitPointsAfter: absorbed.temporaryHitPointsAfter,
                hitPointsBefore: running.hit_points,
                hitPointsAfter,
                statusBefore: running.status,
                statusAfter,
                rulesetId: binding.rulesetId,
                rulesetVersion: binding.rulesetVersion,
                attackRoll,
                attackTotal: attack.total,
                armorClass: shield ? shield.plan.armorClass : armorClass,
                hit,
                critical,
                damageRolls,
                disadvantage: attackPlan.mode === "disadvantage",
              });
              running.hit_points = hitPointsAfter;
              running.status = statusAfter;
              if (statusAfter === "dead" || statusAfter === "defeated") break;
              if (plan.stopWhenDown && statusAfter !== "active") break;
            }
            outcome = outcomes[outcomes.length - 1];
            const concentrationCheck = interruptConcentrationAfterDamage(
              db,
              deps.ids,
              deps.rng,
              encounter.campaign_id,
              combatId,
              target.combatant_id,
              totalDamage,
              finalStatus,
              at,
            );
            if (concentrationCheck && outcome) outcome.concentrationCheck = concentrationCheck;
          }
        }
        const before = root.revision,
          after = before + 1,
          overrides = new Map<string, string>();
        if (outcome) overrides.set(target.combatant_id, finalStatus);
        if (fleeing) {
          legalActionId = "flee";
          overrides.set(current.combatant_id, "fled");
        }
        if (dashed && !movement?.fell) legalActionId = "dash";
        const kind = outcome ? "attack" : fleeing ? "flee" : legalActionId === "dash" ? "dash" : "end-turn";
        const turnPlan = planTurnAdvance(db, combatId, encounter, current.combatant_id, overrides),
          changes: CombatantStateChange[] = outcome
            ? [
                {
                  combatantId: target.combatant_id,
                  hitPointsBefore: target.hit_points,
                  hitPointsAfter: finalHitPoints,
                  statusBefore: target.status,
                  statusAfter: finalStatus,
                  stateRevisionBefore: target.state_revision,
                },
              ]
            : fleeing
              ? [
                  {
                    combatantId: current.combatant_id,
                    hitPointsBefore: current.hit_points,
                    hitPointsAfter: current.hit_points,
                    statusBefore: "active",
                    statusAfter: "fled",
                    stateRevisionBefore: current.state_revision,
                  },
                ]
              : [];
        const compositionPlan = buildCombatCompositionPlan(db, deps.ids, {
          encounterId: combatId,
          campaignId: encounter.campaign_id,
          roundBefore: encounter.round_number,
          roundAfter: turnPlan.round,
          occurredAt: at,
          combatantChanges: changes,
        });
        const commandId = movementCommandId ?? id(deps),
          actionId = id(deps),
          internal = { type: "enemy_turn", encounterId: combatId, idempotencyKey: command.idempotencyKey };
        beginProtocol(
          db,
          deps,
          internal,
          request,
          commandId,
          null,
          before,
          after,
          at,
          "combat_action_resolved",
          { kind: "action_resolved", actionId, action: kind },
          "action",
          0,
        );
        if (outcome && isMonsterKnockdown(plan, anyHit))
          applyCombatCondition(
            db,
            combatId,
            target.combatant_id,
            "prone",
            current.combatant_id,
            commandId,
            encounter.round_number + 1,
            at,
          );
        if (outcome)
          recordStateEvent(db, deps, combatId, target.combatant_id, finalHitPoints, finalStatus, at, commandId, after);
        if (fleeing)
          recordStateEvent(db, deps, combatId, current.combatant_id, current.hit_points, "fled", at, commandId, after);
        executeCombatCompositionPlan(db, compositionPlan);
        if (outcome || kind === "dash") consumeDndTurnCost(db, combatId, current.combatant_id, "action");
        persistTurnAdvance(db, deps, combatId, turnPlan, at, commandId, after);
        advanceRevision(db, combatId, after, at);
        const combat = deps.reads.getCombatState(p, combatId);
        if (!combat) throw new Error("enemy turn projection is unavailable");
        const resolution = combatActionResolutionSchema.parse({
          actionId,
          legalActionId,
          kind,
          actingCombatantId: current.combatant_id,
          targetIds,
          outcomes: outcome
            ? outcomes
            : fleeing
              ? [{ kind: "status", targetId: current.combatant_id, statusBefore: "active", statusAfter: "fled" }]
              : [],
          roundBefore: encounter.round_number,
          roundAfter: combat.round,
          currentCombatantBefore: current.combatant_id,
          currentCombatantAfter: combat.currentCombatant,
        });
        const receipt = {
            commandId,
            idempotencyKey: command.idempotencyKey,
            revisionBefore: before,
            revisionAfter: after,
            occurredAt: at,
          },
          result = {
            campaignId: encounter.campaign_id,
            encounterId: combatId,
            resolution,
            combat,
            receipt,
            ...(movement ? { movement } : {}),
          };
        sealReceipt(db, combatId, commandId, after, at, result);
        if (morale) recordMorale(db, deps, p, encounter, current.combatant_id, morale, after);
        return result;
      })
      .immediate();
  };
}
