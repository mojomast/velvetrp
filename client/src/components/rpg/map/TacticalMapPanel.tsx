import { useCallback, useEffect, useRef, useState } from "react";
import type {
  TacticalMapGenerateRequest,
  TacticalMapMode,
  TacticalMapMoveRequest,
  TacticalMapMoveResponse,
  TacticalMapPreviewRequest,
  TacticalMapPreviewResponse,
  TacticalMapSnapshot,
} from "@velvet/contracts";
import { ApiError, getTacticalMap } from "../../../api";
import { TacticalMapCanvas } from "./TacticalMapCanvas";
import { useIntent } from "../play/intent/useIntent";
import { CombatSpawnReview, type CombatRosterReader } from "./CombatSpawnReview";
import { readCombatRoster, type CombatRoster } from "./combatRoster";
import { readTacticalMap } from "./readTacticalMap";
import { createClientId } from "../../../utils/clientId";

export interface TacticalMapPanelApi {
  getTacticalMap: (
    campaignId: string,
    sessionId: string,
    mode: TacticalMapMode,
    actorId: string,
    signal?: AbortSignal,
  ) => Promise<TacticalMapSnapshot>;
  readCombatRoster?: CombatRosterReader;
  generateTacticalMap: (
    campaignId: string,
    sessionId: string,
    input: TacticalMapGenerateRequest,
  ) => Promise<TacticalMapSnapshot>;
  previewTacticalMapMove: (
    campaignId: string,
    sessionId: string,
    mode: TacticalMapMode,
    input: TacticalMapPreviewRequest,
  ) => Promise<TacticalMapPreviewResponse>;
  moveTacticalMapToken: (
    campaignId: string,
    sessionId: string,
    mode: TacticalMapMode,
    input: TacticalMapMoveRequest,
  ) => Promise<TacticalMapMoveResponse>;
}

interface Props {
  campaignId: string;
  sessionId: string;
  actorId: string;
  audience: "gm" | "player";
  mode: TacticalMapMode;
  encounterId: string | null;
  combatantId: string | null;
  api: TacticalMapPanelApi;
  readOnly?: boolean;
  refreshKey?: number;
  commandsBlocked?: boolean;
  location?: { locationId: string; revision: number; name?: string; description?: string };
  onRefreshLocation?: () => void;
}

const commandKey = createClientId;

/** Canvas declares destinations; only server snapshots and previews can enable a move. */
export function TacticalMapPanel(props: Props) {
  return (
    <BoundTacticalMapPanel
      key={JSON.stringify([
        props.campaignId,
        props.sessionId,
        props.actorId,
        props.audience,
        props.mode,
        props.location?.locationId,
        props.mode === "combat" ? props.encounterId : null,
        props.mode === "combat" ? props.combatantId : null,
      ])}
      {...props}
    />
  );
}

function BoundTacticalMapPanel({
  campaignId,
  sessionId,
  actorId,
  audience,
  mode,
  encounterId,
  combatantId,
  api,
  readOnly = false,
  refreshKey = 0,
  commandsBlocked = false,
  location,
  onRefreshLocation,
}: Props) {
  const accessReadOnly = readOnly;
  readOnly = readOnly || commandsBlocked;
  const locationId = location?.locationId;
  const locationRevision = location?.revision;
  const bindingMissing = mode === "combat" && (!encounterId || !combatantId);
  const matchesBinding = (value: TacticalMapSnapshot) =>
    value.campaignId === campaignId &&
    value.sessionId === sessionId &&
    value.mode === mode &&
    value.encounterId === (mode === "combat" ? encounterId : null) &&
    (!value.locationBinding || value.locationBinding.locationId === locationId) &&
    new Set(value.projection.tokens.map((token) => token.tokenId)).size === value.projection.tokens.length &&
    (!value.controlledTokenId ||
      value.projection.tokens.filter((token) => token.tokenId === value.controlledTokenId).length === 1);
  const [snapshot, setSnapshot] = useState<TacticalMapSnapshot | null>(null);
  const [preview, setPreview] = useState<TacticalMapPreviewResponse | null>(null);
  const [state, setState] = useState<
    "loading" | "ready" | "missing" | "mismatch" | "previewing" | "moving" | "ambiguous" | "error"
  >("loading");
  const [notice, setNotice] = useState("");
  const stateRef = useRef(state);
  const snapshotRef = useRef(snapshot);
  const previewRef = useRef(preview);
  const syncing = useRef(false);
  stateRef.current = state;
  snapshotRef.current = snapshot;
  previewRef.current = preview;
  const [seed, setSeed] = useState(() => (locationId ? `velvet-map:${locationId}`.slice(0, 256) : "velvet-map"));
  const [kind, setKind] = useState<"dungeon" | "cave" | "arena" | "underwater">("arena");
  const generation = useRef(0);
  const busy = useRef(false);
  const readController = useRef<AbortController | null>(null);
  const [spawnReview, setSpawnReview] = useState<{
    roster: CombatRoster;
    tokens: TacticalMapGenerateRequest["tokens"];
  } | null>(null);
  const reviewSpawns = useCallback(
    (value: { roster: CombatRoster; tokens: TacticalMapGenerateRequest["tokens"] } | null) => {
      setSpawnReview(value);
      setReplaceReviewed(false);
    },
    [],
  );
  const [replaceReviewed, setReplaceReviewed] = useState(false);
  const [locationRefreshRequired, setLocationRefreshRequired] = useState(false);
  const readRoster = api.readCombatRoster ?? readCombatRoster;
  const [selection, setSelection] = useState("");
  const locationMismatch = useCallback(() => {
    setSnapshot(null);
    setPreview(null);
    setSpawnReview(null);
    setReplaceReviewed(false);
    setState("mismatch");
    setNotice(
      "This map shows a place your hero has left. Press Update where you are. A new map is drawn only when the game master asks for one.",
    );
  }, []);

  const refresh = useCallback(
    async (explicit = false, quiet = false) => {
      const quietRefresh =
        quiet &&
        !explicit &&
        !busy.current &&
        !previewRef.current &&
        stateRef.current === "ready" &&
        snapshotRef.current !== null;
      if (quiet && !quietRefresh) return;
      readController.current?.abort();
      const controller = new AbortController();
      readController.current = controller;
      const request = ++generation.current;
      if (quietRefresh) {
        // Lock new previews without using busy.current: command-bar "Refresh combat
        // binding" sets commandsBlocked/readOnly, and that effect aborts busy work.
        syncing.current = true;
      } else {
        busy.current = false;
        setSelection("");
        setPreview(null);
        setSpawnReview(null);
        setReplaceReviewed(false);
        setState("loading");
        setNotice("Updating the map… You can move again in a moment.");
      }
      // Preserve injected APIs; replace only the shared, non-abortable implementation.
      const read = api.getTacticalMap === getTacticalMap ? readTacticalMap : api.getTacticalMap;
      try {
        const value = await read(campaignId, sessionId, mode, actorId, controller.signal);
        if (request !== generation.current || controller.signal.aborted) return;
        const finishQuiet = () => {
          if (quietRefresh) syncing.current = false;
        };
        if (
          value.campaignId !== campaignId ||
          value.sessionId !== sessionId ||
          value.mode !== mode ||
          value.encounterId !== (mode === "combat" ? encounterId : null)
        ) {
          setSnapshot(null);
          setState("error");
          setNotice("The map is out of step with the fight. Update the map to go on.");
          finishQuiet();
          return;
        }
        if (value.locationBinding && value.locationBinding.locationId !== locationId) {
          locationMismatch();
          finishQuiet();
          return;
        }
        if (
          new Set(value.projection.tokens.map((token) => token.tokenId)).size !== value.projection.tokens.length ||
          (value.controlledTokenId &&
            value.projection.tokens.filter((token) => token.tokenId === value.controlledTokenId).length !== 1)
        ) {
          setSnapshot(null);
          setState("error");
          setNotice("It is not clear which marker is yours. Update the map to go on.");
          finishQuiet();
          return;
        }
        const previous = snapshotRef.current;
        setSnapshot(value);
        setState("ready");
        if (quietRefresh) {
          if (
            previous &&
            (previous.mapRevision !== value.mapRevision ||
              previous.tokenRevision !== value.tokenRevision ||
              previous.movement?.budgetFeet !== value.movement?.budgetFeet)
          ) {
            setPreview(null);
          }
        } else {
          setNotice(explicit ? "The map is up to date." : "The map shows what your hero can see.");
        }
        finishQuiet();
      } catch (error) {
        if (request !== generation.current || controller.signal.aborted) return;
        if (quietRefresh) syncing.current = false;
        setSnapshot(null);
        if (error instanceof ApiError && error.status === 409 && error.code === "RPG_TACTICAL_MAP_LOCATION_MISMATCH") {
          locationMismatch();
        } else if (error instanceof ApiError && error.status === 404) {
          setState("missing");
          setNotice("There is no map of this place yet.");
        } else {
          setState("error");
          setNotice("The map could not be loaded.");
        }
      }
    },
    [
      actorId,
      api,
      campaignId,
      mode,
      sessionId,
      encounterId,
      combatantId,
      audience,
      locationId,
      locationRevision,
      locationMismatch,
    ],
  );

  const refreshKeySeen = useRef(refreshKey);
  useEffect(() => {
    void refresh();
    return () => {
      generation.current += 1;
      readController.current?.abort();
      syncing.current = false;
    };
  }, [refresh]);
  useEffect(() => {
    if (refreshKeySeen.current === refreshKey) return;
    refreshKeySeen.current = refreshKey;
    void refresh(false, true);
  }, [refresh, refreshKey]);
  useEffect(() => {
    setLocationRefreshRequired(false);
  }, [locationId, locationRevision, refreshKey]);
  useEffect(() => {
    // GET only: never replay previews, moves, generation, or turn-economy writes.
    const ready = () => document.visibilityState !== "hidden" && !busy.current && state === "ready";
    const update = () => {
      if (ready()) void refresh(true);
    };
    // The timer is quiet: it must not clear a move the player is still deciding on.
    const poll = () => {
      if (ready()) void refresh(false, true);
    };
    const timer = window.setInterval(poll, 15_000);
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [refresh, state]);
  useEffect(() => {
    // A stale-preserving world/combat refresh sets commandsBlocked, which is folded
    // into readOnly. That lock must not discard an outstanding move preview; only an
    // actual access change (accessReadOnly) ends the preview.
    if (accessReadOnly) {
      if (busy.current) {
        generation.current += 1;
        readController.current?.abort();
      }
      setPreview(null);
      busy.current = false;
      setState((value) => (value === "previewing" || value === "moving" ? "ambiguous" : value));
    }
  }, [accessReadOnly]);

  /** Somebody else's token that was selected last; what can be done with them is offered under the map. */
  const [inspected, setInspected] = useState<string | null>(null);
  const intent = useIntent();
  async function select(destination: { x: number; y: number }) {
    if (!snapshot || busy.current || syncing.current || state !== "ready") return;
    const token = snapshot.projection.tokens.find(
      (item) =>
        destination.x >= item.position.x &&
        destination.x < item.position.x + item.footprint.width &&
        destination.y >= item.position.y &&
        destination.y < item.position.y + item.footprint.height,
    );
    setPreview(null);
    const somebody = token && token.tokenId !== snapshot.controlledTokenId ? token.label : null;
    setInspected(somebody);
    if (somebody && intent.fill(intent.person(somebody))) return setSelection(`${somebody} is in your sentence now.`);
    setSelection(
      token
        ? `${token.label}: ${token.disposition}. ${token.tokenId === snapshot.controlledTokenId ? "Your hero." : "Pressing them only shows who they are. It does not attack."}`
        : `Square ${destination.x + 1}, ${destination.y + 1}.`,
    );
    if (
      token ||
      readOnly ||
      bindingMissing ||
      !matchesBinding(snapshot) ||
      !snapshot.controlledTokenId ||
      !snapshot.movement ||
      snapshot.movement.budgetFeet <= 0
    )
      return;
    const tile = snapshot.projection.tiles.find(
      (item) => item.position.x === destination.x && item.position.y === destination.y,
    );
    if (
      !tile ||
      tile.visibility !== "visible" ||
      !snapshot.projection.reachable.some((point) => point.x === destination.x && point.y === destination.y)
    ) {
      setSelection("Your hero cannot see or reach that square.");
      return;
    }
    const request = ++generation.current;
    busy.current = true;
    setState("previewing");
    setNotice("Finding the way…");
    try {
      const value = await api.previewTacticalMapMove(campaignId, sessionId, mode, {
        actorId,
        destination,
        expectedMapRevision: snapshot.mapRevision,
        expectedTokenRevision: snapshot.tokenRevision,
      });
      if (request !== generation.current) return;
      busy.current = false;
      if (value.locationBinding && value.locationBinding.locationId !== locationId) {
        locationMismatch();
        return;
      }
      if (
        !matchesBinding(value) ||
        value.projection.mapId !== snapshot.projection.mapId ||
        value.controlledTokenId !== snapshot.controlledTokenId ||
        value.mapRevision !== snapshot.mapRevision ||
        value.tokenRevision !== snapshot.tokenRevision ||
        !value.movement ||
        value.movement.budgetFeet <= 0 ||
        value.pathCostFeet > value.movement.budgetFeet ||
        value.projection.authoritativePath?.at(-1)?.x !== destination.x ||
        value.projection.authoritativePath?.at(-1)?.y !== destination.y
      ) {
        setPreview(null);
        setSnapshot(null);
        setState("error");
        setNotice("The map is out of step with the fight. Update the map to go on.");
        return;
      }
      setPreview(value);
      setSnapshot(value);
      setState("ready");
      setNotice(`The way there is ${value.pathCostFeet} feet. Press Confirm move to go.`);
    } catch (error) {
      if (request !== generation.current) return;
      busy.current = false;
      if (error instanceof ApiError && error.status === 409 && error.code === "RPG_TACTICAL_MAP_LOCATION_MISMATCH") {
        locationMismatch();
        return;
      }
      setState("error");
      setNotice(
        error instanceof ApiError && error.status === 409
          ? "Your hero cannot go there now. Choose another square."
          : "The way there could not be found. Your hero has not moved.",
      );
    }
  }

  async function confirm() {
    if (
      readOnly ||
      bindingMissing ||
      busy.current ||
      !preview?.controlledTokenId ||
      !matchesBinding(preview) ||
      !preview.movement ||
      preview.movement.budgetFeet <= 0 ||
      !preview.projection.authoritativePath?.length ||
      state !== "ready"
    )
      return;
    const request = ++generation.current;
    busy.current = true;
    setState("moving");
    setNotice("Moving…");
    try {
      const value = await api.moveTacticalMapToken(campaignId, sessionId, mode, {
        actorId,
        destination: preview.projection.authoritativePath!.at(-1)!,
        previewId: preview.previewId,
        expectedMapRevision: preview.mapRevision,
        expectedTokenRevision: preview.tokenRevision,
        idempotencyKey: commandKey(),
      });
      if (request !== generation.current) return;
      busy.current = false;
      setPreview(null);
      if (value.snapshot.locationBinding && value.snapshot.locationBinding.locationId !== locationId) {
        locationMismatch();
        return;
      }
      if (!matchesBinding(value.snapshot)) {
        setSnapshot(null);
        setState("ambiguous");
        setNotice("It is not clear whether your hero moved. Update the map to see. The move will not be tried again.");
        return;
      }
      setSnapshot(value.snapshot);
      setState("ready");
      setNotice("Your hero moved.");
    } catch (error) {
      if (request !== generation.current) return;
      busy.current = false;
      if (error instanceof ApiError && error.status === 409 && error.code === "RPG_TACTICAL_MAP_LOCATION_MISMATCH") {
        locationMismatch();
        return;
      }
      setState("ambiguous");
      setNotice(
        error instanceof ApiError && error.status === 409
          ? "Things changed before you moved, so your hero stayed put. Choose again."
          : "It is not clear whether your hero moved. Update the map to see. The move will not be tried again.",
      );
    }
  }

  async function generate() {
    if (
      readOnly ||
      locationRefreshRequired ||
      audience !== "gm" ||
      busy.current ||
      !["missing", "mismatch"].includes(state) ||
      (state === "mismatch" && !location) ||
      !seed ||
      !replaceReviewed ||
      (mode === "combat" &&
        (!encounterId || !combatantId || !spawnReview || (location && spawnReview.tokens.length > 64)))
    )
      return;
    const request = ++generation.current;
    busy.current = true;
    setState("moving");
    setNotice("Creating one deterministic authoritative map...");
    try {
      if (mode === "combat") {
        const controller = new AbortController();
        readController.current = controller;
        const latest = await readRoster(campaignId, sessionId, encounterId!, controller.signal);
        if (request !== generation.current || controller.signal.aborted) return;
        if (
          latest.encounterId !== spawnReview!.roster.encounterId ||
          latest.combatId !== spawnReview!.roster.combatId ||
          latest.revision !== spawnReview!.roster.revision ||
          JSON.stringify(latest.combatants) !== JSON.stringify(spawnReview!.roster.combatants)
        ) {
          busy.current = false;
          setSpawnReview(null);
          setState("error");
          setNotice("Encounter roster changed. Refresh and review all spawns again; no generation was issued.");
          return;
        }
      }
      await api.generateTacticalMap(campaignId, sessionId, {
        mode,
        encounterId: mode === "combat" ? encounterId : null,
        kind,
        seed,
        width: 12,
        height: 10,
        ...(location
          ? {
              grounding: {
                actorId,
                expectedLocationId: location.locationId,
                expectedLocationRevision: location.revision,
              },
            }
          : {}),
        tokens:
          mode === "combat"
            ? spawnReview!.tokens
            : [
                {
                  tokenId: actorId,
                  actorId,
                  combatantId: null,
                  label: "Controlled actor",
                  position: { x: 1, y: 1 },
                  footprint: { width: 1, height: 1 },
                  disposition: "friendly",
                  hidden: false,
                },
              ],
        idempotencyKey: commandKey(),
      });
      if (request !== generation.current) return;
      await refresh(true);
    } catch (error) {
      if (request !== generation.current) return;
      busy.current = false;
      setReplaceReviewed(false);
      if (error instanceof ApiError && error.status === 409 && error.code === "RPG_TACTICAL_MAP_LOCATION_MISMATCH") {
        setLocationRefreshRequired(true);
        locationMismatch();
        return;
      }
      if (error instanceof ApiError && error.status === 409 && error.code === "RPG_TACTICAL_MAP_STALE") {
        setLocationRefreshRequired(true);
        setState("error");
        setNotice(
          "Actor location revision is stale. Update where you are and review generation again. No command will be repeated.",
        );
        return;
      }
      setState("ambiguous");
      setNotice("Map generation outcome is uncertain. Refresh authoritative state; generation will not be repeated.");
    }
  }

  return (
    <section className="tactical-map-panel" aria-labelledby="tactical-map-heading">
      <header>
        <h2 id="tactical-map-heading">{location?.name ?? "Map of this place"}</h2>
        <span>{mode}</span>
      </header>
      {location?.description && (
        <details className="tactical-location-description">
          <summary>About this place</summary>
          <p>{location.description}</p>
        </details>
      )}
      {snapshot && (
        <>
          <TacticalMapCanvas
            key={snapshot.projection.mapId}
            controlledTokenId={snapshot.controlledTokenId}
            projection={preview?.projection ?? { ...snapshot.projection, authoritativePath: null }}
            onSelectionChange={(point) => void select(point)}
          />
          {preview && (
            <div className="tactical-map-confirm" role="group" aria-label="Confirm the move">
              <p>The marked way there is {preview.pathCostFeet} feet.</p>
              <button
                type="button"
                className="primary"
                disabled={accessReadOnly || state !== "ready"}
                onClick={() => void confirm()}
              >
                Confirm move
              </button>
              <button
                type="button"
                className="ghost"
                disabled={accessReadOnly || state !== "ready"}
                onClick={() => {
                  setPreview(null);
                  setSnapshot({ ...preview, projection: { ...preview.projection, authoritativePath: null } });
                  setNotice("Your hero stays where they are.");
                }}
              >
                Stay here
              </button>
            </div>
          )}
          <p role="status" aria-label="Map selection">
            {selection || "Press someone to see who they are, or an empty square to see the way there."}
          </p>
          {inspected && intent.ready && (
            <button type="button" {...intent.bind(intent.person(inspected))}>
              What to do about {inspected}
            </button>
          )}
          <details className="tactical-movement-details">
            <summary>How far you can move</summary>
            <p>
              Map version {snapshot.mapRevision}; marker version {snapshot.tokenRevision}.{" "}
              {snapshot.movement
                ? `${snapshot.movement.budgetFeet} feet left to move${snapshot.movement.policy === "combat-current-turn-speed" ? " this turn" : ""}.`
                : "Your hero cannot move right now."}
            </p>
            <p>
              {snapshot.controlledTokenId
                ? `Your marker: ${snapshot.projection.tokens.find((token) => token.tokenId === snapshot.controlledTokenId)?.label ?? "your hero"}.`
                : "Your hero is not on this map. Choose a hero who is, where you write."}{" "}
              {!readOnly && snapshot.movement
                ? "Press a square, look at the way there, then confirm. Dragging moves the view, not your hero."
                : mode === "combat"
                  ? "In a fight, your hero moves only on their own turn, and only so far."
                  : "You can look at the map, but not move here."}
            </p>
          </details>
        </>
      )}
      <p className="tactical-map-notice" role="status">
        {commandsBlocked
          ? "Updating the map…"
          : notice || (state === "loading" ? "Loading the map…" : "The map shows what your hero can see.")}
      </p>
      {accessReadOnly && <p>You can look at this map, but you cannot move anyone on it.</p>}
      {onRefreshLocation && (
        <button
          type="button"
          className="ghost"
          disabled={commandsBlocked || state === "moving" || state === "previewing"}
          onClick={onRefreshLocation}
        >
          Update where you are
        </button>
      )}
      <button
        type="button"
        className="ghost"
        disabled={["loading", "moving", "previewing"].includes(state)}
        onClick={() => void refresh(true)}
      >
        Update the map
      </button>
      {state === "missing" && mode === "combat" && !combatantId && (
        <p>There is no fight map for your hero yet. Open combat to see the fight.</p>
      )}
      {["missing", "mismatch"].includes(state) && audience !== "gm" && (
        <p>Your game master can make a map of this place. Update the map once it is ready.</p>
      )}
      {["missing", "mismatch"].includes(state) && audience === "gm" && !accessReadOnly && (
        <details open className="tactical-map-setup">
          <summary>{state === "mismatch" ? "Review replacement map" : "Prepare a map"}</summary>
          <fieldset disabled={commandsBlocked || locationRefreshRequired || (state === "mismatch" && !location)}>
            <legend>Generate deterministic map</legend>
            <label>
              Layout
              <select
                value={kind}
                onChange={(event) => {
                  setKind(event.target.value as typeof kind);
                  setReplaceReviewed(false);
                }}
              >
                <option value="arena">Arena</option>
                <option value="dungeon">Dungeon</option>
                <option value="cave">Cave</option>
                <option value="underwater">Underwater</option>
              </select>
            </label>
            <label>
              Exact seed
              <input
                value={seed}
                maxLength={256}
                onChange={(event) => {
                  setSeed(event.target.value);
                  setReplaceReviewed(false);
                }}
              />
            </label>
            {location ? (
              <p>
                World-grounded v2: the server reserves walkable terrain for the reviewed token footprints. All placed
                actors must share this location. At most 64 tokens.
              </p>
            ) : (
              <p>
                No exact actor location is available. This uses an ungrounded legacy layout; refresh world location
                before preparing a location-bound map.
              </p>
            )}
            {mode === "combat" && encounterId && (
              <CombatSpawnReview
                campaignId={campaignId}
                sessionId={sessionId}
                encounterId={encounterId}
                actorId={actorId}
                combatantId={combatantId}
                readRoster={readRoster}
                onReview={reviewSpawns}
                grounded={Boolean(location)}
              />
            )}
            <p>
              An unavailable actor projection does not prove that no map exists. Generation replaces any active map for
              this room and mode. Existing token placements will not be retained.
            </p>
            <label>
              <input
                type="checkbox"
                checked={replaceReviewed}
                onChange={(event) => setReplaceReviewed(event.target.checked)}
              />
              I authorize creating or replacing this room's map with the reviewed layout and tokens.
            </label>
            <button
              type="button"
              className="primary"
              disabled={
                readOnly ||
                locationRefreshRequired ||
                !seed ||
                !replaceReviewed ||
                (state === "mismatch" && !location) ||
                (mode === "combat" &&
                  (!encounterId ||
                    !combatantId ||
                    !spawnReview ||
                    (Boolean(location) && spawnReview.tokens.length > 64)))
              }
              onClick={() => void generate()}
            >
              Generate tactical map
            </button>
          </fieldset>
        </details>
      )}
    </section>
  );
}
