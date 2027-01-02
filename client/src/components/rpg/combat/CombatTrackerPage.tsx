import {
  combatEnemyTurnCommandRequestSchema,
  combatRewardClaimRequestSchema,
  directCombatPowerCommandRequestSchema,
  resourceIdSchema,
} from "@velvet/contracts";
import type {
  ActorEffectsResponse,
  ActorPowerCommandRequest,
  ActorPowerCommandResponse,
  ActorPowersResponse,
  ActorResourcesHttpGetResponse,
  CampaignRole,
  CombatActionCommandRequest,
  CombatActionCommandResponse,
  CombatCommandResultResponse,
  CombatEnemyTurnCommandRequest,
  CombatRewardClaimRequest,
  CombatRewardClaimResponse,
  CombatRewardClaimResultResponse,
  CombatRewardGrantPublic,
  EconomyHttpWalletGetResponse,
  CombatEndCommandResponse,
  CombatHandoffCommandRequest,
  CombatSkipTurnCommandRequest,
  CombatTurnClockResponse,
  CombatLegalAction,
  CombatLogEntryPublic,
  CombatLogResponse,
  CombatReadResponse,
  EncounterCreateRequest,
  EncounterPublic,
  EncounterSetupCandidatesResponse,
  UseConsumableCommandRequest,
  UseConsumableCommandResult,
  UseConsumableLegalAction,
  DirectCombatPowerCandidate,
  DirectCombatPowerCommandRequest,
  DirectCombatPowerCommandResponse,
} from "@velvet/contracts";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, resolveCombatEnemyTurn } from "../../../api";
import { combatantConditions } from "./combatantConditions";
import { CombatLog } from "./CombatLog";
import { EncounterLifecyclePanel } from "./EncounterLifecyclePanel";
import { CombatRewards } from "./CombatRewards";
import { EffectList } from "./EffectList";
import { InitiativeRail } from "./InitiativeRail";
import { LegalActionTray } from "./LegalActionTray";
import { PowerLibraryPanel } from "./PowerLibraryPanel";
import { createClientId } from "../../../utils/clientId";
import { TacticalMapPanel, type TacticalMapPanelApi } from "../map/TacticalMapPanel";

export interface CombatTrackerApi extends Partial<TacticalMapPanelApi> {
  listEncounters: (campaignId: string) => Promise<{ encounters: EncounterPublic[] }>;
  getCombat: (combatId: string) => Promise<CombatReadResponse>;
  getCombatLog: (combatId: string, query: { afterSequence: number; limit: number }) => Promise<CombatLogResponse>;
  resolveAction: (combatId: string, command: CombatActionCommandRequest) => Promise<CombatActionCommandResponse>;
  resolveEnemyTurn?: (combatId: string, command: CombatEnemyTurnCommandRequest) => Promise<CombatActionCommandResponse>;
  getCommandResult: (
    campaignId: string,
    combatId: string,
    idempotencyKey: string,
  ) => Promise<CombatCommandResultResponse>;
  getPowers: (actorId: string) => Promise<ActorPowersResponse>;
  getEffects: (actorId: string) => Promise<ActorEffectsResponse>;
  getResources: (campaignId: string, actorId: string) => Promise<ActorResourcesHttpGetResponse>;
  usePower: (actorId: string, command: ActorPowerCommandRequest) => Promise<ActorPowerCommandResponse>;
  getConsumableActions: (combatId: string) => Promise<UseConsumableLegalAction[]>;
  useConsumable: (combatId: string, command: UseConsumableCommandRequest) => Promise<UseConsumableCommandResult>;
  getConsumableResult: (
    combatId: string,
    expectedRequest: UseConsumableCommandRequest,
  ) => Promise<UseConsumableCommandResult>;
  getCombatPowerActions: (combatId: string) => Promise<DirectCombatPowerCandidate[]>;
  useCombatPower: (
    combatId: string,
    command: DirectCombatPowerCommandRequest,
  ) => Promise<DirectCombatPowerCommandResponse>;
  getCombatPowerResult: (
    combatId: string,
    command: DirectCombatPowerCommandRequest,
  ) => Promise<DirectCombatPowerCommandResponse>;
  listRewards: (combatId: string) => Promise<CombatRewardGrantPublic[]>;
  claimReward: (
    combatId: string,
    rewardBundleId: string,
    recipientActorId: string,
    command: CombatRewardClaimRequest,
  ) => Promise<CombatRewardClaimResponse>;
  getRewardClaimResult: (
    campaignId: string,
    combatId: string,
    rewardBundleId: string,
    recipientActorId: string,
    command: CombatRewardClaimRequest,
  ) => Promise<CombatRewardClaimResultResponse>;
  getWallet: (campaignId: string, actorId: string) => Promise<EconomyHttpWalletGetResponse>;
  startEncounter: (
    encounterId: string,
    input: { expectedRevision: number; idempotencyKey: string },
  ) => Promise<{ combat: CombatReadResponse & { combatId: string } }>;
  endCombat: (
    combatId: string,
    input: { expectedRevision: number; idempotencyKey: string },
  ) => Promise<CombatEndCommandResponse>;
  getTurnClock?: (combatId: string) => Promise<CombatTurnClockResponse>;
  skipCurrentTurn?: (combatId: string, command: CombatSkipTurnCommandRequest) => Promise<unknown>;
  takeOverActor?: (
    combatId: string,
    command: Omit<CombatHandoffCommandRequest, "action">,
  ) => Promise<{
    playedByGmUntilReturn?: CombatTurnClockResponse["playedByGmUntilReturn"];
    revision?: number;
  }>;
  reclaimActor?: (
    combatId: string,
    command: Omit<CombatHandoffCommandRequest, "action">,
  ) => Promise<{
    playedByGmUntilReturn?: CombatTurnClockResponse["playedByGmUntilReturn"];
    revision?: number;
  }>;
  getSetupCandidates?: (campaignId: string) => Promise<EncounterSetupCandidatesResponse>;
  createEncounter?: (campaignId: string, input: EncounterCreateRequest) => Promise<EncounterPublic>;
}

export interface CombatTrackerPageProps {
  api: CombatTrackerApi;
  campaignId: string;
  sessionId?: string;
  actorRole?: CampaignRole;
  audience?: "gm" | "player";
  controlledActorId?: string;
  initialCombatId?: string;
  onBack: () => void;
  onReturnToRoom?: () => void;
  onUnavailable?: () => void;
  focusHeadingRequest?: number;
  embedded?: boolean;
  blocked?: boolean;
  onLockChange?: (locked: boolean) => void;
  onStateChange?: () => void;
}

type ActionMarker = {
  campaignId: string;
  combatId: string;
  operation: "action";
  phase: "ambiguous" | "confirmed";
  command: CombatActionCommandRequest;
  actionKind: string;
  startedAt: string;
  result?: CombatActionCommandResponse;
};
type PowerMarker = {
  campaignId: string;
  actorId: string;
  phase: "ambiguous" | "confirmed";
  command: ActorPowerCommandRequest;
  startedAt: string;
  result?: ActorPowerCommandResponse;
};
type ConsumableMarker = {
  campaignId: string;
  combatId: string;
  phase: "ambiguous" | "confirmed";
  command: UseConsumableCommandRequest;
  startedAt: string;
  result?: UseConsumableCommandResult;
};
type RewardClaimMarker = {
  campaignId: string;
  combatId: string;
  rewardBundleId: string;
  recipientActorId: string;
  phase: "ambiguous" | "confirmed";
  command: CombatRewardClaimRequest;
  startedAt: string;
  result?: CombatRewardClaimResponse;
};
type EnemyTurnMarker = {
  campaignId: string;
  combatId: string;
  phase: "ambiguous" | "confirmed";
  command: CombatEnemyTurnCommandRequest;
  startedAt: string;
  result?: CombatActionCommandResponse;
};
type CombatPowerMarker = {
  campaignId: string;
  combatId: string;
  phase: "ambiguous" | "confirmed";
  command: DirectCombatPowerCommandRequest;
  startedAt: string;
  result?: DirectCombatPowerCommandResponse;
};

const combatStorageKey = (campaignId: string) => `velvet.combat-id.v2:${campaignId}`;
const actorStorageKey = (campaignId: string) => `velvet.combat-actor-id.v2:${campaignId}`;
const markerKey = (campaignId: string, combatId: string) => `velvet.combat-action.v2:${campaignId}:${combatId}`;
const powerMarkerKey = (campaignId: string, actorId: string) => `velvet.power-action.v1:${campaignId}:${actorId}`;
const consumableMarkerKey = (campaignId: string, combatId: string) =>
  `velvet.combat-consumable.v1:${campaignId}:${combatId}`;
const rewardMarkerKey = (campaignId: string, combatId: string) =>
  `velvet.combat-reward-claim.v1:${campaignId}:${combatId}`;
const enemyTurnMarkerKey = (campaignId: string, combatId: string) =>
  `velvet.combat-enemy-turn.v1:${campaignId}:${combatId}`;
const combatPowerMarkerKey = (campaignId: string, combatId: string) =>
  `velvet.combat-power.v1:${campaignId}:${combatId}`;
const readStoredId = (key: string) => {
  try {
    const id = localStorage.getItem(key) ?? "";
    return resourceIdSchema.safeParse(id).success ? id : "";
  } catch {
    return "";
  }
};
const writeStoredId = (key: string, id: string) => {
  try {
    if (id) localStorage.setItem(key, id);
    else localStorage.removeItem(key);
  } catch {
    /* optional restoration */
  }
};
const readMarker = (campaignId: string, combatId: string): ActionMarker | null => {
  if (!combatId) return null;
  try {
    const value = JSON.parse(
      localStorage.getItem(markerKey(campaignId, combatId)) ?? "null",
    ) as Partial<ActionMarker> | null;
    return value?.campaignId === campaignId &&
      value.combatId === combatId &&
      value.operation === "action" &&
      (value.phase === "ambiguous" || value.phase === "confirmed") &&
      typeof value.actionKind === "string" &&
      typeof value.startedAt === "string" &&
      value.command !== undefined
      ? (value as ActionMarker)
      : null;
  } catch {
    return null;
  }
};
const writeMarker = (campaignId: string, combatId: string, marker: ActionMarker | null): boolean => {
  try {
    const key = markerKey(campaignId, combatId);
    if (marker) {
      const encoded = JSON.stringify(marker);
      localStorage.setItem(key, encoded);
      return localStorage.getItem(key) === encoded;
    }
    localStorage.removeItem(key);
    return localStorage.getItem(key) === null;
  } catch {
    return false;
  }
};
const readPowerMarker = (campaignId: string, actorId: string): PowerMarker | null => {
  try {
    const value = JSON.parse(
      localStorage.getItem(powerMarkerKey(campaignId, actorId)) ?? "null",
    ) as Partial<PowerMarker> | null;
    return value?.campaignId === campaignId &&
      value.actorId === actorId &&
      (value.phase === "ambiguous" || value.phase === "confirmed") &&
      value.command !== undefined
      ? (value as PowerMarker)
      : null;
  } catch {
    return null;
  }
};
const writePowerMarker = (campaignId: string, actorId: string, value: PowerMarker | null) => {
  try {
    if (value) localStorage.setItem(powerMarkerKey(campaignId, actorId), JSON.stringify(value));
    else localStorage.removeItem(powerMarkerKey(campaignId, actorId));
  } catch {
    /* durable best effort */
  }
};
const readConsumableMarker = (campaignId: string, combatId: string): ConsumableMarker | null => {
  try {
    const value = JSON.parse(
      localStorage.getItem(consumableMarkerKey(campaignId, combatId)) ?? "null",
    ) as Partial<ConsumableMarker> | null;
    return value?.campaignId === campaignId &&
      value.combatId === combatId &&
      (value.phase === "ambiguous" || value.phase === "confirmed") &&
      value.command !== undefined
      ? (value as ConsumableMarker)
      : null;
  } catch {
    return null;
  }
};
const writeConsumableMarker = (campaignId: string, combatId: string, value: ConsumableMarker | null): boolean => {
  try {
    const key = consumableMarkerKey(campaignId, combatId);
    if (value) {
      const encoded = JSON.stringify(value);
      localStorage.setItem(key, encoded);
      return localStorage.getItem(key) === encoded;
    }
    localStorage.removeItem(key);
    return localStorage.getItem(key) === null;
  } catch {
    return false;
  }
};
const readRewardMarker = (campaignId: string, combatId: string): RewardClaimMarker | null => {
  try {
    const value = JSON.parse(
      localStorage.getItem(rewardMarkerKey(campaignId, combatId)) ?? "null",
    ) as Partial<RewardClaimMarker> | null;
    return value?.campaignId === campaignId &&
      value.combatId === combatId &&
      resourceIdSchema.safeParse(value.rewardBundleId).success &&
      resourceIdSchema.safeParse(value.recipientActorId).success &&
      (value.phase === "ambiguous" || value.phase === "confirmed") &&
      combatRewardClaimRequestSchema.safeParse(value.command).success &&
      typeof value.startedAt === "string"
      ? (value as RewardClaimMarker)
      : null;
  } catch {
    return null;
  }
};
const writeRewardMarker = (campaignId: string, combatId: string, value: RewardClaimMarker | null): boolean => {
  try {
    const key = rewardMarkerKey(campaignId, combatId);
    if (value) {
      const encoded = JSON.stringify(value);
      localStorage.setItem(key, encoded);
      return localStorage.getItem(key) === encoded;
    }
    localStorage.removeItem(key);
    return localStorage.getItem(key) === null;
  } catch {
    return false;
  }
};
const readEnemyTurnMarker = (campaignId: string, combatId: string): EnemyTurnMarker | null => {
  try {
    const value = JSON.parse(
      localStorage.getItem(enemyTurnMarkerKey(campaignId, combatId)) ?? "null",
    ) as Partial<EnemyTurnMarker> | null;
    return value?.campaignId === campaignId &&
      value.combatId === combatId &&
      (value.phase === "ambiguous" || value.phase === "confirmed") &&
      combatEnemyTurnCommandRequestSchema.safeParse(value.command).success &&
      typeof value.startedAt === "string"
      ? (value as EnemyTurnMarker)
      : null;
  } catch {
    return null;
  }
};
const writeEnemyTurnMarker = (campaignId: string, combatId: string, value: EnemyTurnMarker | null): boolean => {
  try {
    const key = enemyTurnMarkerKey(campaignId, combatId);
    if (value) {
      const encoded = JSON.stringify(value);
      localStorage.setItem(key, encoded);
      return localStorage.getItem(key) === encoded;
    }
    localStorage.removeItem(key);
    return localStorage.getItem(key) === null;
  } catch {
    return false;
  }
};
const readCombatPowerMarker = (campaignId: string, combatId: string): CombatPowerMarker | null => {
  try {
    const value = JSON.parse(
      localStorage.getItem(combatPowerMarkerKey(campaignId, combatId)) ?? "null",
    ) as Partial<CombatPowerMarker> | null;
    return value?.campaignId === campaignId &&
      value.combatId === combatId &&
      (value.phase === "ambiguous" || value.phase === "confirmed") &&
      directCombatPowerCommandRequestSchema.safeParse(value.command).success &&
      typeof value.startedAt === "string"
      ? (value as CombatPowerMarker)
      : null;
  } catch {
    return null;
  }
};
const writeCombatPowerMarker = (campaignId: string, combatId: string, value: CombatPowerMarker | null): boolean => {
  try {
    const key = combatPowerMarkerKey(campaignId, combatId);
    if (value) {
      const encoded = JSON.stringify(value);
      localStorage.setItem(key, encoded);
      return localStorage.getItem(key) === encoded;
    }
    localStorage.removeItem(key);
    return localStorage.getItem(key) === null;
  } catch {
    return false;
  }
};
const commandId = () => `combat-ui-${createClientId()}`;
const readCombatId = (campaignId: string, initial?: string) =>
  resourceIdSchema.safeParse(initial).success ? initial! : readStoredId(combatStorageKey(campaignId));

function publicRead(response: CombatActionCommandResponse): CombatReadResponse {
  const { round, currentCombatant, combatants, legalActions, revision } = response.combat;
  return { round, currentCombatant, combatants, legalActions, revision };
}

function OutcomeReceipt({ result, labels }: { result: CombatActionCommandResponse; labels: Map<string, string> }) {
  const { resolution, receipt } = result;
  const name = (id: string) => labels.get(id) ?? id;
  return (
    <section className="combat-receipt" aria-labelledby="combat-receipt-heading">
      <div className="combat-panel-heading">
        <h2 id="combat-receipt-heading">What happened</h2>
        <span>{resolution.kind}</span>
      </div>
      <dl>
        <div>
          <dt>Action</dt>
          <dd>{resolution.kind}</dd>
        </div>
        <div>
          <dt>Who</dt>
          <dd>{name(resolution.actingCombatantId)}</dd>
        </div>
        <div>
          <dt>Aimed at</dt>
          <dd>{resolution.targetIds.length ? resolution.targetIds.map(name).join(", ") : "Nobody"}</dd>
        </div>
        <div>
          <dt>Revision</dt>
          <dd>
            {receipt.revisionBefore} → {receipt.revisionAfter}
          </dd>
        </div>
        <div>
          <dt>Round</dt>
          <dd>
            {resolution.roundBefore} → {resolution.roundAfter}
          </dd>
        </div>
        <div>
          <dt>When</dt>
          <dd>{receipt.occurredAt}</dd>
        </div>
      </dl>
      {resolution.outcomes.length > 0 && (
        <ul>
          {resolution.outcomes.map((outcome, index) => (
            <li key={`${outcome.kind}-${outcome.targetId}-${index}`}>
              <strong>
                {name(resolution.actingCombatantId)} → {name(outcome.targetId)}:
              </strong>{" "}
              {outcome.kind === "damage" ? (
                <>
                  Hurt: {outcome.applied} {outcome.damageType} · health {outcome.hitPointsBefore} →{" "}
                  {outcome.hitPointsAfter} · {outcome.statusBefore} → {outcome.statusAfter}
                  {outcome.rulesetId && (
                    <>
                      {" "}
                      · {outcome.rulesetId} @ {outcome.rulesetVersion} · rolled {outcome.attackRoll} + bonus ={" "}
                      {outcome.attackTotal}, needed {outcome.armorClass}
                      {outcome.critical ? " · critical" : outcome.hit ? " · hit" : " · miss"}
                    </>
                  )}
                </>
              ) : outcome.kind === "survival" ? (
                <>
                  Fight to stay alive: {outcome.roll ? `d20 ${outcome.roll} · ` : ""}
                  {outcome.successes} successes, {outcome.failures} failures · {outcome.statusAfter}
                </>
              ) : outcome.kind === "status" ? (
                <>
                  Status: {outcome.statusBefore} → {outcome.statusAfter}
                </>
              ) : outcome.kind === "stand-up" ? (
                <>Back on their feet: used {outcome.movementCostFeet} feet of moving</>
              ) : (
                <>
                  Contest: {outcome.contest} · {outcome.success ? "success" : "failure"} · {outcome.attackerRoll} vs{" "}
                  {outcome.defenderRoll}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <details>
        <summary>Full details</summary>
        <pre>{JSON.stringify(result, null, 2)}</pre>
      </details>
    </section>
  );
}
function ConsumableReceipt({ result }: { result: UseConsumableCommandResult }) {
  return (
    <section className="combat-receipt" aria-labelledby="consumable-receipt-heading">
      <div className="combat-panel-heading">
        <h2 id="consumable-receipt-heading">Item used</h2>
        <span>use-consumable</span>
      </div>
      <dl>
        <div>
          <dt>Item</dt>
          <dd>{result.resolution.consumed.item.definitionId}</dd>
        </div>
        <div>
          <dt>How many</dt>
          <dd>{result.resolution.consumed.quantity}</dd>
        </div>
        <div>
          <dt>Cost</dt>
          <dd>{result.resolution.actionCost}</dd>
        </div>
        <div>
          <dt>Target</dt>
          <dd>{result.resolution.target.combatantId}</dd>
        </div>
        <div>
          <dt>Revision</dt>
          <dd>
            {result.receipt.revisionBefore} → {result.receipt.revisionAfter}
          </dd>
        </div>
      </dl>
      <ul>
        {result.resolution.outcome.settlements.map((settlement) => (
          <li key={settlement.effectOrdinal}>
            {settlement.kind}: {settlement.applied}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function CombatTrackerPage({
  api,
  campaignId,
  sessionId,
  actorRole = "gm",
  audience = "gm",
  controlledActorId,
  initialCombatId,
  onBack,
  onReturnToRoom,
  onUnavailable,
  focusHeadingRequest,
  embedded = false,
  blocked = false,
  onLockChange,
  onStateChange,
}: CombatTrackerPageProps) {
  const gmWorkspace = (actorRole === "owner" || actorRole === "gm") && audience === "gm";
  const playerWorkspace = actorRole === "player" && audience === "player";
  const observerWorkspace = !gmWorkspace && !playerWorkspace;
  const initialId = useMemo(() => readCombatId(campaignId, initialCombatId), [campaignId, initialCombatId]);
  const [encounters, setEncounters] = useState<EncounterPublic[]>([]);
  const [combatId, setCombatId] = useState(initialId);
  const [combatDraft, setCombatDraft] = useState(initialId);
  const initialActorId = resourceIdSchema.safeParse(controlledActorId).success
    ? controlledActorId!
    : gmWorkspace
      ? readStoredId(actorStorageKey(campaignId))
      : "";
  const [actorId, setActorId] = useState(initialActorId);
  const [actorDraft, setActorDraft] = useState(actorId);
  const [combat, setCombat] = useState<CombatReadResponse | null>(null);
  const [consumableActions, setConsumableActions] = useState<UseConsumableLegalAction[]>([]);
  const [combatPowerActions, setCombatPowerActions] = useState<DirectCombatPowerCandidate[]>([]);
  const [entries, setEntries] = useState<CombatLogEntryPublic[]>([]);
  const [rewards, setRewards] = useState<CombatRewardGrantPublic[]>([]);
  const [nextSequence, setNextSequence] = useState<number | null>(null);
  const [powers, setPowers] = useState<ActorPowersResponse | null>(null);
  const [effects, setEffects] = useState<ActorEffectsResponse | null>(null);
  const [wallet, setWallet] = useState<EconomyHttpWalletGetResponse | null>(null);
  const [phase, setPhase] = useState<"idle" | "loading" | "ready" | "failed">(initialId ? "loading" : "idle");
  const [stateError, setStateError] = useState("");
  const [logError, setLogError] = useState("");
  const [powerError, setPowerError] = useState("");
  const [effectError, setEffectError] = useState("");
  const [rewardError, setRewardError] = useState("");
  const [logLoading, setLogLoading] = useState(false);
  const [actorLoading, setActorLoading] = useState(false);
  const [marker, setMarkerState] = useState<ActionMarker | null>(() => readMarker(campaignId, initialId));
  const [confirmed, setConfirmed] = useState<CombatActionCommandResponse | null>(
    () => readMarker(campaignId, initialId)?.result ?? null,
  );
  const [powerMarker, setPowerMarkerState] = useState<PowerMarker | null>(() =>
    readPowerMarker(campaignId, embedded ? initialActorId : readStoredId(actorStorageKey(campaignId))),
  );
  const [powerResult, setPowerResult] = useState<ActorPowerCommandResponse | null>(
    () =>
      readPowerMarker(campaignId, embedded ? initialActorId : readStoredId(actorStorageKey(campaignId)))?.result ??
      null,
  );
  const [powerStatus, setPowerStatus] = useState("");
  const [consumableMarker, setConsumableMarkerState] = useState<ConsumableMarker | null>(() =>
    readConsumableMarker(campaignId, initialId),
  );
  const [consumableResult, setConsumableResult] = useState<UseConsumableCommandResult | null>(
    () => readConsumableMarker(campaignId, initialId)?.result ?? null,
  );
  const [consumableStatus, setConsumableStatus] = useState("");
  const [rewardMarker, setRewardMarkerState] = useState<RewardClaimMarker | null>(() =>
    readRewardMarker(campaignId, initialId),
  );
  const [enemyTurnMarker, setEnemyTurnMarkerState] = useState<EnemyTurnMarker | null>(() =>
    readEnemyTurnMarker(campaignId, initialId),
  );
  const [enemyTurnResult, setEnemyTurnResult] = useState<CombatActionCommandResponse | null>(
    () => readEnemyTurnMarker(campaignId, initialId)?.result ?? null,
  );
  const [combatPowerMarker, setCombatPowerMarkerState] = useState<CombatPowerMarker | null>(() =>
    readCombatPowerMarker(campaignId, initialId),
  );
  const [combatPowerResult, setCombatPowerResult] = useState<DirectCombatPowerCommandResponse | null>(
    () => readCombatPowerMarker(campaignId, initialId)?.result ?? null,
  );
  const [rewardStatus, setRewardStatus] = useState("");
  const [commandStatus, setCommandStatus] = useState("");
  const [inspected, setInspected] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const generationRef = useRef(0);
  const actorGenerationRef = useRef(0);
  const combatIdRef = useRef(combatId);
  const actorIdRef = useRef(actorId);
  const rewardMarkerRef = useRef(rewardMarker);
  const authorityRef = useRef(gmWorkspace ? 2 : playerWorkspace ? 1 : 0);
  combatIdRef.current = combatId;
  actorIdRef.current = actorId;
  rewardMarkerRef.current = rewardMarker;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;
  const [preparingCommand, setPreparingCommand] = useState(false);
  const stateChangeRef = useRef(onStateChange);
  stateChangeRef.current = onStateChange;
  const commandLocked = Boolean(
    marker ||
    powerMarker ||
    consumableMarker ||
    rewardMarker ||
    enemyTurnMarker ||
    combatPowerMarker ||
    preparingCommand,
  );
  useEffect(() => {
    onLockChange?.(!observerWorkspace && commandLocked);
  }, [commandLocked, observerWorkspace, onLockChange]);
  useEffect(() => () => onLockChange?.(false), [onLockChange]);
  useEffect(() => {
    if (combat) stateChangeRef.current?.();
  }, [combatId, combat?.revision]);

  const current = useCallback(
    (generation: number, id: string) =>
      mountedRef.current && generationRef.current === generation && combatIdRef.current === id,
    [],
  );
  const setMarker = useCallback(
    (next: ActionMarker | null, id = combatId): boolean => {
      const stored = writeMarker(campaignId, id, next);
      if (stored && mountedRef.current) setMarkerState(next);
      return stored;
    },
    [campaignId, combatId],
  );
  const clearRewardMarker = useCallback(
    (id: string) => {
      writeRewardMarker(campaignId, id, null);
      rewardMarkerRef.current = null;
      if (mountedRef.current) setRewardMarkerState(null);
    },
    [campaignId],
  );

  const loadCombat = useCallback(
    async (id: string, focusFailure = false) => {
      if (!resourceIdSchema.safeParse(id).success) return false;
      const generation = ++generationRef.current;
      setPhase("loading");
      setStateError("");
      setLogError("");
      setRewardError("");
      setLogLoading(true);
      const [stateRead, logRead, consumableRead, powerRead, rewardRead] = await Promise.allSettled([
        api.getCombat(id),
        api.getCombatLog(id, { afterSequence: 0, limit: 50 }),
        observerWorkspace ? Promise.resolve([]) : api.getConsumableActions(id),
        observerWorkspace ? Promise.resolve([]) : api.getCombatPowerActions(id),
        api.listRewards(id),
      ] as const);
      if (!current(generation, id)) return false;
      if (stateRead.status === "fulfilled") {
        setCombat(stateRead.value);
        setPhase("ready");
      } else {
        setStateError("The fight could not be brought up to date.");
        setPhase(combat ? "ready" : "failed");
        if (focusFailure) queueMicrotask(() => retryRef.current?.focus());
      }
      if (logRead.status === "fulfilled") {
        setEntries(logRead.value.entries);
        setNextSequence(logRead.value.nextAfterSequence);
      } else setLogError("What happened could not be loaded again. What is shown is unchanged.");
      if (consumableRead.status === "fulfilled") setConsumableActions(consumableRead.value);
      else {
        setConsumableActions([]);
        setStateError("The fight loaded, but the items you can use could not.");
      }
      if (powerRead.status === "fulfilled") setCombatPowerActions(powerRead.value);
      else setCombatPowerActions([]);
      if (rewardRead.status === "fulfilled") {
        const authoritativeCombat = stateRead.status === "fulfilled" ? stateRead.value : combat;
        const actorIds = new Set(
          authoritativeCombat?.combatants.flatMap((entry) => (entry.kind === "actor" ? [entry.actorId] : [])) ?? [],
        );
        const duplicateBundles =
          new Set(rewardRead.value.map((reward) => reward.rewardBundleId)).size !== rewardRead.value.length;
        if (duplicateBundles || rewardRead.value.some((reward) => !actorIds.has(reward.recipientActorId))) {
          setRewardError(
            "The rewards did not match this fight, so they are not shown. What was shown before is unchanged.",
          );
        } else {
          setRewards(rewardRead.value);
          const pending = rewardMarkerRef.current,
            bound =
              pending?.combatId === id
                ? rewardRead.value.find(
                    (reward) =>
                      reward.rewardBundleId === pending.rewardBundleId &&
                      reward.recipientActorId === pending.recipientActorId,
                  )
                : undefined;
          if (pending && bound?.claim.state === "claimed") {
            clearRewardMarker(id);
            setRewardStatus(
              bound.claim.rewardClaimId === pending.command.rewardClaimId
                ? "The reward is yours."
                : "Someone already took that reward.",
            );
          }
        }
      } else setRewardError("The rewards could not be loaded again. What is shown is unchanged.");
      setLogLoading(false);
      return (
        stateRead.status === "fulfilled" &&
        logRead.status === "fulfilled" &&
        consumableRead.status === "fulfilled" &&
        powerRead.status === "fulfilled" &&
        rewardRead.status === "fulfilled"
      );
    },
    [api, clearRewardMarker, combat, current, observerWorkspace],
  );

  const loadActor = useCallback(
    async (id: string): Promise<boolean> => {
      if (!resourceIdSchema.safeParse(id).success) return false;
      const generation = ++actorGenerationRef.current;
      setActorLoading(true);
      setPowerError("");
      setEffectError("");
      const [powerRead, effectRead, resourceRead, walletRead] = await Promise.allSettled([
        api.getPowers(id),
        api.getEffects(id),
        api.getResources(campaignId, id),
        api.getWallet(campaignId, id),
      ] as const);
      if (!mountedRef.current || generation !== actorGenerationRef.current || id !== actorIdRef.current) return false;
      if (powerRead.status === "fulfilled") setPowers(powerRead.value);
      else setPowerError("Your powers could not be loaded again. What is shown is unchanged.");
      if (effectRead.status === "fulfilled") setEffects(effectRead.value);
      else setEffectError("What is affecting your hero could not be loaded again. What is shown is unchanged.");
      if (walletRead.status === "fulfilled") setWallet(walletRead.value);
      setActorLoading(false);
      return (
        powerRead.status === "fulfilled" &&
        effectRead.status === "fulfilled" &&
        resourceRead.status === "fulfilled" &&
        walletRead.status === "fulfilled"
      );
    },
    [api, campaignId],
  );

  useEffect(() => {
    mountedRef.current = true;
    void api
      .listEncounters(campaignId)
      .then((value) => {
        if (!mountedRef.current) return;
        const available = value.encounters.filter(
          (encounter) => encounter.combatId !== null && (!embedded || encounter.sessionId === sessionId),
        );
        setEncounters(available);
        if (combatId && available.some((encounter) => encounter.combatId === combatId)) void loadCombat(combatId);
        else if (embedded && available.filter((encounter) => encounter.status === "active").length === 1) {
          const id = available.find((encounter) => encounter.status === "active")!.combatId!;
          openLifecycleCombat(id);
        } else {
          combatIdRef.current = "";
          setCombatId("");
          setCombatDraft("");
          writeStoredId(combatStorageKey(campaignId), "");
          setPhase("idle");
        }
      })
      .catch(() => {
        if (mountedRef.current) {
          setStateError("The fights could not be loaded.");
          setPhase("failed");
        }
      });
    if (actorId && !observerWorkspace) void loadActor(actorId);
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
      actorGenerationRef.current += 1;
    };
    // Route identity initializes this component; explicit forms handle changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const next = gmWorkspace ? 2 : playerWorkspace ? 1 : 0;
    if (next < authorityRef.current) {
      generationRef.current += 1;
      actorGenerationRef.current += 1;
      setMarkerState(null);
      setConfirmed(null);
      setPowerMarkerState(null);
      setPowerResult(null);
      setConsumableMarkerState(null);
      setConsumableResult(null);
      setRewardMarkerState(null);
      rewardMarkerRef.current = null;
      setEnemyTurnMarkerState(null);
      setEnemyTurnResult(null);
      setCombatPowerMarkerState(null);
      setCombatPowerResult(null);
      setCommandStatus("");
      setPowerStatus("");
      setConsumableStatus("");
      setRewardStatus("");
      setConsumableActions([]);
      setCombatPowerActions([]);
      setPowers(null);
      setEffects(null);
      setWallet(null);
      setInspected(null);
      if (!gmWorkspace) {
        const nextActor = resourceIdSchema.safeParse(controlledActorId).success ? controlledActorId! : "";
        actorIdRef.current = nextActor;
        setActorId(nextActor);
        setActorDraft(nextActor);
      }
    }
    authorityRef.current = next;
  }, [gmWorkspace, playerWorkspace]);
  useEffect(() => {
    if ((phase === "ready" || phase === "idle" || phase === "failed") && focusHeadingRequest !== undefined)
      queueMicrotask(() => headingRef.current?.focus());
  }, [focusHeadingRequest, phase]);

  function connectCombat(event: FormEvent) {
    event.preventDefault();
    if (!resourceIdSchema.safeParse(combatDraft).success) return;
    if (!encounters.some((encounter) => encounter.combatId === combatDraft)) return;
    generationRef.current += 1;
    combatIdRef.current = combatDraft;
    setCombatId(combatDraft);
    writeStoredId(combatStorageKey(campaignId), combatDraft);
    setCombat(null);
    setEntries([]);
    setRewards([]);
    setNextSequence(null);
    const restored = readMarker(campaignId, combatDraft);
    setMarkerState(restored);
    setConfirmed(restored?.result ?? null);
    setCommandStatus("");
    const restoredConsumable = readConsumableMarker(campaignId, combatDraft);
    setConsumableMarkerState(restoredConsumable);
    setConsumableResult(restoredConsumable?.result ?? null);
    setConsumableStatus("");
    const restoredReward = readRewardMarker(campaignId, combatDraft);
    rewardMarkerRef.current = restoredReward;
    setRewardMarkerState(restoredReward);
    setRewardStatus("");
    const restoredEnemyTurn = readEnemyTurnMarker(campaignId, combatDraft);
    setEnemyTurnMarkerState(restoredEnemyTurn);
    setEnemyTurnResult(restoredEnemyTurn?.result ?? null);
    const restoredCombatPower = readCombatPowerMarker(campaignId, combatDraft);
    setCombatPowerMarkerState(restoredCombatPower);
    setCombatPowerResult(restoredCombatPower?.result ?? null);
    // State publication is asynchronous, so this direct read is bound to the submitted exact ID.
    queueMicrotask(() => {
      if (mountedRef.current) void loadCombat(combatDraft);
    });
  }
  function connectActor(event: FormEvent) {
    event.preventDefault();
    if (!resourceIdSchema.safeParse(actorDraft).success) return;
    actorGenerationRef.current += 1;
    actorIdRef.current = actorDraft;
    setActorId(actorDraft);
    writeStoredId(actorStorageKey(campaignId), actorDraft);
    setPowers(null);
    setEffects(null);
    setWallet(null);
    const restored = readPowerMarker(campaignId, actorDraft);
    setPowerMarkerState(restored);
    setPowerResult(restored?.result ?? null);
    setPowerStatus("");
    queueMicrotask(() => {
      if (mountedRef.current) void loadActor(actorDraft);
    });
  }
  function openLifecycleCombat(id: string) {
    setCombatDraft(id);
    combatIdRef.current = id;
    setCombatId(id);
    writeStoredId(combatStorageKey(campaignId), id);
    setCombat(null);
    setEntries([]);
    setRewards([]);
    setNextSequence(null);
    const action = readMarker(campaignId, id);
    setMarkerState(action);
    setConfirmed(action?.result ?? null);
    setConsumableMarkerState(readConsumableMarker(campaignId, id));
    setConsumableResult(null);
    const reward = readRewardMarker(campaignId, id);
    rewardMarkerRef.current = reward;
    setRewardMarkerState(reward);
    setEnemyTurnMarkerState(readEnemyTurnMarker(campaignId, id));
    setEnemyTurnResult(null);
    setCombatPowerMarkerState(readCombatPowerMarker(campaignId, id));
    setCombatPowerResult(null);
    queueMicrotask(() => {
      if (mountedRef.current) void loadCombat(id);
    });
  }
  async function refreshRoomEncounters() {
    try {
      const value = await api.listEncounters(campaignId);
      if (!mountedRef.current) return;
      setEncounters(value.encounters.filter((entry) => entry.sessionId === sessionId && entry.combatId !== null));
      if (combatId) await loadCombat(combatId);
    } catch {
      if (mountedRef.current) setStateError("The fights here could not be loaded again.");
    }
  }
  async function loadMoreLog() {
    if (!combatId || nextSequence === null || logLoading) return;
    const cursor = nextSequence;
    setLogLoading(true);
    setLogError("");
    try {
      const page = await api.getCombatLog(combatId, { afterSequence: cursor, limit: 50 });
      if (!mountedRef.current || combatIdRef.current !== combatId) return;
      setEntries((currentEntries) => [
        ...currentEntries,
        ...page.entries.filter((entry) => !currentEntries.some((old) => old.sequence === entry.sequence)),
      ]);
      setNextSequence(page.nextAfterSequence);
    } catch {
      if (mountedRef.current) setLogError("Later moves could not be loaded.");
    } finally {
      if (mountedRef.current) setLogLoading(false);
    }
  }
  async function submitAction(action: CombatLegalAction, targetIds: string[]) {
    if (blockedRef.current || (embedded && commandLocked)) return;
    const playerOwnTurn =
      playerWorkspace &&
      combat?.combatants.some(
        (entry) =>
          entry.kind === "actor" &&
          entry.actorId === controlledActorId &&
          entry.combatantId === combat.currentCombatant,
      );
    if (
      (!gmWorkspace && !playerOwnTurn) ||
      !combat ||
      marker ||
      rewardMarker ||
      !action.targetIds.every((id) => combat.combatants.some((entry) => entry.combatantId === id)) ||
      targetIds.some((id) => !action.targetIds.includes(id))
    )
      return;
    const command: CombatActionCommandRequest = {
      legalActionId: action.legalActionId,
      targetIds,
      choices: [],
      expectedRevision: combat.revision,
      idempotencyKey: commandId(),
    };
    const pending: ActionMarker = {
      campaignId,
      combatId,
      operation: "action",
      phase: "ambiguous",
      command,
      actionKind: action.kind,
      startedAt: new Date().toISOString(),
    };
    if (!setMarker(pending)) {
      setCommandStatus(
        "Your move was not sent: this browser could not save a safety note. Allow this site to store data and try again.",
      );
      return;
    }
    setConfirmed(null);
    setCommandStatus("Sending your move…");
    try {
      const result = await api.resolveAction(combatId, command);
      const complete: ActionMarker = { ...pending, phase: "confirmed", result };
      if (!setMarker(complete)) {
        if (mountedRef.current)
          setCommandStatus(
            "Your move was answered, but this browser could not save that. It will not be sent again. Press Check on my move.",
          );
        return;
      }
      if (!mountedRef.current) return;
      setMarkerState(complete);
      setConfirmed(result);
      setCombat(publicRead(result));
      setCommandStatus("Done. Bringing the fight up to date…");
      const refreshed = await loadCombat(combatId);
      if (!mountedRef.current) return;
      if (refreshed && setMarker(null)) {
        setCommandStatus("Done. The fight is up to date.");
      } else if (refreshed)
        setCommandStatus("Done, but this browser still holds your move. Press Check on my move before the next one.");
      else setCommandStatus("Done, but the fight is not fully up to date. Press Check on my move before the next one.");
    } catch {
      if (mountedRef.current)
        setCommandStatus(
          "It is not clear whether your move went through. It will not be sent again. Press Check on my move.",
        );
    }
  }
  async function reconcile() {
    if (!combatId || !marker) return;
    setCommandStatus("Checking on your move…");
    try {
      const found = await api.getCommandResult(campaignId, combatId, marker.command.idempotencyKey);
      if (!mountedRef.current || found.operation !== "action") return;
      setConfirmed(found.result);
      setCombat(publicRead(found.result));
      const refreshed = await loadCombat(combatId, true);
      if (!mountedRef.current) return;
      if (refreshed && setMarker(null)) {
        setCommandStatus("Your move went through. The fight is up to date.");
      } else if (refreshed)
        setCommandStatus("Your move went through, but this browser still holds it. Try again in a moment.");
      else setCommandStatus("Your move went through, but the fight is not fully up to date. Check again in a moment.");
    } catch {
      if (mountedRef.current)
        setCommandStatus("It is still not clear whether your move went through. Check again in a moment.");
    }
  }

  async function submitEnemyTurn() {
    if (blockedRef.current || (embedded && commandLocked)) return;
    if (
      !gmWorkspace ||
      !combat ||
      enemyTurnMarker ||
      marker ||
      consumableMarker ||
      rewardMarker ||
      combat.combatants.find((entry) => entry.combatantId === combat.currentCombatant)?.kind !== "enemy"
    )
      return;
    const command: CombatEnemyTurnCommandRequest = { expectedRevision: combat.revision, idempotencyKey: commandId() };
    const pending: EnemyTurnMarker = {
      campaignId,
      combatId,
      phase: "ambiguous",
      command,
      startedAt: new Date().toISOString(),
    };
    if (!writeEnemyTurnMarker(campaignId, combatId, pending)) {
      setCommandStatus(
        "Enemy turn was not submitted because its durable safety lock could not be stored. Enable local storage and try again.",
      );
      return;
    }
    setEnemyTurnMarkerState(pending);
    setEnemyTurnResult(null);
    setCommandStatus("Enemy turn submitted once. Automatic replay is disabled.");
    try {
      const result = await (api.resolveEnemyTurn ?? resolveCombatEnemyTurn)(combatId, command),
        complete: EnemyTurnMarker = { ...pending, phase: "confirmed", result };
      if (!writeEnemyTurnMarker(campaignId, combatId, complete)) {
        if (mountedRef.current)
          setCommandStatus(
            "Enemy turn response arrived, but durable confirmation could not be stored. No POST will be retried; refresh authoritative state.",
          );
        return;
      }
      if (!mountedRef.current) return;
      setEnemyTurnMarkerState(complete);
      setEnemyTurnResult(result);
      setCombat(publicRead(result));
      const refreshed = await loadCombat(combatId);
      if (!mountedRef.current) return;
      if (refreshed) {
        writeEnemyTurnMarker(campaignId, combatId, null);
        setEnemyTurnMarkerState(null);
        setCommandStatus("Enemy turn confirmed; authoritative combat state and log refreshed.");
      } else setCommandStatus("Enemy turn confirmed, but refresh is partial. The receipt and lock are preserved.");
    } catch {
      if (mountedRef.current)
        setCommandStatus(
          "Enemy turn delivery is ambiguous. It will not be replayed; refresh authoritative state while the lock remains.",
        );
    }
  }
  async function reconcileEnemyTurn() {
    if (!enemyTurnMarker) return;
    setCommandStatus("Refreshing authoritative combat state and log; no enemy turn will be replayed.");
    const refreshed = await loadCombat(combatId, true);
    if (!mountedRef.current) return;
    // Command-result reads identify only an action, not this server-owned endpoint or request frame.
    setCommandStatus(
      refreshed
        ? "Authoritative combat state refreshed, but this enemy-turn delivery cannot be proven exact. The lock remains and no POST was replayed."
        : "Authoritative refresh was partial. The enemy-turn lock remains and no POST was replayed.",
    );
  }

  async function submitConsumable(action: UseConsumableLegalAction) {
    if (blockedRef.current || preparingCommand || (embedded && commandLocked)) return;
    const playerCombatant = playerWorkspace
      ? combat?.combatants.find((entry) => entry.kind === "actor" && entry.actorId === controlledActorId)
      : null;
    if (
      observerWorkspace ||
      (playerWorkspace &&
        (!playerCombatant ||
          playerCombatant.combatantId !== combat?.currentCombatant ||
          action.actingCombatantId !== playerCombatant.combatantId)) ||
      !combat ||
      marker ||
      consumableMarker ||
      rewardMarker ||
      action.quantity !== 1 ||
      action.actionCost !== "action"
    )
      return;
    const acting = combat.combatants.find((entry) => entry.combatantId === action.actingCombatantId),
      target = combat.combatants.find((entry) => entry.combatantId === action.target.combatantId);
    if (acting?.kind !== "actor" || !target || action.target.actorBacked !== (target.kind === "actor")) return;
    setPreparingCommand(true);
    setConsumableStatus("Getting ready…");
    try {
      const actingState = await api.getResources(campaignId, acting.actorId);
      const targetState =
        target.kind !== "actor"
          ? null
          : target.actorId === acting.actorId
            ? actingState
            : await api.getResources(campaignId, target.actorId);
      if (!mountedRef.current || combatIdRef.current !== combatId || blockedRef.current) return;
      const command: UseConsumableCommandRequest = {
        legalActionId: action.legalActionId,
        inventoryEntryId: action.inventoryEntryId,
        item: action.item,
        quantity: 1,
        targetCombatantId: action.target.combatantId,
        targetActorBacked: action.target.actorBacked,
        expectedCombatRevision: combat.revision,
        expectedActingM15Revision: actingState.revision,
        expectedTargetM15Revision: targetState?.revision ?? null,
        idempotencyKey: commandId(),
      };
      const pending: ConsumableMarker = {
        campaignId,
        combatId,
        phase: "ambiguous",
        command,
        startedAt: new Date().toISOString(),
      };
      if (!writeConsumableMarker(campaignId, combatId, pending)) {
        setConsumableStatus(
          "The item was not used: this browser could not save a safety note. Allow this site to store data and try again.",
        );
        return;
      }
      setConsumableMarkerState(pending);
      setConsumableResult(null);
      setConsumableStatus("Using the item…");
      try {
        const result = await api.useConsumable(combatId, command),
          confirmedMarker: ConsumableMarker = { ...pending, phase: "confirmed", result };
        if (!writeConsumableMarker(campaignId, combatId, confirmedMarker)) {
          if (mountedRef.current)
            setConsumableStatus(
              "The item was answered, but this browser could not save that. It will not be used again. Press Check on the item.",
            );
          return;
        }
        if (!mountedRef.current) return;
        setConsumableMarkerState(confirmedMarker);
        setConsumableResult(result);
        const refreshed = await loadCombat(combatId);
        if (!mountedRef.current) return;
        if (refreshed) {
          writeConsumableMarker(campaignId, combatId, null);
          setConsumableMarkerState(null);
          setConsumableStatus("Item used. The fight is up to date.");
        } else setConsumableStatus("Item used, but the fight is not fully up to date. Press Check on the item.");
      } catch (error) {
        if (!mountedRef.current) return;
        if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
          writeConsumableMarker(campaignId, combatId, null);
          setConsumableMarkerState(null);
          setConsumableStatus("The item could not be used. Nothing changed.");
          void loadCombat(combatId);
        } else
          setConsumableStatus(
            "It is not clear whether the item was used. It will not be used again. Press Check on the item.",
          );
      }
    } catch {
      if (mountedRef.current) setConsumableStatus("Your hero could not be loaded, so the item was not used.");
    } finally {
      if (mountedRef.current) setPreparingCommand(false);
    }
  }
  async function submitCombatPower(action: DirectCombatPowerCandidate) {
    if (blockedRef.current || (embedded && commandLocked)) return;
    const playerOwnTurn =
      playerWorkspace &&
      combat?.combatants.some(
        (entry) =>
          entry.kind === "actor" &&
          entry.actorId === controlledActorId &&
          entry.combatantId === combat.currentCombatant,
      );
    if (
      (!gmWorkspace && !playerOwnTurn) ||
      !combat ||
      marker ||
      consumableMarker ||
      rewardMarker ||
      combatPowerMarker ||
      observerWorkspace
    )
      return;
    const command: DirectCombatPowerCommandRequest = {
      legalActionId: action.legalActionId,
      expectedCombatRevision: action.revisions.combat,
      expectedSourceM15Revision: action.revisions.sourceM15,
      expectedSourceM16Revision: action.revisions.sourceM16,
      expectedTargetM15Revision: action.revisions.targetM15,
      expectedTargetM16Revision: action.revisions.targetM16,
      idempotencyKey: commandId(),
    };
    const pending: CombatPowerMarker = {
      campaignId,
      combatId,
      phase: "ambiguous",
      command,
      startedAt: new Date().toISOString(),
    };
    if (!writeCombatPowerMarker(campaignId, combatId, pending)) {
      setCommandStatus(
        "The power was not used: this browser could not save a safety note. Allow this site to store data and try again.",
      );
      return;
    }
    setCombatPowerMarkerState(pending);
    setCombatPowerResult(null);
    setCommandStatus("Using the power…");
    try {
      const result = await api.useCombatPower(combatId, command),
        complete: CombatPowerMarker = { ...pending, phase: "confirmed", result };
      if (!writeCombatPowerMarker(campaignId, combatId, complete)) {
        if (mountedRef.current)
          setCommandStatus(
            "The power was answered, but this browser could not save that. It will not be used again. Press Check on the power.",
          );
        return;
      }
      if (!mountedRef.current) return;
      setCombatPowerMarkerState(complete);
      setCombatPowerResult(result);
      setCommandStatus("Power used. Bringing the fight up to date…");
      const refreshed = await loadCombat(combatId);
      if (!mountedRef.current) return;
      if (refreshed && writeCombatPowerMarker(campaignId, combatId, null)) {
        setCombatPowerMarkerState(null);
        setCommandStatus("Power used. The fight is up to date.");
      } else setCommandStatus("Power used, but the fight is not fully up to date. Press Check on the power.");
    } catch (error) {
      if (!mountedRef.current) return;
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
        writeCombatPowerMarker(campaignId, combatId, null);
        setCombatPowerMarkerState(null);
        setCommandStatus("The power could not be used. Nothing changed.");
        void loadCombat(combatId);
      } else
        setCommandStatus(
          "It is not clear whether the power was used. It will not be used again. Press Check on the power.",
        );
    }
  }
  async function reconcileCombatPower() {
    if (!combatPowerMarker || observerWorkspace) return;
    setCommandStatus("Checking on the power…");
    try {
      const result = await api.getCombatPowerResult(combatId, combatPowerMarker.command);
      if (!mountedRef.current || combatIdRef.current !== combatId) return;
      setCombatPowerResult(result);
      const refreshed = await loadCombat(combatId, true);
      if (!mountedRef.current) return;
      if (refreshed && writeCombatPowerMarker(campaignId, combatId, null)) {
        setCombatPowerMarkerState(null);
        setCommandStatus("The power was used. The fight is up to date.");
      } else setCommandStatus("The power was used, but the fight is not fully up to date. Check again in a moment.");
    } catch {
      if (mountedRef.current)
        setCommandStatus("It is still not clear whether the power was used. Check again in a moment.");
    }
  }
  async function reconcileConsumable() {
    if (!consumableMarker) return;
    setConsumableStatus("Checking on the item…");
    try {
      const result = await api.getConsumableResult(combatId, consumableMarker.command);
      if (!mountedRef.current) return;
      setConsumableResult(result);
      const refreshed = await loadCombat(combatId, true);
      if (!mountedRef.current) return;
      if (refreshed) {
        writeConsumableMarker(campaignId, combatId, null);
        setConsumableMarkerState(null);
        setConsumableStatus("The item was used. The fight is up to date.");
      } else setConsumableStatus("The item was used, but the fight is not fully up to date. Check again in a moment.");
    } catch {
      if (mountedRef.current)
        setConsumableStatus("It is still not clear whether the item was used. Check again in a moment.");
    }
  }

  async function reconcileRewardClaim(definitiveRejection = false) {
    const pending = rewardMarkerRef.current;
    if (!pending || pending.combatId !== combatId) return;
    setRewardStatus("Checking on the reward…");
    try {
      const exact = await api.getRewardClaimResult(
        campaignId,
        combatId,
        pending.rewardBundleId,
        pending.recipientActorId,
        pending.command,
      );
      if (!mountedRef.current || combatIdRef.current !== combatId) return;
      clearRewardMarker(combatId);
      setRewards((currentRewards) =>
        currentRewards.map((reward) => (reward.rewardBundleId === exact.reward.rewardBundleId ? exact.reward : reward)),
      );
      setRewardStatus("The reward is yours. Bringing your purse up to date…");
      const [combatRefreshed, walletRefreshed] = await Promise.all([
        loadCombat(combatId, true),
        actorIdRef.current === pending.recipientActorId
          ? loadActor(pending.recipientActorId)
          : api.getWallet(campaignId, pending.recipientActorId).then(
              () => true,
              () => false,
            ),
      ]);
      if (!mountedRef.current) return;
      // An immutable settlement receipt is stronger than a lagging generic unclaimed projection.
      setRewards((currentRewards) =>
        currentRewards.map((reward) => (reward.rewardBundleId === exact.reward.rewardBundleId ? exact.reward : reward)),
      );
      setRewardStatus(
        combatRefreshed && walletRefreshed
          ? "The reward is yours, and your purse is up to date."
          : "The reward is yours, but your purse may not be up to date yet.",
      );
      return;
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) {
        if (mountedRef.current)
          setRewardStatus("It is still not clear whether you got the reward. Check again in a moment.");
        return;
      }
    }
    setRewardStatus("Still checking on the reward…");
    try {
      const [currentCombat, currentRewards] = await Promise.all([api.getCombat(combatId), api.listRewards(combatId)]);
      if (!mountedRef.current || combatIdRef.current !== combatId) return;
      const actorIds = new Set(
        currentCombat.combatants.flatMap((entry) => (entry.kind === "actor" ? [entry.actorId] : [])),
      );
      if (
        new Set(currentRewards.map((reward) => reward.rewardBundleId)).size !== currentRewards.length ||
        currentRewards.some((reward) => !actorIds.has(reward.recipientActorId))
      )
        throw new Error("reward binding mismatch");
      setCombat(currentCombat);
      setRewards(currentRewards);
      const bound = currentRewards.find(
        (reward) =>
          reward.rewardBundleId === pending.rewardBundleId && reward.recipientActorId === pending.recipientActorId,
      );
      if (bound?.claim.state === "claimed") {
        clearRewardMarker(combatId);
        const walletRefreshed =
          actorIdRef.current === pending.recipientActorId ? await loadActor(pending.recipientActorId) : false;
        if (!mountedRef.current) return;
        setRewardStatus(
          `${bound.claim.rewardClaimId === pending.command.rewardClaimId ? "The reward is yours." : "Someone already took that reward."}${actorIdRef.current === pending.recipientActorId ? (walletRefreshed ? " Your purse is up to date." : " Your purse may not be up to date yet.") : ""}`,
        );
      } else if (definitiveRejection) {
        clearRewardMarker(combatId);
        setRewardStatus("The reward could not be taken. It is still there: you can try again.");
      } else
        setRewardStatus(
          "The reward is still there, but it is not clear what happened to your try. Check again in a moment.",
        );
    } catch {
      if (mountedRef.current) setRewardStatus("The reward could not be checked just now. Check again in a moment.");
    }
  }

  async function submitRewardClaim(reward: CombatRewardGrantPublic) {
    if (blockedRef.current || (embedded && commandLocked)) return;
    const currentReward = rewards.find(
      (value) => value.rewardBundleId === reward.rewardBundleId && value.recipientActorId === reward.recipientActorId,
    );
    const actorBound = combat?.combatants.some(
      (entry) => entry.kind === "actor" && entry.actorId === reward.recipientActorId,
    );
    if (
      observerWorkspace ||
      !combat ||
      rewardMarkerRef.current ||
      currentReward?.claim.state !== "unclaimed" ||
      !actorBound ||
      actorId !== reward.recipientActorId
    )
      return;
    const command: CombatRewardClaimRequest = {
      rewardClaimId: commandId(),
      expectedRevision: combat.revision,
      idempotencyKey: commandId(),
    };
    const pending: RewardClaimMarker = {
      campaignId,
      combatId,
      rewardBundleId: reward.rewardBundleId,
      recipientActorId: reward.recipientActorId,
      phase: "ambiguous",
      command,
      startedAt: new Date().toISOString(),
    };
    if (!writeRewardMarker(campaignId, combatId, pending)) {
      setRewardStatus(
        "The reward was not taken: this browser could not save a safety note. Allow this site to store data and try again.",
      );
      return;
    }
    rewardMarkerRef.current = pending;
    setRewardMarkerState(pending);
    setRewardStatus("Taking the reward…");
    try {
      const result = await api.claimReward(combatId, reward.rewardBundleId, reward.recipientActorId, command);
      const confirmedMarker: RewardClaimMarker = { ...pending, phase: "confirmed", result };
      if (!writeRewardMarker(campaignId, combatId, confirmedMarker)) {
        if (mountedRef.current)
          setRewardStatus(
            "The reward was answered, but this browser could not save that. It will not be tried again. Press Check on the reward.",
          );
        return;
      }
      if (!mountedRef.current) return;
      rewardMarkerRef.current = confirmedMarker;
      setRewardMarkerState(confirmedMarker);
      setRewards((currentRewards) =>
        currentRewards.map((value) => (value.rewardBundleId === result.reward.rewardBundleId ? result.reward : value)),
      );
      setRewardStatus("The reward is yours. Bringing your purse up to date…");
      const [combatRefreshed, walletRefreshed] = await Promise.all([
        loadCombat(combatId),
        loadActor(reward.recipientActorId),
      ]);
      if (!mountedRef.current) return;
      setRewardStatus(
        combatRefreshed && walletRefreshed
          ? "The reward is yours, and your purse is up to date."
          : "The reward is yours, but the rewards are not fully up to date. Press Check on the reward before taking another.",
      );
    } catch (error) {
      if (!mountedRef.current) return;
      if (error instanceof ApiError && error.status === 409) {
        setRewardStatus("Something changed just then. Checking on the reward…");
        await reconcileRewardClaim(true);
      } else if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
        clearRewardMarker(combatId);
        setRewardStatus("The reward could not be taken. Loading the rewards again…");
        void loadCombat(combatId);
      } else setRewardStatus("It is not clear whether you got the reward. Press Check on the reward.");
    }
  }

  async function submitPower(plan: ActorPowersResponse["legalCommands"][number], targetIds: string[]) {
    if (blockedRef.current || (embedded && commandLocked)) return;
    if (observerWorkspace || !powers || !actorId || powerMarker) return;
    const command: ActorPowerCommandRequest = {
      powerRef: plan.powerRef,
      targetIds,
      choices: [],
      expectedRevision: powers.revision,
      idempotencyKey: commandId(),
    };
    const pending: PowerMarker = {
      campaignId,
      actorId,
      phase: "ambiguous",
      command,
      startedAt: new Date().toISOString(),
    };
    writePowerMarker(campaignId, actorId, pending);
    setPowerMarkerState(pending);
    setPowerResult(null);
    setPowerStatus("Using the power…");
    try {
      const result = await api.usePower(actorId, command);
      const complete: PowerMarker = { ...pending, phase: "confirmed", result };
      writePowerMarker(campaignId, actorId, complete);
      if (!mountedRef.current) return;
      setPowerMarkerState(complete);
      setPowerResult(result);
      const refreshed = await loadActor(actorId);
      if (!mountedRef.current) return;
      if (refreshed) {
        writePowerMarker(campaignId, actorId, null);
        setPowerMarkerState(null);
        setPowerStatus("Power used. Your hero is up to date.");
      } else setPowerStatus("Power used, but your hero is not fully up to date. Press Check on my hero.");
    } catch {
      if (mountedRef.current) setPowerStatus("It is not clear whether the power was used. It will not be used again.");
    }
  }

  const labels = useMemo(
    () =>
      new Map(
        combat?.combatants.map((entry, index) => [
          entry.combatantId,
          entry.displayName ?? (entry.kind === "actor" ? `Ally ${index + 1}` : `Enemy ${index + 1}`),
        ]) ?? [],
      ),
    [combat],
  );
  const inspectedCombatant = combat?.combatants.find((entry) => entry.combatantId === inspected) ?? null;
  const currentEnemy =
    combat?.combatants.find((entry) => entry.combatantId === combat.currentCombatant)?.kind === "enemy";
  const controlledCombatant =
    combat?.combatants.find((entry) => entry.kind === "actor" && entry.actorId === controlledActorId) ?? null;
  const playerTurn = playerWorkspace && controlledCombatant?.combatantId === combat?.currentCombatant;
  const visibleLegalActions = gmWorkspace || playerTurn ? (combat?.legalActions ?? []) : [];
  const visibleConsumables = gmWorkspace
    ? consumableActions
    : playerTurn && controlledCombatant
      ? consumableActions.filter((action) => action.actingCombatantId === controlledCombatant.combatantId)
      : [];
  const visibleCombatPowers = gmWorkspace || playerTurn ? combatPowerActions : [];
  const activeEncounter = encounters.find(
    (encounter) => encounter.combatId === combatId && encounter.sessionId === sessionId,
  );
  const tacticalApi =
    api.getTacticalMap && api.generateTacticalMap && api.previewTacticalMapMove && api.moveTacticalMapToken
      ? (api as TacticalMapPanelApi)
      : null;
  const showMap =
    !embedded &&
    !observerWorkspace &&
    tacticalApi &&
    combat &&
    activeEncounter &&
    controlledCombatant &&
    resourceIdSchema.safeParse(sessionId).success &&
    resourceIdSchema.safeParse(controlledActorId).success;
  const Container = embedded ? "fieldset" : "main";
  const Heading = embedded ? "h2" : "h1";

  return (
    <Container
      disabled={embedded ? blocked : undefined}
      className={embedded ? "atlas-combat-embedded" : "combat-page"}
      aria-labelledby="combat-heading"
    >
      <div className="combat-shell">
        <header className="combat-header">
          <div>
            {!embedded && (
              <button type="button" className="back-link" onClick={onReturnToRoom ?? onBack}>
                ← {onReturnToRoom ? "Back to the story" : "Back"}
              </button>
            )}
            <p className="eyebrow">{embedded ? "Combat & rewards" : "LIVE SERVER COMBAT"}</p>
            <Heading ref={headingRef} tabIndex={-1} id="combat-heading">
              {embedded ? "The fight" : "Combat tracker"}
            </Heading>
          </div>
          {combat && (
            <div className="combat-round">
              <span>Round</span>
              <strong>{combat.round}</strong>
              {combat.goal && <small className="combat-goal">At stake: {combat.goal}</small>}
              {!embedded && <small>Revision {combat.revision}</small>}
            </div>
          )}
        </header>
        {embedded && (
          <p>
            {blocked
              ? "You cannot act in the fight right now. Something else must finish first, or you are only watching."
              : "Choose moves and take rewards here. To move your hero, use the Map."}
          </p>
        )}
        {embedded && (
          <button type="button" onClick={() => void refreshRoomEncounters()}>
            Look for fights again
          </button>
        )}
        {(embedded || gmWorkspace) && (!initialCombatId || !combatId) && (
          <form className="combat-binding" onSubmit={connectCombat}>
            <label>
              Campaign encounter
              <select value={combatDraft} onChange={(event) => setCombatDraft(event.target.value)}>
                <option value="">Choose a fight</option>
                {encounters.map((encounter) => (
                  <option key={encounter.encounterId} value={encounter.combatId ?? ""}>
                    {encounter.name} · {encounter.status}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="submit"
              className="ghost"
              disabled={!encounters.some((encounter) => encounter.combatId === combatDraft) || commandLocked}
            >
              Load combat
            </button>
            <p>Combat identity comes only from this {embedded ? "room's" : "campaign's"} authorized encounter list.</p>
          </form>
        )}
        {gmWorkspace && !enemyTurnMarker && (
          <EncounterLifecyclePanel
            campaignId={campaignId}
            sessionId={embedded ? sessionId : undefined}
            api={api}
            onCombatReady={openLifecycleCombat}
            onRewards={(result) => {
              if (result.encounter.combatId) openLifecycleCombat(result.encounter.combatId);
              setRewards(result.rewards);
            }}
          />
        )}
        {!observerWorkspace && marker && (
          <section className={`combat-lock ${marker.phase === "ambiguous" ? "is-warning" : ""}`} role="alert">
            <p>
              <strong>
                {marker.phase === "confirmed"
                  ? "Your move went through. The fight is catching up"
                  : "Not sure your move went through"}
                .
              </strong>{" "}
              {marker.actionKind} was sent once, at {marker.startedAt}. Check on it before your next move: it will not
              be sent again.
            </p>
            <button type="button" className="ghost" onClick={() => void reconcile()}>
              Check on my move
            </button>
          </section>
        )}
        {!observerWorkspace && commandStatus && (
          <p className="combat-command-status" role="status">
            {commandStatus}
          </p>
        )}
        {!observerWorkspace && confirmed && <OutcomeReceipt result={confirmed} labels={labels} />}
        {gmWorkspace && enemyTurnMarker && (
          <section className={`combat-lock ${enemyTurnMarker.phase === "ambiguous" ? "is-warning" : ""}`} role="alert">
            <p>
              <strong>
                {enemyTurnMarker.phase === "confirmed"
                  ? "Confirmed enemy turn awaiting complete refresh"
                  : "Enemy turn outcome unresolved"}
                .
              </strong>{" "}
              The server-owned turn was issued once at {enemyTurnMarker.startedAt}. Command-result reads cannot prove
              this endpoint's exact request, so no replay is allowed.
            </p>
            <button type="button" className="ghost" onClick={() => void reconcileEnemyTurn()}>
              Refresh authoritative combat state &amp; log
            </button>
          </section>
        )}
        {gmWorkspace && enemyTurnResult && <OutcomeReceipt result={enemyTurnResult} labels={labels} />}
        {!observerWorkspace && consumableMarker && (
          <section className={`combat-lock ${consumableMarker.phase === "ambiguous" ? "is-warning" : ""}`} role="alert">
            <p>
              <strong>
                {consumableMarker.phase === "confirmed"
                  ? "The item was used. The fight is catching up"
                  : "Not sure the item was used"}
                .
              </strong>{" "}
              It was sent once, at {consumableMarker.startedAt}. Check on it before you act again: it will not be sent
              again.
            </p>
            <button type="button" className="ghost" onClick={() => void reconcileConsumable()}>
              Check on the item
            </button>
          </section>
        )}
        {!observerWorkspace && consumableStatus && (
          <p className="combat-command-status" role="status">
            {consumableStatus}
          </p>
        )}
        {!observerWorkspace && consumableResult && <ConsumableReceipt result={consumableResult} />}
        {!observerWorkspace && combatPowerMarker && (
          <section
            className={`combat-lock ${combatPowerMarker.phase === "ambiguous" ? "is-warning" : ""}`}
            role="alert"
          >
            <p>
              <strong>
                {combatPowerMarker.phase === "confirmed"
                  ? "The power was used. The fight is catching up"
                  : "Not sure the power was used"}
                .
              </strong>{" "}
              It was sent once, at {combatPowerMarker.startedAt}. It will not be sent again.
            </p>
            <button type="button" className="ghost" onClick={() => void reconcileCombatPower()}>
              Check on the power
            </button>
          </section>
        )}
        {!observerWorkspace && combatPowerResult && (
          <section className="combat-receipt" aria-labelledby="combat-power-receipt-heading">
            <div className="combat-panel-heading">
              <h2 id="combat-power-receipt-heading">Power used</h2>
              <span>{combatPowerResult.result.powerName}</span>
            </div>
            <p>
              Revision {combatPowerResult.result.revisionBefore} → {combatPowerResult.result.revisionAfter}
            </p>
          </section>
        )}
        {!observerWorkspace && rewardMarker && (
          <section className={`combat-lock ${rewardMarker.phase === "ambiguous" ? "is-warning" : ""}`} role="alert">
            <p>
              <strong>
                {rewardMarker.phase === "confirmed"
                  ? "The reward is yours. The rewards are catching up"
                  : "Not sure you got the reward"}
                .
              </strong>{" "}
              You asked for it once, at {rewardMarker.startedAt}. It only shows as yours once that is certain.
            </p>
            <button type="button" className="ghost" onClick={() => void reconcileRewardClaim()}>
              Check on the reward
            </button>
          </section>
        )}
        {!observerWorkspace && rewardStatus && (
          <p className="combat-command-status" role="status">
            {rewardStatus}
          </p>
        )}
        {phase === "idle" && (
          <section className="combat-welcome">
            <h2>Choose a fight</h2>
            <p>Opening a fight only shows it. Nothing happens until you act.</p>
          </section>
        )}
        {phase === "loading" && !combat && (
          <section className="combat-welcome" role="status">
            Loading the fight…
          </section>
        )}
        {phase === "failed" && !combat && (
          <section className="combat-welcome" role="alert">
            <p>{stateError}</p>
            <div className="button-row">
              <button ref={retryRef} type="button" className="ghost" onClick={() => void loadCombat(combatId, true)}>
                Try again
              </button>
              {onUnavailable && (
                <button type="button" className="ghost" onClick={onUnavailable}>
                  Leave the fight
                </button>
              )}
            </div>
          </section>
        )}
        {combat && (
          <div className="combat-layout">
            <InitiativeRail
              combatants={combat.combatants}
              currentCombatant={combat.currentCombatant}
              selectedCombatant={inspected}
              onInspect={setInspected}
            />
            <section className="combat-main-column">
              <section className="combat-panel current-turn" aria-live="polite">
                <div>
                  <span>Whose turn</span>
                  <strong>
                    <bdi dir="auto">
                      {combat.currentCombatant
                        ? (labels.get(combat.currentCombatant) ?? "Someone")
                        : "The fight is over"}
                    </bdi>
                  </strong>
                </div>
                {stateError && <p role="alert">{stateError}</p>}
                {inspectedCombatant && (
                  <dl>
                    <div>
                      <dt>Side</dt>
                      <dd>{inspectedCombatant.team}</dd>
                    </div>
                    <div>
                      <dt>State</dt>
                      <dd>{inspectedCombatant.status}</dd>
                    </div>
                    <div>
                      <dt>Health</dt>
                      <dd>
                        {inspectedCombatant.hitPoints} / {inspectedCombatant.maximumHitPoints}
                        {(inspectedCombatant.temporaryHitPoints ?? 0) > 0
                          ? ` · ${inspectedCombatant.temporaryHitPoints} extra`
                          : ""}
                      </dd>
                    </div>
                    {combatantConditions(inspectedCombatant).length > 0 && (
                      <div>
                        <dt>Affected by</dt>
                        <dd>{combatantConditions(inspectedCombatant).join(", ")}</dd>
                      </div>
                    )}
                    {inspectedCombatant.kind === "actor" && inspectedCombatant.deathSaves && (
                      <div>
                        <dt>Fighting to stay alive</dt>
                        <dd>
                          {inspectedCombatant.deathSaves.successes} good rolls /{" "}
                          {inspectedCombatant.deathSaves.failures} bad rolls
                        </dd>
                      </div>
                    )}
                    {inspectedCombatant.status === "unconscious" && (
                      <div>
                        <dt>What now</dt>
                        <dd>Down. On their turn they fight to stay alive, or a friend can tend them.</dd>
                      </div>
                    )}
                    {inspectedCombatant.status === "stable" && (
                      <div>
                        <dt>What now</dt>
                        <dd>Out of danger, but still down.</dd>
                      </div>
                    )}
                    {inspectedCombatant.status === "dead" && (
                      <div>
                        <dt>What now</dt>
                        <dd>Dead. Nothing in this fight can bring them back.</dd>
                      </div>
                    )}
                  </dl>
                )}
              </section>
              {rewardError && (
                <p className="combat-inline-error" role="alert">
                  {rewardError}
                </p>
              )}
              <CombatRewards
                rewards={rewards}
                claimableActorId={observerWorkspace ? null : actorId}
                claimingBundleId={observerWorkspace ? null : rewardMarker?.rewardBundleId}
                locked={Boolean(rewardMarker || enemyTurnMarker || (embedded && commandLocked))}
                onClaim={observerWorkspace ? undefined : (reward) => void submitRewardClaim(reward)}
              />
              {!observerWorkspace && actorId && wallet && (
                <p className="combat-authority-note">Your purse updates once a reward is yours.</p>
              )}
              <CombatLog
                entries={entries}
                nextAfterSequence={nextSequence}
                loading={logLoading}
                error={logError}
                onLoadMore={() => void loadMoreLog()}
                onRetry={() => void loadCombat(combatId)}
              />
              {showMap && (
                <TacticalMapPanel
                  campaignId={campaignId}
                  sessionId={sessionId!}
                  actorId={controlledActorId!}
                  audience={audience}
                  mode="combat"
                  encounterId={activeEncounter.encounterId}
                  combatantId={controlledCombatant.combatantId}
                  api={tacticalApi}
                  readOnly={!gmWorkspace && !playerTurn}
                />
              )}
              {gmWorkspace && !controlledActorId && (
                <form className="combat-binding actor-combat-binding" onSubmit={connectActor}>
                  <label>
                    Actor ID for powers & effects
                    <input
                      value={actorDraft}
                      onChange={(event) => setActorDraft(event.target.value)}
                      autoComplete="off"
                    />
                  </label>
                  <button type="submit" className="ghost" disabled={!resourceIdSchema.safeParse(actorDraft).success}>
                    Load actor lanes
                  </button>
                  <p>
                    Actor identity is entered explicitly because combat state does not expose a safe actor-workspace
                    binding.
                  </p>
                </form>
              )}
              {!observerWorkspace && powerMarker && (
                <section
                  className={`combat-lock ${powerMarker.phase === "ambiguous" ? "is-warning" : ""}`}
                  role="alert"
                >
                  <p>
                    <strong>
                      {powerMarker.phase === "confirmed"
                        ? "The power was used. Your hero is catching up"
                        : "Not sure the power was used"}
                      .
                    </strong>{" "}
                    It will not be used again.
                  </p>
                  <button type="button" className="ghost" onClick={() => void loadActor(actorId)}>
                    Check on my hero
                  </button>
                </section>
              )}
              {!observerWorkspace && (
                <div className="combat-actor-lanes">
                  <PowerLibraryPanel
                    powers={powers}
                    loading={actorLoading}
                    error={powerError}
                    disabled={Boolean(powerMarker || (embedded && commandLocked))}
                    commandStatus={powerStatus}
                    result={powerResult}
                    onUse={(plan, targets) => void submitPower(plan, targets)}
                    onRefresh={actorId ? () => void loadActor(actorId) : undefined}
                  />
                  <EffectList
                    effects={effects}
                    loading={actorLoading}
                    error={effectError}
                    onRefresh={actorId ? () => void loadActor(actorId) : undefined}
                  />
                </div>
              )}
            </section>
            {gmWorkspace && (
              <aside className="combat-enemy-turn">
                <h2>Enemy turn</h2>
                {currentEnemy ? (
                  <>
                    <p>The server selects the enemy action, targets, rolls, and damage.</p>
                    <button
                      type="button"
                      className="primary"
                      disabled={Boolean(
                        marker ||
                        consumableMarker ||
                        rewardMarker ||
                        enemyTurnMarker ||
                        combatPowerMarker ||
                        (embedded && commandLocked),
                      )}
                      onClick={() => void submitEnemyTurn()}
                    >
                      Resolve enemy turn
                    </button>
                  </>
                ) : (
                  <p>Enemy turn controls appear only while an enemy is the current combatant.</p>
                )}
              </aside>
            )}
            {!observerWorkspace && (
              <LegalActionTray
                legalActions={visibleLegalActions}
                consumableActions={visibleConsumables}
                powerActions={visibleCombatPowers}
                combatantLabels={labels}
                disabled={Boolean(
                  marker ||
                  consumableMarker ||
                  rewardMarker ||
                  enemyTurnMarker ||
                  combatPowerMarker ||
                  (embedded && commandLocked) ||
                  (gmWorkspace && currentEnemy) ||
                  (!gmWorkspace && !playerTurn),
                )}
                busy={
                  (marker?.phase === "ambiguous" && commandStatus.startsWith("Submitting")) ||
                  enemyTurnMarker?.phase === "ambiguous"
                }
                onSubmit={(action, targets) => void submitAction(action, targets)}
                onUseConsumable={(action) => void submitConsumable(action)}
                onUsePower={(action) => void submitCombatPower(action)}
              />
            )}
          </div>
        )}
      </div>
    </Container>
  );
}
