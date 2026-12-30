import type DatabaseDriver from "better-sqlite3";
import { captureAutomaticCheckpoint } from "../campaignAdmin/automaticCheckpoints.js";
import {
  type CombatActionCommandRequest,
  type CombatActionResolution,
  type CombatEndCommandRequest,
  type CombatEnemyTurnCommandRequest,
  type EncounterCancelCommandRequest,
  type EncounterCommand,
  type EncounterCreateRequest,
  type EncounterStartCommandRequest,
  type UseConsumableCommandRequest,
  type UseConsumableCommandResult,
} from "@velvet/contracts";
import type { EncounterCombatSnapshot, EncounterLifecycleSnapshot } from "./encounterReadRepo.js";
import { EncounterUnavailableError } from "./encounterErrors.js";
import { executeUseConsumable } from "./useConsumableRuntime.js";
import {
  buildCombatPowerLegalActions,
  executeCombatPower,
  getCombatPowerResultByKey,
  type CombatPowerRequest,
  type CombatPowerResult,
} from "./combatPowerRuntime.js";
import {
  initiateCombatFromTarget as executeInitiateCombatFromTarget,
  type InitiateCombatInput,
  type InitiateCombatResult,
} from "./initiateCombat.js";
import {
  now,
  type EncounterResult,
  type EncounterRewardGrantSnapshot,
  type EncounterWriteDependencies,
} from "./actionExecution/shared.js";
import {
  createCreateLifecycleEncounter,
  createStartLifecycleEncounter,
  createCancelPreparingEncounter,
} from "./actionExecution/lifecycle.js";
import { createResolveCombatAction } from "./actionExecution/attack.js";
import { createExecuteCombatEnemyTurn } from "./actionExecution/enemyTurn.js";
import { createEndCombat } from "./actionExecution/rewards.js";
import { createExecute } from "./actionExecution/command.js";

import { canonical } from "./actionExecution/shared.js";
import { stuntExpiry, type Stunt, type StuntResult } from "./stunts.js";
export type {
  EncounterDependencies,
  EncounterReceipt,
  EncounterResult,
  EncounterRewardGrantSnapshot,
  EncounterWriteDependencies,
} from "./actionExecution/shared.js";
export { contestScore } from "./actionExecution/survival.js";

/** State-changing encounter commands. */
export interface EncounterWriteRepository {
  createEncounter(
    principal: string,
    campaignId: string,
    input: EncounterCreateRequest,
  ): EncounterResult<{ campaignId: string; encounter: EncounterLifecycleSnapshot }>;
  startEncounter(
    principal: string,
    encounterId: string,
    input: EncounterStartCommandRequest,
  ): EncounterResult<{ campaignId: string; encounterId: string; combat: EncounterCombatSnapshot }>;
  cancelPreparingEncounter(
    principal: string,
    encounterId: string,
    input: EncounterCancelCommandRequest,
  ): EncounterResult<{ campaignId: string; encounterId: string; encounter: EncounterLifecycleSnapshot }>;
  resolveCombatAction(
    principal: string,
    combatId: string,
    input: CombatActionCommandRequest,
  ): EncounterResult<{
    campaignId: string;
    encounterId: string;
    resolution: CombatActionResolution;
    combat: EncounterCombatSnapshot;
  }>;
  executeCombatEnemyTurn(
    principal: string,
    combatId: string,
    input: CombatEnemyTurnCommandRequest,
  ): EncounterResult<{
    campaignId: string;
    encounterId: string;
    resolution: CombatActionResolution;
    combat: EncounterCombatSnapshot;
  }>;
  endCombat(
    principal: string,
    combatId: string,
    input: CombatEndCommandRequest,
  ): EncounterResult<{
    campaignId: string;
    encounterId: string;
    encounter: EncounterLifecycleSnapshot;
    rewards: EncounterRewardGrantSnapshot[];
  }>;
  executeEncounterCommand(
    principal: string,
    command: EncounterCommand,
  ): EncounterResult<{ encounterId: string; status: string }>;
  mutateEncounter(
    principal: string,
    command: EncounterCommand,
  ): EncounterResult<{ encounterId: string; status: string }>;
  /** Lands a trick whose roll was won: the hero closes in if need be, it takes effect, and their turn ends. */
  performStunt(
    principal: string,
    combatId: string,
    input: Stunt & { expectedRevision: number; idempotencyKey: string },
  ): StuntResult;
  useConsumable(principal: string, input: UseConsumableCommandRequest): UseConsumableCommandResult;
  useCombatPower(principal: string, input: CombatPowerRequest): CombatPowerResult;
  getCombatPowerLegalActions(
    principal: string,
    combatId: string,
  ): Array<
    ReturnType<typeof buildCombatPowerLegalActions>[number] & {
      revisions: {
        combat: number;
        sourceM15: number;
        sourceM16: number;
        targetM15: number | null;
        targetM16: number | null;
      };
    }
  >;
  getCombatPowerResultByKey(
    principal: string,
    combatId: string,
    idempotencyKey: string,
  ): { request: CombatPowerRequest; result: CombatPowerResult } | null;
  /**
   * Materializes and starts one encounter when a player attacks a visible campaign target.
   * `principal` is the initiating principal: the service authorizes it against the actor and
   * routes start through the campaign GM authority, exactly like GM-created encounters.
   */
  initiateCombatFromTarget(principal: string, input: Omit<InitiateCombatInput, "principalId">): InitiateCombatResult;
  claimCombatReward(
    principal: string,
    combatId: string,
    rewardBundleId: string,
    input: { rewardClaimId: string; expectedRevision: number; idempotencyKey: string },
  ): EncounterResult<{ encounterId: string; status: string }>;
}

/** Creates immediate-transaction commands backed by the authoritative read projection. */
export function createEncounterWriteRepository(
  db: DatabaseDriver.Database,
  deps: EncounterWriteDependencies,
): EncounterWriteRepository {
  const createEncounter = createCreateLifecycleEncounter(db, deps);
  const startEncounter = createStartLifecycleEncounter(db, deps);
  const cancelPreparingEncounter = createCancelPreparingEncounter(db, deps);
  const resolveCombatAction = createResolveCombatAction(db, deps);
  const executeCombatEnemyTurn = createExecuteCombatEnemyTurn(db, deps);
  const endCombat = createEndCombat(db, deps);
  const execute = createExecute(db, deps, resolveCombatAction);
  return {
    createEncounter,
    startEncounter,
    cancelPreparingEncounter,
    resolveCombatAction,
    executeCombatEnemyTurn,
    endCombat,
    claimCombatReward(principal, combatId, rewardBundleId, input) {
      const bundle = db
        .prepare(
          `SELECT campaign_id,reward_bundle_id,recipient_actor_id FROM reward_bundle
        WHERE encounter_id=? AND reward_bundle_id=? AND recipient_actor_id IN(SELECT actor_id FROM campaign_actor_private_state WHERE controller_principal_id=?)
          AND NOT EXISTS(SELECT 1 FROM campaign_rewound_records rewound WHERE rewound.campaign_id=reward_bundle.campaign_id
            AND rewound.kind='reward-bundle' AND rewound.record_id=reward_bundle.reward_bundle_id)`,
        )
        .get(combatId, rewardBundleId, principal) as any;
      if (!bundle) throw new EncounterUnavailableError("reward bundle unavailable");
      return execute(principal, {
        type: "claim_reward_bundle",
        campaignId: bundle.campaign_id,
        encounterId: combatId,
        rewardClaimId: input.rewardClaimId,
        rewardBundleId: bundle.reward_bundle_id,
        recipientActorId: bundle.recipient_actor_id,
        claimedAt: now(deps),
        expectedRevision: input.expectedRevision,
        idempotencyKey: input.idempotencyKey,
      });
    },
    executeEncounterCommand: execute,
    mutateEncounter: execute,
    performStunt(principal, combatId, { expectedRevision, idempotencyKey, ...stunt }) {
      const round = (
        db.prepare("SELECT round_number round FROM encounter WHERE encounter_id=?").get(combatId) as
          { round: number } | undefined
      )?.round;
      const command = { legalActionId: "end-turn", targetIds: [], choices: [] as [], expectedRevision, idempotencyKey };
      // Whoever was only run at has not seen the trick yet.
      const played = stunt.run
        ? { approach: stunt.targetId }
        : { stunt: { ...stunt, untilRound: stuntExpiry(round ?? 1) } };
      const request = canonical({ ...command, ...played });
      const result = resolveCombatAction(principal, combatId, command, request, stunt) as { stunt?: StuntResult };
      return result.stunt!;
    },
    useConsumable(principal, input) {
      deps.assertFactoryMutation();
      return executeUseConsumable(db, deps, principal, input);
    },
    useCombatPower(principal, input) {
      deps.assertFactoryMutation();
      return executeCombatPower(db, deps, principal, input);
    },
    initiateCombatFromTarget(principal, input) {
      // The automatic checkpoint commits or rolls back with the fight it precedes.
      return db
        .transaction(() => {
          try {
            db.transaction(() =>
              captureAutomaticCheckpoint(db, deps, {
                campaignId: input.campaignId,
                sessionId: input.sessionId,
                actorId: input.actorId,
                reason: "fight",
                key: input.idempotencyKey ?? deps.ids.nextId(),
              }),
            )();
          } catch {
            // Best effort: a missed checkpoint never stops a fight from starting.
          }
          return executeInitiateCombatFromTarget(db, deps, { ...input, principalId: principal });
        })
        .immediate();
    },
    getCombatPowerLegalActions(principal, combatId) {
      const actions = buildCombatPowerLegalActions(db, principal, combatId);
      const combat = (
        db.prepare("SELECT revision FROM combat_mutation_revisions_v27 WHERE encounter_id=?").get(combatId) as any
      )?.revision;
      if (combat === undefined) return [];
      const rev = (family: "m15" | "m16", campaignId: string, actorId: string) =>
        (
          db
            .prepare(
              `SELECT revision FROM rpg_${family}_mutation_revisions_v${family === "m15" ? "25" : "26"} WHERE campaign_id=? AND actor_id=?`,
            )
            .get(campaignId, actorId) as any
        )?.revision ?? 0;
      return actions.map((action) => ({
        ...action,
        revisions: {
          combat,
          sourceM15: rev("m15", action.campaignId, action.sourceActorId),
          sourceM16: rev("m16", action.campaignId, action.sourceActorId),
          targetM15: action.targetActorId ? rev("m15", action.campaignId, action.targetActorId) : null,
          targetM16: action.targetActorId ? rev("m16", action.campaignId, action.targetActorId) : null,
        },
      }));
    },
    getCombatPowerResultByKey(principal, combatId, idempotencyKey) {
      return getCombatPowerResultByKey(db, principal, combatId, idempotencyKey);
    },
  };
}
