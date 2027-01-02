import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  adventureTurnResumeTokenSchema,
  idempotencyKeySchema,
  resourceIdSchema,
  gameplaySheetEntries,
  sheetReferenceKey,
  MAX_SHEET_REFERENCES,
  type SheetReference,
  type SheetContextEntry,
} from "@velvet/contracts";
import type {
  AdventureTurnConfirmRequest,
  AdventureTurnGetResponse,
  AdventureTurnInitialReconcileRequest,
  AdventureTurnStreamEvent,
  AdventureTurnTranscriptEntry,
  AdventureTurnTranscriptResponse,
  ActorGameplaySheetResponse,
  CampaignDiceHistoryResponse,
  CampaignDiceRollRequest,
  CampaignDiceRollResponse,
  CampaignPlayBootstrap,
  CampaignReadyCheckCommand,
  CampaignReadyCheckCommandResponse,
  CampaignReadyCheckState,
} from "@velvet/contracts";
import type { AdventureTurnClientBinding, ChatMessage } from "../../../api";
import { ApiError } from "../../../api";
import { AdventureActionComposer } from "./AdventureActionComposer";
import { CampaignContextDrawer, type CampaignContextDrawerApi } from "./CampaignContextDrawer";
import { ConfirmationBanner } from "./ConfirmationBanner";
import { ReadyCheckBanner } from "./ReadyCheckBanner";
import { MechanicReceiptCard, type MechanicReceiptApi } from "./MechanicReceiptCard";
import { CampaignConversation } from "./CampaignConversation";
import { GameplaySheetDrawer } from "./GameplaySheetDrawer";
import { CampaignDicePanel } from "./CampaignDicePanel";
import { SessionControls, type SessionCommandApi } from "../session/SessionControls";
import { createClientId } from "../../../utils/clientId";
import {
  AtlasDrawer,
  AtlasDrawerSideControl,
  DrawerModalContext,
  PlaySurface,
  type AtlasDrawerSide,
  type AtlasTool,
} from "./PlaySurface";
import { useActionDraft } from "./useActionDraft";
import { campaignDestinations, useCampaignShell, type CampaignDestination } from "../shell/CampaignShell";
import { CommandCenter } from "./CommandCenter";
import { AdventureTable, FirstTurnGuide, type AdventureTableView } from "./AdventureTable";
import { VoiceControls } from "../../../voice/VoiceControls";
import { CampaignQuickPanel } from "./CampaignQuickPanel";
import { useCampaignWorkbenchPreferences } from "./campaignWorkbenchPreferences";
import { PlayHelp } from "./PlayHelp";
import { CampaignSecurityPanels } from "../administration/CampaignSecurityPanels";
import { CampaignCharacterCreator } from "./CampaignCharacterCreator";
import type { CharacterBuilderApi } from "../character/CharacterBuilderPage";
import { CombatTrackerPage, type CombatTrackerApi } from "../combat/CombatTrackerPage";
import { WorldExplorerPage, type WorldExplorerApi } from "../world/WorldExplorerPage";
import { RpgCharacterSheetPage, type RpgCharacterSheetApi } from "../actor/RpgCharacterSheetPage";
import type { StudioAuthorization } from "../StudioAuthorization";
import { AtlasAdvancement, type AtlasAdvancementApi } from "./AtlasAdvancement";
import { CampaignDmPanel, CampaignDmChronicle, type CampaignDmApi } from "./CampaignDmPanel";
import { CampaignRewindPanel, type CampaignRewindApi } from "./CampaignRewindPanel";
import { useActiveCombat } from "./useActiveCombat";
import { CampaignStartupAction } from "./CampaignStartupAction";
import { MaterializedWorldPanel, type MaterializedWorldPanelApi } from "./MaterializedWorldPanel";
import { FreeformSeekPanel, type FreeformSeekApi } from "./FreeformSeekPanel";
import { CampaignReplay } from "./CampaignReplay";
import { SituationActions } from "./SituationActions";
import { CombatCommandBar } from "./CombatCommandBar";
import { StoryEndingButton, type StoryReplayApi } from "./ending/StoryEnding";
import { StorySoFarCard, type StorySoFarApi } from "./StorySoFarCard";
import { FirstMoves } from "./start/FirstMoves";
import { firstMovesFor } from "./start/firstMoves";
import { useWelcomeSeen } from "./start/useWelcomeSeen";
import { WelcomeCard } from "./start/WelcomeCard";
import { WorldStatePanel } from "./WorldStatePanel";
import { useDayTime } from "./DayTime";
import { TableComposer } from "./TableComposer";
import { TablePanel } from "./TablePanel";
import { TablePhoneStrip } from "./TablePhoneStrip";
import { TableNotice, useLasting, type TableNoticeItem } from "./TableNotice";
import { InvitePlayer, type InvitePlayerApi } from "./together/InvitePlayer";
import { SeatChooser, type SeatChooserApi } from "./together/SeatChooser";
import { heroHues } from "./heroColors";
import { StoryLight } from "../../../theme/ThemeControls";
import { inPlayerWords, tableStatus } from "./playWords";
import { sharedReceipts } from "./turnReceipts";
import { useSceneImage } from "./scene/useSceneImage";
import { useTableView, type TableViewApi } from "./useTableView";
import { TogetherLine } from "./together/TogetherLine";
import { ownHeroesFrom, playingTogether, viewerPlace } from "./together/togetherWords";
import { useTurnAlerts } from "./together/useTurnAlerts";
import { useTypingSignal, type TellTyping } from "./together/useTypingSignal";
import { tellTyping } from "../../../togetherApi";
import { IntentProvider } from "./intent/IntentProvider";
import { usePlaySheet, type GetPlaySheet } from "./intent/usePlaySheet";
import { CharacterSheet } from "./sheet/CharacterSheet";
import { useSentenceBuilder } from "./intent/useSentenceBuilder";
import { SceneIllustration, SceneImageDmPanel } from "./SceneImagePanel";
import type { SceneImageApi } from "../../../api";
import type { CampaignAutonomyLevel, CampaignDmHistory, WorldStateProjection } from "@velvet/contracts";

/** Delivery-only handle. Cancelling it never cancels the durable adventure turn. */
export interface AdventureTurnStreamHandle {
  turnId: Promise<string>;
  done: Promise<void>;
  cancelDelivery: () => void;
}

type PlayStreamRequest =
  | {
      kind: "initial";
      campaignId: string;
      sessionId: string;
      actorId: string;
      declaration: string;
      sheetReferences?: SheetReference[];
      expectedRevision: number;
      idempotencyKey: string;
    }
  | { kind: "resume"; resumeToken: string; expected: AdventureTurnClientBinding }
  | {
      kind: "narration-retry" | "narration-swipe";
      campaignId: string;
      sessionId: string;
      actorId: string;
      priorTurnId: string;
      expectedRevision: number;
      idempotencyKey: string;
    };

/** Narrow API required by the durable campaign play shell. */
export interface CampaignPlayApi extends CampaignContextDrawerApi, MechanicReceiptApi, SessionCommandApi {
  dm: CampaignDmApi;
  /** Optional player-safe living world state for the Journal tool. */
  getCampaignWorldState?: (campaignId: string, sessionId: string) => Promise<WorldStateProjection>;
  /** Optional: everything the play screen shows beside the story, for one hero. */
  getTableView?: TableViewApi["getTableView"];
  /** Optional: says that the viewer is writing, for others at the table. Defaults to the real call. */
  tellTyping?: TellTyping;
  /** Optional: the sheet a hero is played from, with what can be done with each entry. */
  getPlaySheet?: GetPlaySheet;
  /** Optional recap for a returning player. */
  getStorySoFar?: StorySoFarApi["getStorySoFar"];
  /** Optional: the whole story turn by turn, for the closing page and the saved replay. */
  getStoryReplay?: StoryReplayApi["getStoryReplay"];
  /** Optional campaign-history transport for the owner and GM Rewind tool. */
  campaignRewind?: CampaignRewindApi;
  getCampaignPlayBootstrap: (campaignId: string, sessionId: string) => Promise<CampaignPlayBootstrap>;
  streamAdventureTurn: (
    request: PlayStreamRequest,
    onEvent: (event: AdventureTurnStreamEvent) => void,
  ) => AdventureTurnStreamHandle;
  getAdventureTurn: (turnId: string, expected: AdventureTurnClientBinding) => Promise<AdventureTurnGetResponse>;
  getAdventureTurnTranscript: (campaignId: string, sessionId: string) => Promise<AdventureTurnTranscriptResponse>;
  reconcileInitialAdventureTurn: (
    input: AdventureTurnInitialReconcileRequest,
  ) => Promise<AdventureTurnGetResponse | null>;
  confirmAdventureTurn: (
    turnId: string,
    input: AdventureTurnConfirmRequest,
    expected: AdventureTurnClientBinding,
  ) => Promise<{ turn: AdventureTurnGetResponse["turn"]; resumeToken?: string }>;
  getActorGameplaySheet: (actorId: string) => Promise<ActorGameplaySheetResponse>;
  getCampaignDiceHistory?: (campaignId: string) => Promise<CampaignDiceHistoryResponse>;
  rollCampaignDice?: (campaignId: string, input: CampaignDiceRollRequest) => Promise<CampaignDiceRollResponse>;
  /** Optional GM world-view mechanics reads. Present only when the host wires the transports. */
  listCampaignFactions?: MaterializedWorldPanelApi["listFactions"];
  getCampaignGeneratedPlanning?: MaterializedWorldPanelApi["getGeneratedPlanning"];
  /** Optional free-form seek lanes. Present only when the host wires the transports. */
  seekFreeformFaction?: FreeformSeekApi["seekFaction"];
  seekFreeformQuest?: FreeformSeekApi["seekQuest"];
  seekFreeformRumor?: FreeformSeekApi["seekRumor"];
  /** Optional: playing together. A player who just joined picks a hero; whoever runs the game invites friends. */
  getRoomSeats?: SeatChooserApi["getRoomSeats"];
  takeRoomSeat?: SeatChooserApi["takeRoomSeat"];
  createPlayerInvite?: InvitePlayerApi["createPlayerInvite"];
  /** Optional coordination-only ready check; never locks the adventure composer. */
  getReadyCheck?: (campaignId: string, sessionId: string) => Promise<CampaignReadyCheckState>;
  commandReadyCheck?: (
    campaignId: string,
    sessionId: string,
    input: CampaignReadyCheckCommand,
  ) => Promise<CampaignReadyCheckCommandResponse>;
}

/** Props for the authoritative campaign play layout. */
export interface CampaignPlayPageProps {
  campaignId: string;
  sessionId: string;
  authorizationGeneration: number;
  api: CampaignPlayApi;
  legacyMessages?: readonly ChatMessage[];
  legacyParticipants?: readonly { id: string; name: string }[];
  onBack: () => void;
  onUnavailable: () => void;
  onSelectedActorChange?: (actorId: string | null) => void;
  onTurnIdChange?: (turnId: string | null) => void;
  initialSelectedActorId?: string;
  initialTurnId?: string;
  authorizationCanAct?: boolean;
  focusHeading?: boolean;
  onNavigate?: (destination: CampaignDestination) => void;
  combatAvailable?: boolean;
  combatApi?: CombatTrackerApi;
  worldApi?: WorldExplorerApi;
  actorToolsApi?: RpgCharacterSheetApi;
  advancementApi?: AtlasAdvancementApi;
  characterBuilderApi?: CharacterBuilderApi;
  authorization?: StudioAuthorization;
  studioAvailable?: boolean;
  onOpenCombat?: () => void;
  /** Story-first table by default; legacy presentations remain explicit opt-ins. */
  surface?: "story" | "center" | "atlas";
  /** Feature discovery for scene images; both the illustration and DM panel need it. */
  imagesEnabled?: boolean;
  sceneImageApi?: SceneImageApi;
}

type StreamPhase = "idle" | "streaming" | "awaiting-confirmation" | "ambiguous" | "terminal";
type SafeState = { turnId?: string; selectedActorId?: string; resumeToken?: string; streamPhase: StreamPhase };
type PendingInitial = { campaignId: string; sessionId: string; actorId: string; idempotencyKey: string };
type PendingTurnReconciliation = {
  turnId: string;
  actorId: string;
  allowResumeToken: boolean;
  priorTurnId?: string | null;
};
type GameplaySheetState =
  | { kind: "closed" }
  | { kind: "loading"; actorId: string }
  | { kind: "ready"; actorId: string; sheet: ActorGameplaySheetResponse }
  | { kind: "error"; actorId: string; message: string };
const stateKey = (campaignId: string, sessionId: string) => `velvet.campaign-play.v1:${campaignId}:${sessionId}`;
const lockKey = (campaignId: string, sessionId: string) => `velvet.campaign-play-submit.v1:${campaignId}:${sessionId}`;
const confirmationKey = (turnId: string) => `velvet.adventure-confirm.v1:${turnId}`;
const idempotency = createClientId;

function readSafeState(campaignId: string, sessionId: string): SafeState {
  try {
    const value = JSON.parse(localStorage.getItem(stateKey(campaignId, sessionId)) ?? "null") as Record<
      string,
      unknown
    > | null;
    if (
      !value ||
      !["idle", "streaming", "awaiting-confirmation", "ambiguous", "terminal"].includes(String(value.streamPhase))
    )
      return { streamPhase: "idle" };
    const turnId =
      typeof value.turnId === "string" && resourceIdSchema.safeParse(value.turnId).success ? value.turnId : undefined;
    const selectedActorId =
      typeof value.selectedActorId === "string" && resourceIdSchema.safeParse(value.selectedActorId).success
        ? value.selectedActorId
        : undefined;
    const resumeToken =
      typeof value.resumeToken === "string" && adventureTurnResumeTokenSchema.safeParse(value.resumeToken).success
        ? value.resumeToken
        : undefined;
    const storedPhase = value.streamPhase as StreamPhase;
    return {
      streamPhase: storedPhase === "streaming" && !turnId && !resumeToken ? "ambiguous" : storedPhase,
      ...(turnId ? { turnId } : {}),
      ...(selectedActorId ? { selectedActorId } : {}),
      ...(resumeToken ? { resumeToken } : {}),
    };
  } catch {
    return { streamPhase: "idle" };
  }
}

function readPendingInitial(campaignId: string, sessionId: string): PendingInitial | null {
  try {
    const value = JSON.parse(localStorage.getItem(lockKey(campaignId, sessionId)) ?? "null") as Record<
      string,
      unknown
    > | null;
    if (
      !value ||
      value.campaignId !== campaignId ||
      value.sessionId !== sessionId ||
      typeof value.actorId !== "string" ||
      !resourceIdSchema.safeParse(value.actorId).success ||
      typeof value.idempotencyKey !== "string" ||
      !idempotencyKeySchema.safeParse(value.idempotencyKey).success
    )
      return null;
    return { campaignId, sessionId, actorId: value.actorId, idempotencyKey: value.idempotencyKey };
  } catch {
    return null;
  }
}

/** Coordinates durable play independently of the atlas presentation and tool drawers. */
export function CampaignPlayPage({
  campaignId,
  sessionId,
  authorizationGeneration,
  api,
  legacyMessages = [],
  legacyParticipants = [],
  onBack,
  onUnavailable,
  onSelectedActorChange,
  onTurnIdChange,
  initialSelectedActorId,
  initialTurnId,
  authorizationCanAct = true,
  focusHeading,
  combatAvailable = false,
  combatApi,
  worldApi,
  actorToolsApi,
  advancementApi,
  characterBuilderApi,
  authorization,
  onNavigate,
  surface = "story",
  imagesEnabled = false,
  sceneImageApi,
}: CampaignPlayPageProps) {
  if (!authorizationCanAct) {
    try {
      localStorage.removeItem(stateKey(campaignId, sessionId));
      localStorage.removeItem(lockKey(campaignId, sessionId));
      if (initialTurnId) localStorage.removeItem(confirmationKey(initialTurnId));
    } catch {
      /* synchronous authority cleanup is best effort */
    }
  }
  const { identity } = useCampaignShell();
  const [tableView, setTableView] = useState<AdventureTableView>("story");
  const initial = useRef(readSafeState(campaignId, sessionId)).current;
  const [bootstrap, setBootstrap] = useState<CampaignPlayBootstrap | null>(null);
  const [sessionLocked, setSessionLocked] = useState(false);
  const [dmLocked, setDmLocked] = useState(true);
  const [dmHistory, setDmHistory] = useState<CampaignDmHistory | null>(null);
  const [replayOpen, setReplayOpen] = useState(false);
  useEffect(() => {
    if (!authorizationCanAct || (bootstrap && !["owner", "gm"].includes(bootstrap.principal.role)))
      setSessionLocked(false);
  }, [authorizationCanAct, bootstrap]);
  // Autonomy decides whether the combat bar offers enemy-turn and completion controls. Only owners and GMs read it.
  const [autonomyLevel, setAutonomyLevel] = useState<CampaignAutonomyLevel>("assisted");
  const readAutonomy = api.dm.getCampaignAutonomy;
  const managesTable = bootstrap?.principal.role === "owner" || bootstrap?.principal.role === "gm";
  useEffect(() => {
    if (!readAutonomy || !managesTable) return;
    let current = true;
    void readAutonomy(campaignId).then(
      (value) => {
        if (current) setAutonomyLevel(value.level);
      },
      () => {
        if (current) setAutonomyLevel("assisted");
      },
    );
    return () => {
      current = false;
    };
  }, [readAutonomy, campaignId, managesTable]);
  const [activeTool, setActiveTool] = useState<AtlasTool | null>(null);
  const [visitedTools, setVisitedTools] = useState<AtlasTool[]>([]);
  const [activeScene, setActiveScene] = useState<{ sceneKey: string; label: string; description?: string } | null>(
    null,
  );
  const resolveScene = useCallback((scene: { sceneKey: string; label: string; description?: string } | null) => {
    setActiveScene((current) =>
      current?.sceneKey === scene?.sceneKey &&
      current?.label === scene?.label &&
      current?.description === scene?.description
        ? current
        : scene,
    );
  }, []);
  const toolOriginRef = useRef<HTMLElement | null>(null);
  const [combatLocked, setCombatLocked] = useState(false);
  const [travelLocked, setTravelLocked] = useState(false);
  const [inventoryLocked, setInventoryLocked] = useState(false);
  const [advancementLocked, setAdvancementLocked] = useState(false);
  const roomToolsLocked = dmLocked || combatLocked || travelLocked || inventoryLocked || advancementLocked;
  const [selectedActorId, setSelectedActorId] = useState(initialSelectedActorId ?? initial.selectedActorId ?? "");
  const selectedActorRef = useRef(selectedActorId);
  selectedActorRef.current = selectedActorId;
  const [turn, setTurn] = useState<AdventureTurnGetResponse | null>(null);
  const turnRef = useRef(turn);
  turnRef.current = turn;
  const [phase, setPhase] = useState<StreamPhase>(() =>
    readPendingInitial(campaignId, sessionId) ? "ambiguous" : initial.streamPhase,
  );
  const [resumeToken, setResumeToken] = useState(initial.resumeToken);
  const [pendingInitial, setPendingInitial] = useState<PendingInitial | null>(() =>
    readPendingInitial(campaignId, sessionId),
  );
  const [pendingTurnReconciliation, setPendingTurnReconciliation] = useState<PendingTurnReconciliation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<AdventureTurnTranscriptEntry[]>([]);
  const [transcriptState, setTranscriptState] = useState<"loading" | "ready" | "error">("loading");
  const [liveEvents, setLiveEvents] = useState<AdventureTurnStreamEvent[]>([]);
  const [contextNotice, setContextNotice] = useState("");
  const [pendingPrefill, setPendingPrefill] = useState<string | null>(null);
  const prefillReviewRef = useRef<HTMLDivElement>(null);
  const [preferences, onPreferences] = useCampaignWorkbenchPreferences();
  const [reconciliationRevision, setReconciliationRevision] = useState(0);
  const [liveRefreshRevision, setLiveRefreshRevision] = useState(0);
  /** Whether the hero chooser stands where the composer is; false once it has given way to the composer. */
  const [seatListShown, setSeatListShown] = useState(true);
  /**
   * Set once a hero is taken, until the composer that replaces the chooser has focus: holds whatever had focus then
   * (the chooser's button, or null); false when there is nothing to do.
   */
  const focusComposerAfterSeatRef = useRef<Element | null | false>(false);
  const [readyCheck, setReadyCheck] = useState<CampaignReadyCheckState | null>(null);
  const [readyCheckPending, setReadyCheckPending] = useState(false);
  // Bumps after a committed rewind so the Director panel and world view reload their authoritative reads.
  const [rewindRevision, setRewindRevision] = useState(0);
  // Active encounter for this room; a fight blocks rewinding in the Rewind tool.
  const activeFight = useActiveCombat(
    campaignId,
    sessionId,
    combatAvailable ? combatApi : undefined,
    reconciliationRevision + liveRefreshRevision,
  );
  const settledTurnKey = `${reconciliationRevision}:${turn?.turn.turnId ?? ""}:${turn?.turn.state ?? ""}`;
  const tableData = useTableView(
    campaignId,
    sessionId,
    selectedActorId,
    surface === "story" ? api.getTableView : undefined,
    `${settledTurnKey}:${liveRefreshRevision}`,
  );
  const [welcomeSeen, markWelcomeSeen] = useWelcomeSeen(campaignId, selectedActorId, phase === "streaming");
  const playSheet = usePlaySheet(
    campaignId,
    sessionId,
    selectedActorId,
    surface === "story" ? api.getPlaySheet : undefined,
    `${settledTurnKey}:${liveRefreshRevision}`,
  );
  // The story table writes a sentence with pieces in it; the older tables write words with a list beside them.
  const builder = useSentenceBuilder({
    campaignId,
    sessionId,
    actorId: selectedActorId,
    sheet: playSheet,
    view: tableData,
  });
  const plainDraft = useActionDraft(campaignId, sessionId, selectedActorId);
  const { declaration, setDeclaration, sheetContext, setSheetContext, clearDraft } =
    surface === "story" ? builder.draft : plainDraft;
  const clearDraftRef = useRef(clearDraft);
  clearDraftRef.current = clearDraft;
  const sceneImage = useSceneImage(
    campaignId,
    sessionId,
    activeScene?.sceneKey ?? `session:${sessionId}`,
    surface === "story" && imagesEnabled && authorizationCanAct ? sceneImageApi : undefined,
  );
  const dayTime = useDayTime({
    campaignId,
    sessionId,
    getCampaignWorldState: surface === "story" && !api.getTableView ? api.getCampaignWorldState : undefined,
    refreshKey: settledTurnKey,
  });
  const slowStart = useLasting(dmLocked && dmHistory === null, 6_000);
  const receiptApi = useMemo(() => sharedReceipts(api), [api]);
  const streamRef = useRef<AdventureTurnStreamHandle | null>(null);
  const deliveryTurnIdRef = useRef<string | null>(null);
  // Original turns already handed to the automatic narration retry in this page session.
  const autoNarratedTurnsRef = useRef<Set<string>>(new Set());
  const activeRef = useRef(true);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const headingFocusedRef = useRef(false);
  const [sheetState, setSheetState] = useState<GameplaySheetState>({ kind: "closed" });
  const [besideOpen, setBesideOpen] = useState(false);
  const sheetRequestRef = useRef(0);
  const sheetCloseRef = useRef<HTMLButtonElement>(null);
  const drawerOverlayRef = useRef<HTMLDivElement>(null);
  const unavailableRef = useRef(onUnavailable);
  const selectedChangeRef = useRef(onSelectedActorChange);
  const turnChangeRef = useRef(onTurnIdChange);
  const bootstrapReadRef = useRef(0);
  const roomScopeRef = useRef(0);
  const actionReadRef = useRef(false);
  const transcriptReadRef = useRef(0);
  const liveReadRef = useRef(false);
  const submitInFlightRef = useRef(false);
  unavailableRef.current = onUnavailable;
  selectedChangeRef.current = onSelectedActorChange;
  turnChangeRef.current = onTurnIdChange;

  const persist = useCallback(
    (next: SafeState) => {
      try {
        localStorage.setItem(stateKey(campaignId, sessionId), JSON.stringify(next));
      } catch {
        /* server state remains authoritative */
      }
    },
    [campaignId, sessionId],
  );
  const clearLock = useCallback(() => {
    setPendingInitial(null);
    try {
      localStorage.removeItem(lockKey(campaignId, sessionId));
    } catch {
      /* optional */
    }
  }, [campaignId, sessionId]);
  const clearAdventureState = useCallback(() => {
    clearDraftRef.current();
    streamRef.current?.cancelDelivery();
    streamRef.current = null;
    if (turnRef.current)
      try {
        localStorage.removeItem(confirmationKey(turnRef.current.turn.turnId));
      } catch {
        /* optional */
      }
    deliveryTurnIdRef.current = null;
    setPendingTurnReconciliation(null);
    sheetRequestRef.current += 1;
    setSheetState({ kind: "closed" });
    setActiveTool((tool) => (tool === "character" ? null : tool));
    setTurn(null);
    setResumeToken(undefined);
    setPhase("idle");
    setSelectedActorId("");
    selectedActorRef.current = "";
    setError(null);
    clearLock();
    turnChangeRef.current?.(null);
    selectedChangeRef.current?.(null);
    try {
      localStorage.removeItem(stateKey(campaignId, sessionId));
    } catch {
      /* optional */
    }
  }, [campaignId, clearLock, sessionId]);

  const refreshBootstrap = useCallback(async (): Promise<CampaignPlayBootstrap> => {
    const request = ++bootstrapReadRef.current;
    let value: CampaignPlayBootstrap;
    try {
      value = await api.getCampaignPlayBootstrap(campaignId, sessionId);
    } catch (failure) {
      if (!activeRef.current || request !== bootstrapReadRef.current)
        throw new DOMException("Play page read was superseded", "AbortError");
      throw failure;
    }
    if (!activeRef.current || request !== bootstrapReadRef.current)
      throw new DOMException("Play page read was superseded", "AbortError");
    const allowed =
      authorizationCanAct &&
      value.session.adventureEligible &&
      value.session.active &&
      value.principal.role !== "observer" &&
      value.playableActors.length > 0;
    if (!allowed) {
      setBootstrap(value);
      clearAdventureState();
      return value;
    }
    const previous = selectedActorRef.current || initialSelectedActorId;
    if (previous && !value.playableActors.some((actor) => actor.actorId === previous)) {
      setBootstrap(value);
      clearAdventureState();
      return value;
    }
    const candidate = [selectedActorRef.current, initialSelectedActorId].find(
      (id) => id && value.playableActors.some((actor) => actor.actorId === id),
    );
    const selected = candidate ?? value.playableActors[0]!.actorId;
    setBootstrap(value);
    setSelectedActorId(selected);
    selectedActorRef.current = selected;
    selectedChangeRef.current?.(selected);
    return value;
  }, [api, authorizationCanAct, campaignId, clearAdventureState, initialSelectedActorId, sessionId]);

  /**
   * The read that immediately precedes a player's action. Another refresh starting meanwhile only means a newer
   * read exists, so read again instead of dropping what they sent. Leaving the room or changing role still aborts.
   */
  const refreshForAction = useCallback(async (): Promise<CampaignPlayBootstrap> => {
    const scope = roomScopeRef.current;
    actionReadRef.current = true;
    try {
      for (let attempt = 1; ; attempt += 1) {
        try {
          return await refreshBootstrap();
        } catch (failure) {
          const superseded =
            typeof failure === "object" &&
            failure !== null &&
            "name" in failure &&
            (failure as { name?: unknown }).name === "AbortError";
          if (!superseded || !activeRef.current || scope !== roomScopeRef.current || attempt >= 4) throw failure;
        }
      }
    } finally {
      actionReadRef.current = false;
    }
  }, [refreshBootstrap]);

  const refreshTranscript = useCallback(
    /** Answers the story as read, or null when this read failed or was overtaken. */
    async (showLoading = true): Promise<AdventureTurnTranscriptEntry[] | null> => {
      const request = ++transcriptReadRef.current;
      if (showLoading) setTranscriptState("loading");
      try {
        const value = await api.getAdventureTurnTranscript(campaignId, sessionId);
        if (!activeRef.current || request !== transcriptReadRef.current) return null;
        setTranscript(value.turns);
        setTranscriptState("ready");
        return value.turns;
      } catch {
        if (activeRef.current && request === transcriptReadRef.current) setTranscriptState("error");
        return null;
      }
    },
    [api, campaignId, sessionId],
  );
  const refreshAfterTool = useCallback(() => {
    setReconciliationRevision((value) => value + 1);
    void refreshBootstrap().catch(() => {
      if (activeRef.current)
        setError("The command tool changed state, but room refresh failed. Refresh before continuing.");
    });
  }, [refreshBootstrap]);
  const authorizeActorTool = useCallback(async () => {
    const latestAuthorization = await authorization?.reauthorize();
    const latest = await refreshBootstrap();
    return (
      activeRef.current &&
      authorizationCanAct &&
      latestAuthorization?.role !== "observer" &&
      latest.principal.role !== "observer" &&
      latest.session.active &&
      latest.playableActors.some((actor) => actor.actorId === selectedActorRef.current)
    );
  }, [authorization, authorizationCanAct, refreshBootstrap]);

  const applyReconciled = useCallback(
    async (value: AdventureTurnGetResponse, allowResumeToken: boolean) => {
      if (!activeRef.current) return;
      if (value.turn.mode === "original" && value.turn.turnId === deliveryTurnIdRef.current) {
        clearDraftRef.current();
        setContextNotice("");
      }
      setTurn(value);
      setPendingTurnReconciliation(null);
      turnChangeRef.current?.(value.turn.turnId);
      clearLock();
      const token = allowResumeToken ? value.resumeToken : undefined;
      setResumeToken(token);
      const nextPhase: StreamPhase =
        value.confirmation.state === "pending"
          ? "awaiting-confirmation"
          : token
            ? "ambiguous"
            : ["completed", "cancelled", "failed"].includes(value.turn.state)
              ? "terminal"
              : "ambiguous";
      setPhase(nextPhase);
      persist({
        turnId: value.turn.turnId,
        selectedActorId: value.turn.actorId,
        ...(token ? { resumeToken: token } : {}),
        streamPhase: nextPhase,
      });
      await Promise.all([refreshBootstrap().catch(() => undefined), refreshTranscript()]);
      if (activeRef.current) setReconciliationRevision((revision) => revision + 1);
    },
    [clearLock, persist, refreshBootstrap, refreshTranscript],
  );

  const reconcile = useCallback(
    async (turnId: string, actorId: string, allowResumeToken = true, priorTurnId?: string | null) => {
      const value = await api.getAdventureTurn(turnId, {
        campaignId,
        sessionId,
        actorId,
        turnId,
        ...(priorTurnId !== undefined ? { priorTurnId } : {}),
      });
      await applyReconciled(value, allowResumeToken);
      return value;
    },
    [api, applyReconciled, campaignId, sessionId],
  );
  const reconcileKnownTurn = useCallback(
    async (locator: PendingTurnReconciliation) => {
      setError(null);
      try {
        await reconcile(locator.turnId, locator.actorId, locator.allowResumeToken, locator.priorTurnId);
      } catch {
        setPhase("ambiguous");
        setError("The turn could not be reconciled authoritatively. Try again before continuing.");
      }
    },
    [reconcile],
  );

  const loadBootstrap = useCallback(async () => {
    setBootstrapError(null);
    try {
      await refreshBootstrap();
    } catch (failure) {
      const aborted =
        typeof failure === "object" &&
        failure !== null &&
        "name" in failure &&
        (failure as { name?: unknown }).name === "AbortError";
      if (!activeRef.current || aborted) return;
      // A transient read failure keeps the recovery locator so the user can reconnect or check what happened.
      if ((failure instanceof ApiError && failure.status >= 500) || failure instanceof TypeError) {
        setBootstrapError("The game couldn't be reached. Nothing is lost: try again when you are back online.");
        return;
      }
      clearAdventureState();
      unavailableRef.current();
    }
  }, [clearAdventureState, refreshBootstrap]);

  useEffect(() => {
    activeRef.current = true;
    setBootstrap(null);
    setTurn(null);
    setResumeToken(undefined);
    setError(null);
    setBootstrapError(null);
    setLiveEvents([]);
    setTranscript([]);
    setTranscriptState("loading");
    streamRef.current?.cancelDelivery();
    streamRef.current = null;
    void loadBootstrap();
    void refreshTranscript();
    return () => {
      activeRef.current = false;
      roomScopeRef.current += 1;
      bootstrapReadRef.current += 1;
      transcriptReadRef.current += 1;
      streamRef.current?.cancelDelivery();
      streamRef.current = null;
    };
  }, [authorizationGeneration, clearAdventureState, loadBootstrap, refreshBootstrap, refreshTranscript]);
  useEffect(() => {
    let timer: number | undefined;
    const refreshReads = async () => {
      if (document.visibilityState === "hidden" || liveReadRef.current || actionReadRef.current) return;
      liveReadRef.current = true;
      await Promise.allSettled([refreshBootstrap(), refreshTranscript(false)]);
      if (activeRef.current) setLiveRefreshRevision((value) => value + 1);
      liveReadRef.current = false;
    };
    const schedule = () => {
      if (timer !== undefined) window.clearInterval(timer);
      timer = undefined;
      if (document.visibilityState !== "hidden") timer = window.setInterval(() => void refreshReads(), 3_000);
    };
    const focus = () => void refreshReads();
    const visibility = () => {
      schedule();
      if (document.visibilityState !== "hidden") void refreshReads();
    };
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", visibility);
    schedule();
    return () => {
      if (timer !== undefined) window.clearInterval(timer);
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", visibility);
      liveReadRef.current = false;
    };
  }, [refreshBootstrap, refreshTranscript]);
  // Playing together: others see that the viewer writes, and the viewer hears of their turn and of others' turns.
  // A player's bootstrap lists exactly the heroes they play; an owner's or GM's lists every hero, so it says nothing.
  const ownHeroIds =
    bootstrap?.principal.control === "controlled" ? bootstrap.playableActors.map((actor) => actor.actorId) : null;
  const ownHeroes = ownHeroesFrom(ownHeroIds);
  const together = surface === "story" && playingTogether(tableData, ownHeroes);
  useTypingSignal({
    campaignId,
    sessionId,
    actorId: selectedActorId,
    draft: declaration,
    active: together && (phase === "idle" || phase === "terminal"),
    tell: api.tellTyping ?? tellTyping,
  });
  /** The newest turn of the story as the page has it, for telling whether a read found anything new. */
  const lastTurnIdRef = useRef<string | null>(null);
  lastTurnIdRef.current = transcript.at(-1)?.turnId ?? null;
  const turnAlerts = useTurnAlerts({
    view: surface === "story" ? tableData : null,
    turns: transcript,
    ready: transcriptState === "ready",
    ownHeroIds,
    scope: `${campaignId}\n${sessionId}\n${selectedActorId}`,
    // A hidden tab re-reads the rest of the table only when the story has moved on, so a quiet game costs nothing.
    refresh: async () => {
      const before = lastTurnIdRef.current;
      const turns = await refreshTranscript(false);
      const changed = turns !== null && (turns.at(-1)?.turnId ?? null) !== before;
      if (changed && activeRef.current) setLiveRefreshRevision((value) => value + 1);
      return changed;
    },
  });
  useEffect(() => {
    const read = api.getReadyCheck;
    if (!read) {
      setReadyCheck(null);
      return;
    }
    let alive = true;
    void read(campaignId, sessionId).then(
      (value) => {
        if (!alive) return;
        setReadyCheck(value.campaignId === campaignId && value.sessionId === sessionId ? value : null);
      },
      () => {
        if (alive) setReadyCheck(null);
      },
    );
    return () => {
      alive = false;
    };
  }, [api, campaignId, sessionId, liveRefreshRevision]);
  // Taking a hero swaps the chooser for the composer; focus follows, instead of dropping to the page. The composer can
  // still be getting ready (disabled), so this waits for it, unless they have put focus somewhere else meanwhile.
  useEffect(() => {
    const from = focusComposerAfterSeatRef.current;
    if (from === false) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== composerRef.current && active !== from) {
      focusComposerAfterSeatRef.current = false;
      return;
    }
    const composer = composerRef.current;
    if (!composer) return;
    composer.focus();
    if (document.activeElement === composer) focusComposerAfterSeatRef.current = false;
  });
  useEffect(() => {
    if (focusHeading && bootstrap && !headingFocusedRef.current) {
      headingFocusedRef.current = true;
      headingRef.current?.focus();
    }
  }, [bootstrap, focusHeading]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && activeTool && !document.querySelector("dialog[open]")) {
        event.preventDefault();
        closeTool();
      }
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
    // The current tool is the only drawer affected by Escape.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTool]);
  useEffect(() => {
    if (activeTool === "character" && sheetState.kind !== "closed")
      sheetCloseRef.current?.focus({ preventScroll: true });
    // Focus only when the drawer opens or changes from loading to loaded/error.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheetState.kind, activeTool]);

  // An overlay with a scrim is modal: keep focus visible, not behind the drawer.
  useEffect(() => {
    if (surface === "atlas" || !activeTool) return;
    const isolated: HTMLElement[] = [];
    // Include the enclosing campaign navigation, not only the play workspace.
    for (
      let node: HTMLElement | null = drawerOverlayRef.current;
      node && node !== document.body;
      node = node.parentElement
    ) {
      for (const sibling of Array.from(node.parentElement?.children ?? [])) {
        if (sibling instanceof HTMLElement && sibling !== node && !sibling.inert) {
          sibling.inert = true;
          isolated.push(sibling);
        }
      }
    }
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const trap = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || document.querySelector("dialog[open]")) return;
      const slot = drawerOverlayRef.current?.querySelector<HTMLElement>(".atlas-drawer-slot:not([hidden])");
      const nodes = Array.from(
        slot?.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), summary, a[href], [tabindex="0"]',
        ) ?? [],
      ).filter((node) => !node.closest("[hidden]") && node.getClientRects().length > 0);
      const first = nodes[0],
        last = nodes.at(-1);
      if (!first) {
        event.preventDefault();
        slot?.querySelector<HTMLElement>('[role="dialog"]')?.focus();
        return;
      }
      if (
        !slot?.contains(document.activeElement) ||
        (event.shiftKey &&
          (document.activeElement === first || !nodes.includes(document.activeElement as HTMLElement))) ||
        (!event.shiftKey && document.activeElement === last)
      ) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    };
    window.addEventListener("keydown", trap);
    return () => {
      for (const element of isolated) element.inert = false;
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", trap);
    };
  }, [activeTool, surface, bootstrap !== null]);

  const initialReconciledRef = useRef<string | null>(null);
  useEffect(() => {
    if (!bootstrap || !selectedActorId || bootstrap.principal.role === "observer") return;
    const candidate = initialTurnId ?? initial.turnId;
    if (!candidate || initialReconciledRef.current === candidate) return;
    initialReconciledRef.current = candidate;
    // The host hands back the turn whose delivery it was just told of. The delivery settles that one by itself.
    if (streamRef.current && deliveryTurnIdRef.current === candidate) return;
    void reconcile(candidate, selectedActorId).catch(() => {
      if (!activeRef.current) return;
      setTurn(null);
      setResumeToken(undefined);
      setPhase(pendingInitial ? "ambiguous" : "idle");
      turnChangeRef.current?.(null);
      try {
        localStorage.removeItem(stateKey(campaignId, sessionId));
      } catch {
        /* optional */
      }
      setError("The saved turn did not match this campaign room and actor, so its locator was removed.");
    });
  }, [bootstrap, campaignId, initial.turnId, initialTurnId, pendingInitial, reconcile, selectedActorId, sessionId]);

  // Narration retries are derivatives, not new mechanical evidence. Resolve the
  // original explicitly so opening the Director after an automatic retry does
  // not silently drop the completed action from Continue scene. Projections the
  // client already rendered are cached so the common retry resolves
  // synchronously; the fetched walk below covers fresh page loads onto a retry.
  const observedTurnsRef = useRef(
    new Map<
      string,
      {
        mode: AdventureTurnGetResponse["turn"]["mode"];
        state: AdventureTurnGetResponse["turn"]["state"];
        priorTurnId: string | null;
      }
    >(),
  );
  const [derivedEvidence, setDerivedEvidence] = useState<{ source: string; root: string } | null>(null);
  useEffect(() => {
    let current = true;
    if (!turn || turn.turn.state !== "completed" || turn.turn.mode === "original") return;
    const source = turn.turn;
    void (async () => {
      let prior = source.priorTurnId;
      const visited = new Set<string>([source.turnId]);
      while (prior && visited.size < 32 && !visited.has(prior)) {
        visited.add(prior);
        const value = await api.getAdventureTurn(prior, {
          campaignId,
          sessionId,
          actorId: source.actorId,
          turnId: prior,
        });
        if (!current) return;
        if (value.turn.mode === "original") {
          if (value.turn.state === "completed") setDerivedEvidence({ source: source.turnId, root: value.turn.turnId });
          return;
        }
        prior = value.turn.priorTurnId;
      }
    })().catch(() => {
      /* No guessed evidence on failed or unauthorized reads. */
    });
    return () => {
      current = false;
    };
  }, [api, campaignId, sessionId, turn]);
  if (turn && turn.turn.campaignId === campaignId && turn.turn.sessionId === sessionId) {
    observedTurnsRef.current.set(turn.turn.turnId, {
      mode: turn.turn.mode,
      state: turn.turn.state,
      priorTurnId: turn.turn.priorTurnId,
    });
  }
  const evidenceTurnId = (() => {
    if (
      !turn ||
      turn.turn.state !== "completed" ||
      turn.turn.campaignId !== campaignId ||
      turn.turn.sessionId !== sessionId
    )
      return undefined;
    if (turn.turn.mode === "original") return turn.turn.turnId;
    let prior = turn.turn.priorTurnId;
    const visited = new Set<string>([turn.turn.turnId]);
    while (prior && visited.size < 32 && !visited.has(prior)) {
      visited.add(prior);
      const known = observedTurnsRef.current.get(prior);
      if (!known) break;
      if (known.mode === "original") return known.state === "completed" ? prior : undefined;
      prior = known.priorTurnId;
    }
    return derivedEvidence?.source === turn.turn.turnId ? derivedEvidence.root : undefined;
  })();

  const receive = useCallback(
    (event: AdventureTurnStreamEvent) => {
      if (!activeRef.current) return;
      setLiveEvents((events) => [...events, event]);
      switch (event.type) {
        case "turn_started": {
          const id = event.payload.turn.turnId;
          deliveryTurnIdRef.current = id;
          clearLock();
          if (event.payload.turn.mode === "original") {
            clearDraftRef.current();
            setContextNotice("");
          }
          setPhase("streaming");
          turnChangeRef.current?.(id);
          persist({ turnId: id, selectedActorId: event.payload.turn.actorId, streamPhase: "streaming" });
          break;
        }
        case "agent_status":
          if (event.payload.status === "awaiting-confirmation") setPhase("awaiting-confirmation");
          break;
        case "tool_proposed":
        case "mechanics_committed":
        case "narration_preview":
        case "narration_delta":
        case "choice":
          break;
        case "confirmation_required":
          setPhase("awaiting-confirmation");
          break;
        case "terminal": {
          setResumeToken(undefined);
          const locator = {
            turnId: event.payload.turn.turnId,
            actorId: event.payload.turn.actorId,
            allowResumeToken: false,
            priorTurnId: event.payload.turn.priorTurnId,
          };
          setPendingTurnReconciliation(locator);
          void reconcileKnownTurn(locator);
          break;
        }
      }
    },
    [clearLock, persist, reconcileKnownTurn],
  );

  const openStream = useCallback(
    (request: PlayStreamRequest) => {
      deliveryTurnIdRef.current = null;
      setError(null);
      setLiveEvents([]);
      setPhase("streaming");
      const handle = api.streamAdventureTurn(request, receive);
      streamRef.current = handle;
      let knownTurnId: string | null = request.kind === "resume" ? (request.expected.turnId ?? null) : null;
      void handle.turnId
        .then((turnId) => {
          knownTurnId = turnId;
          if (!activeRef.current) return;
          turnChangeRef.current?.(turnId);
          deliveryTurnIdRef.current = turnId;
          const actorId = request.kind === "resume" ? request.expected.actorId : request.actorId;
          persist({
            turnId,
            selectedActorId: actorId,
            ...(request.kind === "resume" ? { resumeToken: request.resumeToken } : {}),
            streamPhase: "streaming",
          });
        })
        .catch(() => undefined);
      void handle.done
        .catch(async (failure: unknown) => {
          if (!activeRef.current || (failure instanceof Error && failure.name === "AbortError")) return;
          const actorId = request.kind === "resume" ? request.expected.actorId : request.actorId;
          if (knownTurnId) {
            const prior =
              request.kind === "resume"
                ? request.expected.priorTurnId
                : request.kind === "initial"
                  ? null
                  : request.priorTurnId;
            const locator = {
              turnId: knownTurnId,
              actorId,
              allowResumeToken: request.kind === "resume",
              priorTurnId: prior,
            };
            setPendingTurnReconciliation(locator);
            await reconcileKnownTurn(locator);
            return;
          }
          if (
            request.kind === "initial" &&
            failure instanceof ApiError &&
            failure.status >= 400 &&
            failure.status < 500
          ) {
            clearLock();
            setPhase("idle");
            await refreshBootstrap().catch(() => undefined);
            setError(
              failure.status === 409
                ? "Campaign state changed. Latest play state is loaded. If you attached character references, reopen the sheet to refresh them, then submit the declaration again explicitly."
                : "The declaration was rejected before a turn was committed. Correct it and submit explicitly.",
            );
            return;
          }
          // Another telling of a finished turn can fail without anything being in doubt.
          setPhase(request.kind.startsWith("narration-") ? "terminal" : "ambiguous");
          setError(
            request.kind === "initial"
              ? "No turn identity was received. Use authoritative reconciliation; the declaration will not be replayed."
              : "No derivative turn identity was received. The narration request will not be replayed automatically.",
          );
        })
        .finally(() => {
          if (streamRef.current === handle) streamRef.current = null;
        });
    },
    [api, clearLock, persist, receive, reconcileKnownTurn, refreshBootstrap],
  );
  const cancelLiveDelivery = useCallback(() => {
    const handle = streamRef.current;
    if (!handle) return;
    handle.cancelDelivery();
    streamRef.current = null;
    setPhase("ambiguous");
    const id = deliveryTurnIdRef.current,
      actor = selectedActorRef.current;
    if (id && actor) {
      const locator = { turnId: id, actorId: actor, allowResumeToken: true };
      setPendingTurnReconciliation(locator);
      void reconcileKnownTurn(locator);
    } else
      setError(
        "Live delivery stopped before the turn locator arrived. Reconcile the submitted declaration before continuing.",
      );
  }, [reconcileKnownTurn]);

  const resumedTokenRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      !bootstrap ||
      !resumeToken ||
      !turn ||
      bootstrap.principal.role === "observer" ||
      resumedTokenRef.current === resumeToken
    )
      return;
    resumedTokenRef.current = resumeToken;
    openStream({
      kind: "resume",
      resumeToken,
      expected: {
        campaignId,
        sessionId,
        actorId: turn.turn.actorId,
        turnId: turn.turn.turnId,
        priorTurnId: turn.turn.priorTurnId,
      },
    });
  }, [bootstrap, campaignId, openStream, resumeToken, sessionId, turn]);

  async function submit(declaration: string) {
    if (
      submitInFlightRef.current ||
      sessionLocked ||
      roomToolsLocked ||
      !authorizationCanAct ||
      !selectedActorId ||
      phase === "streaming" ||
      phase === "ambiguous" ||
      phase === "awaiting-confirmation"
    )
      return;
    submitInFlightRef.current = true;
    setPhase("streaming");
    const references = sheetContext.map((entry) => entry.reference);
    try {
      const latest = await refreshForAction();
      if (
        !latest.playableActors.some((actor) => actor.actorId === selectedActorRef.current) ||
        latest.principal.role === "observer"
      ) {
        clearAdventureState();
        return;
      }
      if (readPendingInitial(campaignId, sessionId)) {
        setPendingInitial(readPendingInitial(campaignId, sessionId));
        setPhase("ambiguous");
        setError("A prior declaration is locked until its exact durable key is reconciled.");
        return;
      }
      const key = idempotency();
      const locator = { campaignId, sessionId, actorId: selectedActorRef.current, idempotencyKey: key };
      setResumeToken(undefined);
      resumedTokenRef.current = null;
      setPendingInitial(locator);
      try {
        localStorage.setItem(lockKey(campaignId, sessionId), JSON.stringify(locator));
      } catch {
        /* in-memory lock remains */
      }
      openStream({
        kind: "initial",
        ...locator,
        declaration,
        ...(references.length ? { sheetReferences: references } : {}),
        expectedRevision: latest.expectedRevision,
      });
    } catch {
      submitInFlightRef.current = false;
      setPhase("idle");
      setError("Latest campaign play state could not be loaded. Nothing was submitted.");
    }
  }

  useEffect(() => {
    if (phase !== "streaming") submitInFlightRef.current = false;
  }, [phase]);

  async function reconcilePendingInitial() {
    const locator = pendingInitial ?? readPendingInitial(campaignId, sessionId);
    if (!locator || phase === "streaming") return;
    setError(null);
    try {
      const found = await api.reconcileInitialAdventureTurn(locator);
      if (!found) {
        setPhase("ambiguous");
        setError(
          "No committed turn is visible for this exact key. A race is still possible; the declaration remains locked and will not be replayed.",
        );
        await refreshBootstrap().catch(() => undefined);
        return;
      }
      clearDraftRef.current();
      setContextNotice("");
      await applyReconciled(found, true);
    } catch {
      setPhase("ambiguous");
      setError("Authoritative initial-turn reconciliation is unavailable. The declaration remains locked.");
    }
  }

  const narrateVariant = useCallback(
    async (kind: "narration-retry" | "narration-swipe") => {
      if (
        sessionLocked ||
        roomToolsLocked ||
        !turn ||
        !["completed", "cancelled", "failed"].includes(turn.turn.state) ||
        !["idle", "terminal"].includes(phase) ||
        !selectedActorId
      )
        return;
      setPhase("streaming");
      try {
        const latest = await refreshForAction();
        openStream({
          kind,
          campaignId,
          sessionId,
          actorId: selectedActorId,
          priorTurnId: turn.turn.turnId,
          expectedRevision: latest.expectedRevision,
          idempotencyKey: idempotency(),
        });
      } catch {
        setPhase("terminal");
        setError("Latest play state could not be loaded. No narration variant was submitted.");
      }
    },
    [campaignId, openStream, phase, refreshForAction, roomToolsLocked, selectedActorId, sessionId, sessionLocked, turn],
  );

  /**
   * One automatic narration retry per original deterministic turn.
   * The committed turn and its receipts stay authoritative: the retry is the existing
   * narration derivative, which never re-executes mechanics, and a failed or rejected
   * provider call settles back to the same deterministic line. Trigger rule:
   * the preference is on, play is ready (actionable, actor selected, idle/terminal,
   * unlocked), the active turn is a completed original for the selected actor whose
   * authoritative narration source is `deterministic-fallback`, and it either carries
   * public receipts (a mechanics turn) or is a hold: an original turn with no committed
   * receipt and no pending confirmation or proposal, whose deterministic fallback would
   * otherwise be the player's only narration. Derivative turns are never auto-narrated.
   * The attempted set plus the active-derivative and transcript checks keep refreshes,
   * re-renders, and delivery recovery from dispatching a second provider call for the
   * same turn.
   */
  useEffect(() => {
    if (!preferences.autoNarrateMechanics || !bootstrap || !turn || !selectedActorId) return;
    if (
      !authorizationCanAct ||
      bootstrap.principal.role === "observer" ||
      !bootstrap.session.adventureEligible ||
      !bootstrap.session.active ||
      bootstrap.playableActors.length === 0
    )
      return;
    if (sessionLocked || roomToolsLocked || !["idle", "terminal"].includes(phase)) return;
    const projection = turn.turn;
    if (
      projection.state !== "completed" ||
      projection.mode !== "original" ||
      projection.priorTurnId ||
      projection.actorId !== selectedActorId
    )
      return;
    if (turn.narrationStatus.status !== "completed" || turn.narrationStatus.source !== "deterministic-fallback") return;
    // A held turn commits no mechanics receipts; the deterministic fallback is its only
    // narration. Retry it too, but only once every confirmation and proposal has settled.
    const held = turn.receipts.length === 0;
    if (
      held &&
      (turn.confirmation.state === "pending" ||
        turn.proposals.some((proposal) => proposal.confirmation.state === "pending"))
    )
      return;
    if (autoNarratedTurnsRef.current.has(projection.turnId)) return;
    // Wait for the authoritative transcript before deciding whether a derivative
    // already narrated this root in an earlier page session.
    if (transcriptState === "loading") return;
    // The transcript collapses every derivative onto its root turn and reports that
    // root's own deterministic text until a derivative durably writes prose. Different
    // text for this root therefore means a derivative already narrated it. The one case
    // this cannot see is a derivative that also fell back to identical text; the
    // attempted set remains the only in-session guard there.
    if (transcript.some((entry) => entry.turnId === projection.turnId && entry.narration !== turn.narrationStatus.text))
      return;
    autoNarratedTurnsRef.current.add(projection.turnId);
    void narrateVariant("narration-retry");
  }, [
    authorizationCanAct,
    bootstrap,
    narrateVariant,
    phase,
    preferences.autoNarrateMechanics,
    roomToolsLocked,
    selectedActorId,
    sessionLocked,
    transcript,
    transcriptState,
    turn,
  ]);

  const setActor = (actorId: string) => {
    if (!bootstrap?.playableActors.some((actor) => actor.actorId === actorId)) return;
    if (sessionLocked || roomToolsLocked || !authorizationCanAct || !["idle", "terminal"].includes(phase)) return;
    if (sheetState.kind !== "closed") {
      sheetRequestRef.current += 1;
      setSheetState({ kind: "closed" });
      if (activeTool === "character") closeTool();
    }
    setSelectedActorId(actorId);
    selectedActorRef.current = actorId;
    selectedChangeRef.current?.(actorId);
    setPendingPrefill(null);
    setContextNotice(
      surface === "story"
        ? "Each hero keeps the words you wrote for them."
        : "Switched character. Each character keeps their own draft and references in this tab.",
    );
    persist({
      ...(turn ? { turnId: turn.turn.turnId } : {}),
      selectedActorId: actorId,
      ...(resumeToken ? { resumeToken } : {}),
      streamPhase: phase,
    });
  };
  const pending = turn?.confirmation.state === "pending" ? turn.confirmation : null;
  const confirmationApi = useMemo(
    () => ({ confirmAdventureTurn: api.confirmAdventureTurn, getAdventureTurn: api.getAdventureTurn }),
    [api],
  );
  const activeBinding = turn
    ? {
        campaignId,
        sessionId,
        actorId: turn.turn.actorId,
        turnId: turn.turn.turnId,
        priorTurnId: turn.turn.priorTurnId,
      }
    : null;
  if (!bootstrap)
    return (
      <main className="living-atlas atlas-loading">
        <p className="atlas-kicker">Velvet</p>
        {bootstrapError ? (
          <>
            <p role="alert">{bootstrapError}</p>
            <div className="button-row">
              <button type="button" onClick={() => void loadBootstrap()}>
                Try again
              </button>
              <button type="button" onClick={onBack}>
                Leave
              </button>
            </div>
          </>
        ) : (
          <p role="status">Opening the game…</p>
        )}
      </main>
    );
  const actionable =
    authorizationCanAct &&
    bootstrap.session.adventureEligible &&
    bootstrap.session.active &&
    bootstrap.principal.role !== "observer" &&
    bootstrap.playableActors.length > 0;
  const referenceReady =
    actionable &&
    !sessionLocked &&
    !roomToolsLocked &&
    (phase === "idle" || phase === "terminal") &&
    Boolean(selectedActorId);
  const toolBlocked = dmLocked || sessionLocked || !actionable || !["idle", "terminal"].includes(phase);
  const audience = bootstrap.principal.role === "owner" || bootstrap.principal.role === "gm" ? "gm" : "player";
  // A completed opening run is the durable "already started" signal. Until the
  // Director history loads the action stays disabled rather than guessing.
  const startupLoaded = dmHistory !== null;
  const startupUnstarted =
    startupLoaded && !dmHistory.runs.some((run) => run.intent === "open" && run.state === "completed");
  const actorNames = new Map([
    ...(tableData?.party ?? []).map((member) => [member.actorId, member.name] as const),
    ...bootstrap.playableActors.map((actor) => [actor.actorId, actor.name] as const),
  ]);
  const { canView: canViewDice, canRoll: canRollDice } = bootstrap.capabilities.campaignDice;
  const playBlocker =
    !authorizationCanAct || bootstrap.principal.role === "observer"
      ? "Observer access is read-only."
      : !bootstrap.session.active
        ? "This attached room has stopped and is read-only."
        : !bootstrap.session.adventureEligible
          ? "Adventure turns are unavailable. Publish the campaign and use an attached active room with a finalized participating character."
          : bootstrap.playableActors.length === 0
            ? "No controlled actor is available in this room. Review character finalization, room participants, and campaign control."
            : null;
  const canManageReadyCheck =
    authorizationCanAct && (bootstrap.principal.role === "owner" || bootstrap.principal.role === "gm");
  const canReadyForCheck =
    authorizationCanAct &&
    !canManageReadyCheck &&
    Boolean(selectedActorId) &&
    Boolean(readyCheck?.check?.waiting.some((actor) => actor.actorId === selectedActorId));
  async function runReadyCheck(action: CampaignReadyCheckCommand["action"]) {
    const command = api.commandReadyCheck;
    if (!command || !readyCheck || readyCheckPending) return;
    setReadyCheckPending(true);
    try {
      const response = await command(campaignId, sessionId, {
        action,
        expectedRevision: readyCheck.expectedRevision,
        idempotencyKey: `ready-check-${createClientId()}`,
        ...(action === "ready" ? { actorId: selectedActorId } : {}),
      });
      if (activeRef.current) setReadyCheck(response);
    } catch {
      if (activeRef.current) setError("The ready check could not be updated. Refresh before trying again.");
    } finally {
      if (activeRef.current) setReadyCheckPending(false);
    }
  }
  function closeTool() {
    setActiveTool(null);
    const origin = toolOriginRef.current;
    queueMicrotask(() => {
      if (origin?.isConnected) origin.focus({ preventScroll: true });
    });
  }
  function openTool(tool: AtlasTool) {
    if (activeTool === tool) {
      closeTool();
      return;
    }
    let focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const menu = focused?.closest<HTMLDialogElement>("dialog.table-dialog");
    if (menu) {
      menu.close();
      focused = document.querySelector<HTMLElement>(".table-menu-button");
      focused?.focus();
    }
    if (!activeTool)
      toolOriginRef.current =
        focused && focused !== document.body
          ? focused
          : document.querySelector<HTMLElement>(
              `[data-atlas-tool="${tool === "inventory" || tool === "advancement" ? "character" : tool}"]`,
            );
    setActiveTool(tool);
    setVisitedTools((current) => (current.includes(tool) ? current : [...current, tool]));
    if (tool === "character") void openSheet();
    // Bring the opened tool into view: scroll its pane when it scrolls, otherwise the page on narrow layouts.
    if (typeof window !== "undefined") {
      requestAnimationFrame(() => {
        const pane = document.getElementById("campaign-quick-tools");
        const slot = pane?.querySelector<HTMLElement>(`#atlas-${tool}`) ?? null;
        if (pane && slot && pane.scrollHeight > pane.clientHeight + 1)
          pane.scrollTo({ top: Math.max(0, slot.offsetTop - 8), behavior: "smooth" });
        else if (typeof window.matchMedia === "function" && window.matchMedia("(max-width: 1100px)").matches)
          pane?.scrollIntoView({ block: "start" });
      });
    }
  }
  async function openSheet() {
    if (
      !referenceReady ||
      !selectedActorId ||
      !bootstrap?.playableActors.some((actor) => actor.actorId === selectedActorId)
    )
      return;
    const actorId = selectedActorId;
    const request = ++sheetRequestRef.current;
    setSheetState({ kind: "loading", actorId });
    try {
      const sheet = await api.getActorGameplaySheet(actorId);
      if (!activeRef.current || request !== sheetRequestRef.current || selectedActorRef.current !== actorId) return;
      if (sheet.identity.actorId !== actorId) throw new Error("Character sheet identity did not match");
      if (surface === "story") {
        // The sentence follows the play sheet: a piece that is no longer true says so where it stands.
        setSheetState({ kind: "ready", actorId, sheet });
        return;
      }
      const currentEntries = new Map(
        gameplaySheetEntries(sheet).map((entry) => [sheetReferenceKey(entry.reference), entry]),
      );
      setSheetContext((current) =>
        current.flatMap((entry) => currentEntries.get(sheetReferenceKey(entry.reference)) ?? []),
      );
      const removed = sheetContext.filter((entry) => !currentEntries.has(sheetReferenceKey(entry.reference))).length;
      setContextNotice(
        removed
          ? `Sheet refreshed. ${removed} ${removed === 1 ? "reference is" : "references are"} no longer available and ${removed === 1 ? "was" : "were"} removed. Your words are unchanged.`
          : sheetContext.length
            ? "Selected references refreshed with current sheet values."
            : "",
      );
      setSheetState({ kind: "ready", actorId, sheet });
    } catch (failure) {
      if (!activeRef.current || request !== sheetRequestRef.current) return;
      const denied = failure instanceof ApiError && (failure.status === 403 || failure.status === 404);
      setSheetState({
        kind: "error",
        actorId,
        message: denied
          ? "This character sheet is unavailable with your current access."
          : "The character sheet could not be loaded. Nothing was changed.",
      });
    }
  }
  function toggleSheetReference(entry: SheetContextEntry) {
    if (!referenceReady) return;
    const key = sheetReferenceKey(entry.reference);
    setSheetContext((current) =>
      current.some((item) => sheetReferenceKey(item.reference) === key)
        ? current.filter((item) => sheetReferenceKey(item.reference) !== key)
        : current.length < MAX_SHEET_REFERENCES
          ? [...current, entry]
          : current,
    );
    setContextNotice(
      `${entry.label} ${sheetContext.some((item) => sheetReferenceKey(item.reference) === key) ? "removed from" : "added to"} your ${surface === "story" ? "message" : "action context"}.`,
    );
  }
  function backToDraft() {
    setActiveTool(null);
    setTableView("story");
    requestAnimationFrame(() => {
      composerRef.current?.focus();
      composerRef.current?.scrollIntoView?.({ block: "nearest" });
    });
  }

  const role =
    bootstrap.principal.role === "observer" || !authorizationCanAct
      ? "Spectator"
      : audience === "gm"
        ? "Game master"
        : "Player";
  const sceneImageAvailable = imagesEnabled && Boolean(sceneImageApi) && authorizationCanAct;
  const scene = activeScene ?? { sceneKey: `session:${sessionId}`, label: "This room" };
  // Rewind is an owner and GM tool; it is hidden from players and observers entirely.
  const rewindAvailable = audience === "gm" && authorizationCanAct && Boolean(api.campaignRewind);
  const rewindBlockedReason =
    phase !== "idle" && phase !== "terminal"
      ? "A turn is running. Rewind becomes available when the DM has finished responding."
      : activeFight
        ? "A fight is in progress. Finish the encounter before rewinding."
        : sessionLocked || roomToolsLocked
          ? "Finish the open review or session operation before rewinding."
          : null;
  // Sheet, Director, world and transcript reads all reload from the server after a committed rewind.
  function afterRewind() {
    setRewindRevision((value) => value + 1);
    refreshAfterTool();
    void refreshTranscript(false);
    if (sheetState.kind !== "closed") void openSheet();
  }
  const tools: AtlasTool[] = [
    "director",
    "character",
    "dice",
    "travel",
    "context",
    "combat",
    ...(audience === "gm" && authorizationCanAct
      ? ["gm" as const, "security" as const, "create" as const, ...(sceneImageAvailable ? ["images" as const] : [])]
      : []),
    ...(rewindAvailable ? ["rewind" as const] : []),
    "help",
  ];
  const worldViewApi: MaterializedWorldPanelApi | null =
    api.getCampaignPresentCast &&
    api.getNpcShop &&
    api.getShop &&
    api.listCampaignFactions &&
    api.getCampaignGeneratedPlanning
      ? {
          getWorld: api.getCampaignWorld,
          getPresentCast: api.getCampaignPresentCast,
          getNpcShop: api.getNpcShop,
          getShop: api.getShop,
          listFactions: api.listCampaignFactions,
          listQuests: api.listCampaignQuests,
          getGeneratedPlanning: api.getCampaignGeneratedPlanning,
        }
      : null;
  const freeformSeekApi: FreeformSeekApi | null =
    api.seekFreeformFaction && api.seekFreeformQuest && api.seekFreeformRumor
      ? { seekFaction: api.seekFreeformFaction, seekQuest: api.seekFreeformQuest, seekRumor: api.seekFreeformRumor }
      : null;
  const campaignNav = onNavigate ? (
    <label className="campaign-nav-select">
      <select
        aria-label="Open a campaign destination"
        disabled={sessionLocked || roomToolsLocked}
        value=""
        onChange={(event) => {
          const destination = event.target.value as CampaignDestination;
          if (destination && !sessionLocked && !roomToolsLocked) onNavigate(destination);
        }}
      >
        <option value="">Campaign views…</option>
        {campaignDestinations(bootstrap.principal.role, Boolean(worldApi), combatAvailable)
          .filter((item) => item.id !== "play")
          .map((item) => (
            <option key={item.id} value={item.id} disabled={!item.enabled}>
              {item.label}
            </option>
          ))}
      </select>
    </label>
  ) : null;
  function applyPrefill(value: string, mode: "replace" | "append") {
    if (!referenceReady) return;
    setDeclaration((current) =>
      mode === "replace" || current.length === 0 ? value : `${current}${/\s$/.test(current) ? "" : " "}${value}`,
    );
    setPendingPrefill(null);
    backToDraft();
  }
  const prefill = (value: string) => {
    if (!referenceReady) return;
    if (declaration.trim().length === 0) {
      applyPrefill(value, "replace");
      return;
    }
    setPendingPrefill(value);
    setActiveTool(null);
    setTableView("story");
    requestAnimationFrame(() => {
      prefillReviewRef.current?.focus();
      prefillReviewRef.current?.scrollIntoView?.({ block: "nearest" });
    });
  };
  const activeActorName = bootstrap.playableActors.find((actor) => actor.actorId === selectedActorId)?.name ?? null;
  // The easier start: a welcome for whoever has not played here yet, and first moves that fit the moment.
  const firstMoves = firstMovesFor(tableData);
  // Whether this hero has played here, from the table (which counts every turn) rather than the story read, which holds
  // only the latest turns. An older server leaves it to the story read.
  const tableForHero = tableData?.party.some((member) => member.you && member.actorId === selectedActorId)
    ? tableData
    : null;
  const playedHere =
    tableForHero?.played !== undefined
      ? tableForHero.played
      : transcriptState === "ready"
        ? transcript.some((entry) => entry.actorId === selectedActorId)
        : null;
  const welcomeShown =
    surface === "story" &&
    actionable &&
    activeActorName !== null &&
    !welcomeSeen &&
    (!api.getTableView || tableData !== null) &&
    playedHere === false &&
    !tableData?.fight &&
    !activeFight;
  const dismissWelcome = () => markWelcomeSeen();
  const welcomeNode = welcomeShown ? (
    <WelcomeCard
      heroName={activeActorName}
      campaignId={campaignId}
      sessionId={sessionId}
      place={tableData?.scene?.place}
      description={tableData?.scene?.description ?? activeScene?.description}
      getStorySoFar={api.getStorySoFar}
      moves={firstMoves}
      disabled={!referenceReady}
      onPick={(text) => {
        dismissWelcome();
        prefill(text);
      }}
      onDismiss={() => {
        dismissWelcome();
        backToDraft();
      }}
      onHelp={() => openTool("help")}
    />
  ) : null;
  const storyNew = transcript.length === 0 && legacyMessages.length === 0;
  const movesNode =
    surface === "story" && referenceReady && !welcomeShown && !storyNew && !pendingPrefill && !declaration.trim() ? (
      <FirstMoves moves={firstMoves} onPick={prefill} compact />
    ) : null;
  const actorSelector =
    bootstrap.principal.role !== "observer" && authorizationCanAct && bootstrap.playableActors.length > 0 ? (
      <p className="atlas-actor-readonly">
        <span>Acting as</span>
        <strong>{activeActorName ?? "No character selected"}</strong>
        <span className="atlas-actor-hint">Change character in the composer.</span>
      </p>
    ) : (
      <span className="atlas-kicker">Read-only viewpoint</span>
    );
  const contextNode = (
    <section
      id="campaign-context-panel"
      className="campaign-context-drawer campaign-context-pane"
      aria-label="Living map"
      tabIndex={-1}
    >
      <CampaignContextDrawer
        key={`context-main:${authorizationGeneration}:${audience}`}
        mapsOnly
        commandsBlocked={dmLocked}
        readOnly={
          !actionable ||
          sessionLocked ||
          combatLocked ||
          travelLocked ||
          inventoryLocked ||
          advancementLocked ||
          !["idle", "terminal"].includes(phase) ||
          !selectedActorId
        }
        campaignId={campaignId}
        sessionId={sessionId}
        selectedActorId={selectedActorId || null}
        playableActorIds={bootstrap.playableActors.map((actor) => actor.actorId)}
        audience={audience}
        authorizationGeneration={authorizationGeneration}
        widgets={preferences.widgets}
        refreshKey={reconciliationRevision + liveRefreshRevision}
        api={api}
        onSceneResolved={resolveScene}
        onPrefillDeclaration={prefill}
        onOpenWorld={() => openTool("travel")}
        onOpenCombat={() => openTool("combat")}
      />
    </section>
  );
  const quickNode = actorToolsApi ? (
    <CampaignQuickPanel
      compact={surface === "story"}
      campaignId={campaignId}
      selectedActorId={selectedActorId || null}
      actors={bootstrap.playableActors}
      getSheet={api.getActorGameplaySheet}
      selectedKeys={new Set(sheetContext.map((entry) => sheetReferenceKey(entry.reference)))}
      onReference={toggleSheetReference}
      refreshKey={reconciliationRevision + liveRefreshRevision}
      canOpenSheet={referenceReady}
      onOpenSheet={() => openTool("character")}
    />
  ) : (
    <p className="quick-panel-note">Heroes cannot be shown in this game.</p>
  );
  const declaringNotice = bootstrap.declaring?.find((actor) => actor.actorId !== selectedActorId)?.name ?? null;
  const noticesNode = (
    <>
      {declaringNotice && (
        <p className="atlas-notice" role="status">
          {declaringNotice} is declaring now.
        </p>
      )}
      {error && (
        <p className="atlas-notice" role="alert">
          {error}
        </p>
      )}
      {playBlocker && (
        <p className="atlas-notice" role="status">
          {playBlocker}
        </p>
      )}
      {dmLocked && (
        <p className="atlas-notice" role="status">
          {dmHistory
            ? "Director work needs review or recovery. Open Director; takeover remains available to the GM."
            : "Table state is being checked or needs review. Open Director for details."}
        </p>
      )}
      {(sessionLocked || combatLocked || travelLocked || inventoryLocked || advancementLocked) && (
        <p className="atlas-notice" role="status">
          {sessionLocked
            ? "A GM session operation needs review or recovery. Open GM tools to continue."
            : travelLocked
              ? "Travel needs review or recovery. Open Travel to continue."
              : inventoryLocked || advancementLocked
                ? "A character operation needs review or recovery. Open Character tools to continue."
                : "A combat operation needs completion or recovery. Open Combat & rewards to continue."}
        </p>
      )}
    </>
  );
  const reconcileNode = (
    <>
      {pendingPrefill && (
        <div
          ref={prefillReviewRef}
          tabIndex={-1}
          className="atlas-reconcile"
          role="group"
          aria-label="Insert suggested action"
        >
          <p>You already have a declaration. Append the suggestion or replace what you wrote?</p>
          <div className="button-row">
            <button type="button" onClick={() => applyPrefill(pendingPrefill, "append")}>
              Append suggestion
            </button>
            <button type="button" onClick={() => applyPrefill(pendingPrefill, "replace")}>
              Replace declaration
            </button>
            <button type="button" onClick={() => setPendingPrefill(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {pendingInitial && phase === "ambiguous" && actionable && (
        <div className="atlas-reconcile">
          <p>A submitted declaration has no confirmed turn identity.</p>
          <button type="button" onClick={() => void reconcilePendingInitial()}>
            Reconcile submitted declaration
          </button>
        </div>
      )}
      {pendingTurnReconciliation && phase === "ambiguous" && actionable && (
        <div className="atlas-reconcile">
          <p>A known turn needs authoritative reconciliation.</p>
          <button type="button" onClick={() => void reconcileKnownTurn(pendingTurnReconciliation)}>
            Reconcile known turn
          </button>
        </div>
      )}
    </>
  );
  const dmNoticeNode = (
    <>
      <p className="atlas-notice">
        Table DM:{" "}
        {(dmHistory?.control.mode ?? bootstrap.dm?.mode) === "human"
          ? "Human DM"
          : (dmHistory?.control.mode ?? bootstrap.dm?.mode) === "ai"
            ? "AI DM / no human DM"
            : "Status unavailable"}
        .{" "}
        <button type="button" onClick={() => openTool("director")}>
          Manage director
        </button>
      </p>
      <CampaignStartupAction
        campaignId={campaignId}
        sessionId={sessionId}
        role={bootstrap.principal.role}
        canAct={authorizationCanAct}
        unstarted={startupUnstarted}
        loaded={startupLoaded}
        onStarted={refreshAfterTool}
      />
    </>
  );
  const replayToggleNode = (
    <div className="atlas-turn-tools" aria-label="Replay">
      <button
        type="button"
        className="ghost"
        aria-pressed={replayOpen}
        onClick={() => {
          setReplayOpen((open) => !open);
          setTableView("story");
          document.querySelector<HTMLDialogElement>("dialog.table-dialog[open]")?.close();
          requestAnimationFrame(() => document.getElementById("table-story")?.focus());
        }}
      >
        {replayOpen ? "Close replay" : "Replay the story so far"}
      </button>
    </div>
  );
  const confirmationNode =
    actionable && pending && activeBinding ? (
      <ConfirmationBanner
        turnId={turn!.turn.turnId}
        revision={turn!.turn.revision}
        proposals={turn!.proposals}
        proposalIds={pending.proposalIds}
        expiresAt={pending.expiresAt}
        binding={activeBinding}
        api={confirmationApi}
        restoreFocusRef={composerRef}
        plain={surface === "story"}
        onReconciled={(value, token) => {
          void applyReconciled({ ...value, ...(token ? { resumeToken: token } : {}) }, true);
        }}
      />
    ) : null;
  const retellNode =
    actionable && turn && referenceReady && ["completed", "cancelled", "failed"].includes(turn.turn.state) ? (
      <>
        <button type="button" onClick={() => void narrateVariant("narration-retry")}>
          Tell it again
        </button>
        <button type="button" onClick={() => void narrateVariant("narration-swipe")}>
          Tell it another way
        </button>
      </>
    ) : null;
  const conversationNode = replayOpen ? (
    <CampaignReplay
      campaignId={campaignId}
      sessionId={sessionId}
      dmHistory={dmHistory}
      transcript={transcript}
      actorNames={actorNames}
      trace={api}
      onExit={() => setReplayOpen(false)}
    />
  ) : (
    <>
      <CampaignConversation
        transcript={transcript}
        transcriptState={transcriptState}
        legacyMessages={legacyMessages}
        legacyParticipants={legacyParticipants}
        current={turn}
        liveEvents={liveEvents}
        actorNames={actorNames}
        onPrefillChoice={prefill}
        canPrefill={referenceReady}
        storyMode={surface === "story"}
        visible={surface !== "story" || tableView === "story"}
        directorHistory={surface === "story" ? dmHistory : undefined}
        receipts={{ campaignId, api: receiptApi }}
        turnTools={surface === "story" ? retellNode : undefined}
        viewer={together ? { actorId: selectedActorId, place: viewerPlace(tableData) } : null}
        recap={
          api.getStorySoFar && (
            <StorySoFarCard
              key={`${campaignId}:${sessionId}`}
              campaignId={campaignId}
              sessionId={sessionId}
              getStorySoFar={api.getStorySoFar}
              returning
              playing={phase === "streaming"}
            />
          )
        }
        emptyState={
          surface === "story" && actionable ? (
            <FirstTurnGuide
              disabled={!referenceReady}
              moves={welcomeShown ? [] : firstMoves}
              onSuggestion={prefill}
              onHelp={() => openTool("help")}
            />
          ) : undefined
        }
      />
      {surface !== "story" && confirmationNode}
      {surface !== "story" && turn && (
        <MechanicReceiptCard campaignId={campaignId} links={turn.receipts} api={api} compact />
      )}
      {surface !== "story" && actionable && turn && ["completed", "cancelled", "failed"].includes(turn.turn.state) && (
        <div className="atlas-turn-tools" aria-label="Adventure narration alternatives">
          <button type="button" disabled={!referenceReady} onClick={() => void narrateVariant("narration-swipe")}>
            Swipe narration
          </button>
          <button type="button" disabled={!referenceReady} onClick={() => void narrateVariant("narration-retry")}>
            Retry narration
          </button>
        </div>
      )}
      {surface !== "story" && actionable && streamRef.current && (
        <div className="atlas-turn-tools">
          <button type="button" onClick={cancelLiveDelivery}>
            Stop receiving live updates
          </button>
        </div>
      )}
    </>
  );
  // The Command Center moves the DM chronicle into the right rail as a compact card;
  // the legacy atlas keeps the original full chronicle above the conversation column.
  // Replay replaces the conversation, and previously hid the chronicle there too.
  const hasChronicle = !replayOpen && Boolean(dmHistory?.runs.some((run) => run.narration));
  const chronicleNode = hasChronicle ? <CampaignDmChronicle history={dmHistory} compact /> : null;
  const legacyChronicleNode = hasChronicle ? <CampaignDmChronicle history={dmHistory} /> : null;
  const voiceNode = (
    <VoiceControls
      campaignId={campaignId}
      contextKey={JSON.stringify([
        sessionId,
        authorizationGeneration,
        authorizationCanAct,
        phase,
        sessionLocked,
        roomToolsLocked,
        bootstrap.session.active,
        turn?.turn.turnId ?? "",
        turn?.turn.state ?? "",
      ])}
    />
  );
  const readyCheckNode =
    api.getReadyCheck && readyCheck ? (
      <ReadyCheckBanner
        enabled={readyCheck.enabled}
        check={readyCheck.check}
        canManage={canManageReadyCheck}
        canReady={canReadyForCheck}
        onEnable={api.commandReadyCheck ? () => void runReadyCheck("enable") : undefined}
        onStart={api.commandReadyCheck ? () => void runReadyCheck("start") : undefined}
        onReady={api.commandReadyCheck ? () => void runReadyCheck("ready") : undefined}
        onDismiss={api.commandReadyCheck ? () => void runReadyCheck("dismiss") : undefined}
      />
    ) : null;
  const combatBarNode =
    actionable && combatAvailable && combatApi ? (
      <CombatCommandBar
        campaignId={campaignId}
        sessionId={sessionId}
        controlledActorId={selectedActorId || undefined}
        canManage={authorizationCanAct && (bootstrap.principal.role === "owner" || bootstrap.principal.role === "gm")}
        api={combatApi}
        refreshKey={reconciliationRevision + liveRefreshRevision}
        disabled={!referenceReady}
        reviewInTool={surface === "story"}
        slim={surface === "story"}
        autonomyLevel={autonomyLevel}
        onOpenCombat={() => openTool("combat")}
        onInsertDeclaration={prefill}
        onChanged={refreshAfterTool}
      />
    ) : null;
  const situationNode =
    actionable && combatAvailable && combatApi ? (
      <SituationActions
        campaignId={campaignId}
        sessionId={sessionId}
        controlledActorId={selectedActorId || undefined}
        api={combatApi}
        refreshKey={reconciliationRevision + liveRefreshRevision}
        disabled={!referenceReady}
        onInsert={prefill}
        compact={surface === "story"}
      />
    ) : null;
  const sendAction = (words: string) => {
    setTableView("story");
    builder.rememberSent();
    void submit(words);
  };
  const removeReference = (key: string) => {
    setSheetContext((current) => current.filter((entry) => sheetReferenceKey(entry.reference) !== key));
    setContextNotice("Reference removed. Your words are unchanged.");
  };
  const clearReferences = () => {
    setSheetContext([]);
    setContextNotice("References cleared. Your words are unchanged.");
  };
  const composerNode = (
    <AdventureActionComposer
      actors={bootstrap.playableActors}
      selectedActorId={selectedActorId}
      role={authorizationCanAct ? bootstrap.principal.role : "observer"}
      eligible={bootstrap.session.adventureEligible}
      inactive={!bootstrap.session.active}
      phase={
        sessionLocked || roomToolsLocked || phase === "streaming" || phase === "awaiting-confirmation"
          ? "inflight"
          : phase === "ambiguous"
            ? "ambiguous"
            : "ready"
      }
      declaration={declaration}
      onDeclarationChange={setDeclaration}
      onActorChange={setActor}
      onSubmit={sendAction}
      composerRef={composerRef}
      sheetContext={sheetContext}
      onOpenSheet={() => openTool("character")}
      contextNotice={contextNotice}
      onRemoveReference={removeReference}
      onClearReferences={clearReferences}
    />
  );
  const sceneImageNode =
    sceneImageAvailable && sceneImageApi ? (
      <SceneIllustration
        campaignId={campaignId}
        sessionId={sessionId}
        sceneKey={scene.sceneKey}
        sceneLabel={scene.label}
        sceneDescription={scene.description}
        audience={audience}
        enabled
        api={sceneImageApi}
        onOpenControls={audience === "gm" ? () => openTool("images") : undefined}
      />
    ) : null;
  const centerNode = (
    <>
      <div className="room-top">
        {readyCheckNode}
        {combatBarNode}
        {noticesNode}
        {reconcileNode}
      </div>
      <div className="room-main">{conversationNode}</div>
      <div className="room-bottom">
        <div className="room-toolbar">
          {dmNoticeNode}
          {replayToggleNode}
          {voiceNode}
        </div>
        {situationNode}
        {composerNode}
      </div>
    </>
  );
  const activityNode = (
    <>
      {readyCheckNode}
      {combatBarNode}
      {dmNoticeNode}
      {replayToggleNode}
      {voiceNode}
      {situationNode}
    </>
  );
  const drawerSide = (tool: AtlasTool) => preferences.drawerSides?.[tool] ?? "right";
  // The four-way header control writes the same per-tool preference the Display dialog edits.
  // The legacy atlas keeps its default edge and hides the control.
  const drawerSideChange = (tool: AtlasTool) =>
    surface !== "atlas"
      ? (side: AtlasDrawerSide) =>
          onPreferences({ ...preferences, drawerSides: { ...preferences.drawerSides, [tool]: side } })
      : undefined;
  const characterSide = drawerSide("character");
  const characterActions = (
    <nav className="atlas-character-actions" aria-label="Character mechanics">
      <button type="button" onClick={() => openTool("inventory")}>
        Belongings
      </button>
      <button type="button" onClick={() => openTool("advancement")}>
        Advancement
      </button>
    </nav>
  );
  const drawersNode = (
    <DrawerModalContext.Provider value={surface !== "atlas"}>
      <AtlasDrawer
        tool="director"
        open={activeTool === "director"}
        onClose={closeTool}
        side={drawerSide("director")}
        onSideChange={drawerSideChange("director")}
      >
        <CampaignDmPanel
          key={`dm:${campaignId}:${sessionId}:${authorizationGeneration}:${rewindRevision}`}
          bootstrap={bootstrap}
          api={api.dm}
          blocked={
            sessionLocked ||
            combatLocked ||
            travelLocked ||
            inventoryLocked ||
            advancementLocked ||
            !["idle", "terminal"].includes(phase)
          }
          canAct={authorizationCanAct}
          onHistory={setDmHistory}
          onLockChange={setDmLocked}
          onStateChange={refreshAfterTool}
          onAutonomyChange={setAutonomyLevel}
          contextTurnId={
            turn?.turn.campaignId === campaignId && turn.turn.sessionId === sessionId ? turn.turn.turnId : undefined
          }
          evidenceTurnId={evidenceTurnId}
        />
      </AtlasDrawer>
      <div
        id="atlas-character"
        className="atlas-drawer-slot atlas-character-reference"
        data-side={characterSide}
        data-orientation={characterSide === "top" || characterSide === "bottom" ? "horizontal" : "vertical"}
        hidden={activeTool !== "character"}
      >
        {sheetState.kind === "ready" && (
          <GameplaySheetDrawer
            sheet={sheetState.sheet}
            canReference={referenceReady && sheetState.actorId === selectedActorId}
            closeButtonRef={sheetCloseRef}
            onClose={closeTool}
            onReference={toggleSheetReference}
            side={characterSide}
            onSideChange={drawerSideChange("character")}
            selectedKeys={new Set(sheetContext.map((entry) => sheetReferenceKey(entry.reference)))}
            onCompose={backToDraft}
            onRefresh={() => void openSheet()}
            actions={characterActions}
            notice={contextNotice}
          />
        )}
        {sheetState.kind !== "ready" && (
          <aside
            className="gameplay-sheet-drawer"
            role="dialog"
            aria-modal={surface !== "atlas"}
            tabIndex={-1}
            aria-labelledby="atlas-sheet-heading"
          >
            <header>
              <div>
                <h2 id="atlas-sheet-heading">
                  {sheetState.kind === "loading" ? "Opening character sheet" : "Character sheet unavailable"}
                </h2>
              </div>
              <div className="atlas-drawer-controls">
                <AtlasDrawerSideControl
                  tool="character"
                  side={characterSide}
                  onSideChange={drawerSideChange("character")}
                />
                <button ref={sheetCloseRef} type="button" aria-label="Close character sheet" onClick={closeTool}>
                  Close
                </button>
              </div>
            </header>
            {characterActions}
            {sheetState.kind === "loading" ? (
              <p role="status">Opening your hero…</p>
            ) : (
              <>
                <p role="status">
                  {sheetState.kind === "error"
                    ? sheetState.message
                    : "Your hero's sheet opens once you have a hero and the table is ready."}
                </p>
                <button type="button" disabled={!referenceReady} onClick={() => void openSheet()}>
                  Open character sheet
                </button>
              </>
            )}
          </aside>
        )}
      </div>
      <AtlasDrawer
        tool="inventory"
        open={activeTool === "inventory"}
        onClose={closeTool}
        side={drawerSide("inventory")}
        onSideChange={drawerSideChange("inventory")}
      >
        {visitedTools.includes("inventory") &&
          (actorToolsApi && selectedActorId && authorizationCanAct && bootstrap.principal.role !== "observer" ? (
            <RpgCharacterSheetPage
              key={`inventory:${authorizationGeneration}:${selectedActorId}`}
              embedded
              controlledActorId={selectedActorId}
              campaignId={campaignId}
              api={actorToolsApi}
              canMutate={actionable}
              blocked={toolBlocked || combatLocked || travelLocked || advancementLocked}
              reauthorize={authorizeActorTool}
              onLockChange={setInventoryLocked}
              onStateChange={refreshAfterTool}
              refreshKey={`${turn?.turn.turnId ?? ""}:${turn?.turn.state ?? ""}`}
              onBack={closeTool}
              onUnavailable={() => setError("Character mechanics are unavailable with your current access.")}
              onOpenCombat={() => openTool("combat")}
            />
          ) : (
            <p>Your belongings show here once you have a hero in this game.</p>
          ))}
      </AtlasDrawer>
      <AtlasDrawer
        tool="advancement"
        open={activeTool === "advancement"}
        onClose={closeTool}
        side={drawerSide("advancement")}
        onSideChange={drawerSideChange("advancement")}
      >
        {visitedTools.includes("advancement") &&
          (advancementApi && actionable ? (
            <AtlasAdvancement
              campaignId={campaignId}
              api={advancementApi}
              blocked={toolBlocked || combatLocked || travelLocked || inventoryLocked}
              reauthorize={authorizeActorTool}
              onLockChange={setAdvancementLocked}
              onStateChange={refreshAfterTool}
            />
          ) : (
            <p>Levels can be gained here once you have a hero in an open game.</p>
          ))}
      </AtlasDrawer>
      <AtlasDrawer
        tool="travel"
        open={activeTool === "travel"}
        onClose={closeTool}
        side={drawerSide("travel")}
        onSideChange={drawerSideChange("travel")}
      >
        {visitedTools.includes("travel") &&
          (worldApi && authorization ? (
            <WorldExplorerPage
              embedded
              campaignId={campaignId}
              sessionId={sessionId}
              authorization={authorization}
              api={worldApi}
              actors={bootstrap.playableActors}
              blocked={toolBlocked || combatLocked || inventoryLocked || advancementLocked}
              onLockChange={setTravelLocked}
              onStateChange={refreshAfterTool}
              onBack={closeTool}
            />
          ) : (
            <p>
              Direct travel requires authorized world services. World route buttons can still prepare a declaration;
              they do not commit travel.
            </p>
          ))}
      </AtlasDrawer>
      <AtlasDrawer
        tool="dice"
        open={activeTool === "dice"}
        onClose={closeTool}
        side={drawerSide("dice")}
        onSideChange={drawerSideChange("dice")}
      >
        {visitedTools.includes("dice") && (
          <CampaignDicePanel
            campaignId={campaignId}
            api={api}
            canView={canViewDice}
            canRoll={canRollDice && !dmLocked}
            actorNames={bootstrap.playableActors.map((actor) => actor.name)}
            selectedActorName={bootstrap.playableActors.find((actor) => actor.actorId === selectedActorId)?.name}
            refreshKey={liveRefreshRevision}
          />
        )}
      </AtlasDrawer>
      <AtlasDrawer
        tool="context"
        open={activeTool === "context"}
        onClose={closeTool}
        side={drawerSide("context")}
        onSideChange={drawerSideChange("context")}
      >
        {visitedTools.includes("context") && (
          <>
            {api.getStorySoFar && (
              <StorySoFarCard
                campaignId={campaignId}
                sessionId={sessionId}
                getStorySoFar={api.getStorySoFar}
                refreshKey={`${turn?.turn.turnId ?? ""}:${turn?.turn.state ?? ""}`}
              />
            )}
            {api.getCampaignWorldState && (
              <WorldStatePanel
                campaignId={campaignId}
                sessionId={sessionId}
                api={{ getCampaignWorldState: api.getCampaignWorldState }}
                refreshKey={`${reconciliationRevision}:${turn?.turn.turnId ?? ""}:${turn?.turn.state ?? ""}`}
              />
            )}
            <p>
              Places, people, aims and anything you have been handed. Plan a journey under Travel; your belongings and
              your next level are reached from Character.
            </p>
            <div className="atlas-character-actions">
              <button type="button" onClick={() => openTool("travel")}>
                Plan a journey
              </button>
              <button type="button" onClick={() => openTool("inventory")}>
                Your belongings
              </button>
            </div>
            <CampaignContextDrawer
              hideMaps
              readOnly={!referenceReady}
              key={`context:${authorizationGeneration}:${audience}`}
              campaignId={campaignId}
              sessionId={sessionId}
              selectedActorId={selectedActorId || null}
              playableActorIds={bootstrap.playableActors.map((actor) => actor.actorId)}
              audience={audience}
              authorizationGeneration={authorizationGeneration}
              refreshKey={reconciliationRevision + liveRefreshRevision}
              api={api}
              onPrefillDeclaration={prefill}
              onOpenWorld={() => openTool("travel")}
              onOpenCombat={() => openTool("combat")}
            />
          </>
        )}
      </AtlasDrawer>
      <AtlasDrawer
        tool="combat"
        open={activeTool === "combat"}
        onClose={closeTool}
        side={drawerSide("combat")}
        onSideChange={drawerSideChange("combat")}
      >
        {visitedTools.includes("combat") &&
          (combatAvailable && combatApi ? (
            <CombatTrackerPage
              key={`combat:${authorizationGeneration}:${selectedActorId}`}
              embedded
              api={combatApi}
              campaignId={campaignId}
              sessionId={sessionId}
              actorRole={authorizationCanAct ? bootstrap.principal.role : "observer"}
              audience={audience}
              controlledActorId={selectedActorId || undefined}
              blocked={toolBlocked || travelLocked || inventoryLocked || advancementLocked}
              onLockChange={setCombatLocked}
              onStateChange={() => setReconciliationRevision((value) => value + 1)}
              onBack={closeTool}
            />
          ) : (
            <p>Fights cannot be run in this game. The Journal still shows what is going on, and nothing was changed.</p>
          ))}
      </AtlasDrawer>
      {audience === "gm" && authorizationCanAct && (
        <AtlasDrawer
          tool="gm"
          open={activeTool === "gm"}
          onClose={closeTool}
          side={drawerSide("gm")}
          onSideChange={drawerSideChange("gm")}
        >
          <section aria-label="DM scene controls">
            <SessionControls
              key={`session:${campaignId}:${sessionId}:${authorizationGeneration}`}
              bootstrap={bootstrap}
              api={api}
              blocked={roomToolsLocked || (phase !== "idle" && phase !== "terminal")}
              onLockChange={setSessionLocked}
              onRefresh={async () => {
                await refreshBootstrap();
                await refreshTranscript();
                setReconciliationRevision((value) => value + 1);
              }}
              onCombat={() => openTool("combat")}
            />
          </section>
          {worldViewApi && (
            <MaterializedWorldPanel
              key={`world-view:${campaignId}:${sessionId}:${authorizationGeneration}:${rewindRevision}`}
              campaignId={campaignId}
              sessionId={sessionId}
              audience={audience}
              api={worldViewApi}
            />
          )}
          {freeformSeekApi && (
            <FreeformSeekPanel
              campaignId={campaignId}
              sessionId={sessionId}
              actorId={selectedActorId || null}
              audience={audience}
              disabled={roomToolsLocked || (phase !== "idle" && phase !== "terminal")}
              api={freeformSeekApi}
            />
          )}
        </AtlasDrawer>
      )}
      {audience === "gm" && authorizationCanAct && (
        <AtlasDrawer
          tool="security"
          open={activeTool === "security"}
          onClose={closeTool}
          side={drawerSide("security")}
          onSideChange={drawerSideChange("security")}
        >
          {visitedTools.includes("security") && (
            <CampaignSecurityPanels campaignId={campaignId} onMutated={refreshAfterTool} />
          )}
        </AtlasDrawer>
      )}
      {audience === "gm" && authorizationCanAct && sceneImageAvailable && sceneImageApi && (
        <AtlasDrawer
          tool="images"
          open={activeTool === "images"}
          onClose={closeTool}
          side={drawerSide("images")}
          onSideChange={drawerSideChange("images")}
        >
          {visitedTools.includes("images") && (
            <SceneImageDmPanel
              campaignId={campaignId}
              sessionId={sessionId}
              sceneKey={scene.sceneKey}
              sceneLabel={scene.label}
              api={sceneImageApi}
              canManage
              enabled
            />
          )}
        </AtlasDrawer>
      )}
      {audience === "gm" && authorizationCanAct && characterBuilderApi && (
        <AtlasDrawer
          tool="create"
          open={activeTool === "create"}
          onClose={closeTool}
          side={drawerSide("create")}
          onSideChange={drawerSideChange("create")}
        >
          {visitedTools.includes("create") && (
            <CampaignCharacterCreator
              campaignId={campaignId}
              sessionId={sessionId}
              builderApi={characterBuilderApi}
              expectedRevision={async () => (await refreshBootstrap()).expectedRevision}
              onJoined={() => refreshAfterTool()}
              onExit={closeTool}
            />
          )}
        </AtlasDrawer>
      )}
      {rewindAvailable && api.campaignRewind && (
        <AtlasDrawer
          tool="rewind"
          open={activeTool === "rewind"}
          onClose={closeTool}
          side={drawerSide("rewind")}
          onSideChange={drawerSideChange("rewind")}
        >
          {visitedTools.includes("rewind") && (
            <CampaignRewindPanel
              campaignId={campaignId}
              api={api.campaignRewind}
              blockedReason={rewindBlockedReason}
              onRestored={afterRewind}
            />
          )}
        </AtlasDrawer>
      )}
      <AtlasDrawer
        tool="help"
        open={activeTool === "help"}
        onClose={closeTool}
        side={drawerSide("help")}
        onSideChange={drawerSideChange("help")}
      >
        {visitedTools.includes("help") && <PlayHelp />}
      </AtlasDrawer>
    </DrawerModalContext.Provider>
  );
  const drawersMount = (
    <>
      {quickNode}
      {drawersNode}
    </>
  );
  if (surface === "atlas")
    return (
      <PlaySurface
        headingRef={headingRef}
        title="Adventure room"
        role={role}
        phase={phase}
        actor={actorSelector}
        tools={tools}
        activeTool={activeTool}
        onTool={openTool}
        onBack={onBack}
        exitDisabled={sessionLocked || roomToolsLocked}
        map={contextNode}
        conversation={
          <>
            {sceneImageNode}
            {noticesNode}
            {reconcileNode}
            {legacyChronicleNode}
            {conversationNode}
          </>
        }
        activity={activityNode}
        composer={composerNode}
        drawers={drawersMount}
      />
    );
  if (surface === "story") {
    const place = tableData?.scene?.place ?? (activeScene?.sceneKey.startsWith("location:") ? activeScene.label : null);
    const time = tableData?.time ?? dayTime;
    const preparing = dmLocked && !dmHistory;
    const blockedByReview = sessionLocked || roomToolsLocked;
    // A player who just joined has no hero yet: they choose one where the composer stands.
    const seatApi: SeatChooserApi | null =
      api.getRoomSeats && api.takeRoomSeat ? { getRoomSeats: api.getRoomSeats, takeRoomSeat: api.takeRoomSeat } : null;
    const choosingSeat =
      seatApi !== null &&
      authorizationCanAct &&
      bootstrap.principal.role === "player" &&
      bootstrap.session.active &&
      bootstrap.playableActors.length === 0;
    const ownLast = transcript.map((entry) => entry.actorId).lastIndexOf(selectedActorId);
    const statusWords = tableStatus({
      watching: playBlocker !== null,
      phase,
      preparing,
      blocked: blockedByReview,
      hero: activeActorName,
      fight: tableData?.fight ?? null,
      acting:
        bootstrap.declaring?.filter((actor) => actor.actorId !== selectedActorId).map((actor) => actor.name) ?? [],
      acted: [...new Set(transcript.slice(ownLast + 1).map((entry) => entry.actorId))].flatMap(
        (actorId) => actorNames.get(actorId) ?? [],
      ),
    });
    const openToolButton = (tool: AtlasTool, label: string) => (
      <button type="button" onClick={() => openTool(tool)}>
        {label}
      </button>
    );
    const checkTurn =
      phase === "ambiguous" && actionable
        ? pendingInitial
          ? () => void reconcilePendingInitial()
          : pendingTurnReconciliation
            ? () => void reconcileKnownTurn(pendingTurnReconciliation)
            : null
        : null;
    const tableComposer = (
      <TableComposer
        notice={contextNotice}
        heroes={actionable ? bootstrap.playableActors : []}
        heroId={selectedActorId}
        onHero={setActor}
        onSend={sendAction}
        blocked={referenceReady ? null : `${statusWords.lead} ${statusWords.rest}`.trim()}
        inputRef={composerRef}
      />
    );
    // One at a time, most urgent first.
    const notices: TableNoticeItem[] = [];
    if (confirmationNode) notices.push({ id: "confirmation", bare: true, content: confirmationNode });
    if (checkTurn)
      notices.push({
        id: "check",
        tone: "alert",
        content: (
          <>
            <p>{error ? inPlayerWords(error) : "Your last action has no answer yet."}</p>
            <button type="button" onClick={checkTurn}>
              Check what happened
            </button>
          </>
        ),
      });
    if (pendingPrefill)
      notices.push({
        id: "prefill",
        content: (
          <div
            ref={prefillReviewRef}
            tabIndex={-1}
            className="button-row"
            role="group"
            aria-label="Insert suggested action"
          >
            <p>You have already written something.</p>
            <button type="button" onClick={() => applyPrefill(pendingPrefill, "append")}>
              Add to it
            </button>
            <button type="button" onClick={() => applyPrefill(pendingPrefill, "replace")}>
              Replace it
            </button>
            <button type="button" onClick={() => setPendingPrefill(null)}>
              Keep mine
            </button>
          </div>
        ),
      });
    if (error)
      notices.push({
        id: `error:${error}`,
        tone: "alert",
        dismissible: true,
        onDismiss: () => setError(null),
        content: <p>{inPlayerWords(error)}</p>,
      });
    const seatListUp = choosingSeat && seatListShown;
    if (playBlocker && !seatListUp) notices.push({ id: "blocker", content: <p>{inPlayerWords(playBlocker)}</p> });
    if (dmLocked && (dmHistory || slowStart))
      notices.push({
        id: "director",
        content: (
          <>
            <p>{dmHistory ? "The next scene is waiting for a decision." : "The table is taking long to get ready."}</p>
            {openToolButton("director", "Open Director")}
          </>
        ),
      });
    const openReview: [boolean, string, AtlasTool, string][] = [
      [sessionLocked, "A decision about this game is still open.", "gm", "Open GM tools"],
      [travelLocked, "A journey is waiting for your decision.", "travel", "Open Travel"],
      [inventoryLocked, "Something in your belongings is waiting for your decision.", "inventory", "Open belongings"],
      [advancementLocked, "Your hero's next level is waiting for your decision.", "advancement", "Open Advancement"],
      [combatLocked, "Something in the fight is waiting for your decision.", "combat", "Open combat"],
    ];
    for (const [open, words, tool, label] of openReview)
      if (open)
        notices.push({
          id: tool,
          content: (
            <>
              <p>{words}</p>
              {openToolButton(tool, label)}
            </>
          ),
        });
    if (readyCheckNode && readyCheck?.check)
      notices.push({ id: `ready:${readyCheck.check.startedAt}`, dismissible: true, content: readyCheckNode });
    if (turnAlerts.alert)
      notices.push({
        id: turnAlerts.alert.id,
        dismissible: true,
        // TogetherLine's polite line already says it; a second live region would read "Your turn" twice.
        announced: true,
        onDismiss: turnAlerts.dismiss,
        content: <p>{turnAlerts.alert.words}</p>,
      });
    const showMap = () => {
      setTableView("map");
      requestAnimationFrame(() => document.getElementById("table-map")?.focus());
    };
    /** The side panel; in the phone's sheet, whatever leaves the sheet closes it first. */
    const panel = (leave: () => void = () => {}) => (
      <TablePanel
        view={tableData}
        mine={ownHeroes}
        character={
          selectedActorId
            ? {
                actorId: selectedActorId,
                getSheet: api.getActorGameplaySheet,
                refreshKey: reconciliationRevision + liveRefreshRevision,
                selectedKeys: new Set(sheetContext.map((entry) => sheetReferenceKey(entry.reference))),
                onReference: toggleSheetReference,
                canReference: referenceReady,
                onOpenSheet: () => {
                  leave();
                  if (api.getPlaySheet) setBesideOpen(true);
                  else openTool("character");
                },
              }
            : null
        }
        onPicked={leave}
        description={tableData?.scene?.description ?? activeScene?.description}
        illustration={sceneImageNode}
        onMap={() => {
          leave();
          showMap();
        }}
        onHelp={() => {
          leave();
          openTool("help");
        }}
      />
    );
    return (
      <IntentProvider builder={builder} ready={referenceReady} hues={heroHues(actorNames.keys())}>
        <StoryLight phase={time?.phase} settled={phase === "idle" || phase === "terminal"} />
        <AdventureTable
          headingRef={headingRef}
          campaignName={identity?.id === campaignId ? identity.name : "Adventure room"}
          scene={
            place || time || transcriptState === "loading"
              ? {
                  place,
                  time,
                  look: tableData?.scene?.look,
                  description: tableData?.scene?.description ?? activeScene?.description,
                  image: sceneImage,
                  heroes: tableData?.party,
                }
              : null
          }
          role={role}
          status={statusWords}
          statusAction={
            <>
              {actionable && streamRef.current && (
                <button type="button" onClick={cancelLiveDelivery}>
                  Stop waiting
                </button>
              )}
              {situationNode}
            </>
          }
          view={tableView}
          onView={setTableView}
          tools={tools}
          activeTool={activeTool}
          onTool={openTool}
          onBack={onBack}
          exitDisabled={blockedByReview}
          fight={combatBarNode}
          notice={<TableNotice items={notices} />}
          sheet={
            api.getPlaySheet && selectedActorId
              ? {
                  open: besideOpen,
                  onOpen: setBesideOpen,
                  content: (close) => (
                    <CharacterSheet
                      sheet={playSheet}
                      view={tableData}
                      open={besideOpen}
                      onClose={close}
                      onFull={() => openTool("character")}
                    />
                  ),
                }
              : undefined
          }
          story={conversationNode}
          map={contextNode}
          welcome={welcomeNode}
          moves={seatListUp ? null : movesNode}
          composer={
            <>
              <TogetherLine view={tableData} announcement={turnAlerts.announcement} mine={ownHeroes} />
              {choosingSeat && seatApi ? (
                <SeatChooser
                  campaignId={campaignId}
                  sessionId={sessionId}
                  api={seatApi}
                  refreshKey={liveRefreshRevision}
                  onShown={setSeatListShown}
                  onSeated={async () => {
                    focusComposerAfterSeatRef.current = document.activeElement;
                    setReconciliationRevision((value) => value + 1);
                    await refreshBootstrap();
                  }}
                  creator={
                    characterBuilderApi
                      ? (bring, close) => (
                          <CampaignCharacterCreator
                            campaignId={campaignId}
                            sessionId={sessionId}
                            builderApi={characterBuilderApi}
                            expectedRevision={async () => (await refreshBootstrap()).expectedRevision}
                            join={bring}
                            onExit={close}
                          />
                        )
                      : undefined
                  }
                >
                  {tableComposer}
                </SeatChooser>
              ) : (
                tableComposer
              )}
            </>
          }
          companion={panel()}
          phoneStrip={tableData ? <TablePhoneStrip view={tableData} panel={panel} mine={ownHeroes} /> : null}
          tableControls={
            <>
              {audience === "gm" && authorizationCanAct && api.createPlayerInvite && (
                <InvitePlayer
                  campaignId={campaignId}
                  sessionId={sessionId}
                  api={{ createPlayerInvite: api.createPlayerInvite, getRoomSeats: api.getRoomSeats }}
                  readRevision={async () => (await refreshBootstrap()).expectedRevision}
                />
              )}
              {dmNoticeNode}
              {!readyCheck?.check && readyCheckNode}
              {api.getStoryReplay && (
                <StoryEndingButton campaignId={campaignId} sessionId={sessionId} getStoryReplay={api.getStoryReplay} />
              )}
              {replayToggleNode}
              {voiceNode}
            </>
          }
          campaignNav={campaignNav}
          preferences={preferences}
          onPreferences={onPreferences}
        />
        <div ref={drawerOverlayRef} className="campaign-drawers-overlay adventure-overlays">
          {activeTool !== null && (
            <button
              type="button"
              tabIndex={-1}
              className="campaign-drawers-scrim"
              aria-label="Close open drawer"
              onClick={closeTool}
            />
          )}
          {drawersNode}
        </div>
      </IntentProvider>
    );
  }
  // Top and bottom drawers keep to the centre lane between the visible side columns.
  // The Command Center CSS zeroes both insets once the side columns stack full width.
  const drawerInsets = {
    "--drawer-inset-left": `${preferences.contextVisible ? preferences.contextWidth + 8 : 0}px`,
    "--drawer-inset-right": `${preferences.quickToolsVisible ? preferences.quickToolsWidth + 8 : 0}px`,
  } as CSSProperties;
  return (
    <>
      <CommandCenter
        headingRef={headingRef}
        title="Adventure room"
        role={role}
        phase={phase}
        actor={actorSelector}
        tools={tools}
        activeTool={activeTool}
        onTool={openTool}
        onBack={onBack}
        exitDisabled={sessionLocked || roomToolsLocked}
        context={contextNode}
        center={centerNode}
        tool={
          <>
            {sceneImageNode}
            {chronicleNode}
            {quickNode}
          </>
        }
        campaignNav={campaignNav}
        preferences={preferences}
        onPreferences={onPreferences}
      />
      <div ref={drawerOverlayRef} className="campaign-drawers-overlay" style={drawerInsets}>
        {activeTool !== null && (
          <button
            type="button"
            tabIndex={-1}
            className="campaign-drawers-scrim"
            aria-label="Close open drawer"
            onClick={closeTool}
          />
        )}
        {drawersNode}
      </div>
    </>
  );
}
