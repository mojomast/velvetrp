import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import { applyTacticalMapKey } from "./keyboard";
import {
  INITIAL_MAP_VIEW,
  tacticalPointKey,
  type TacticalMapPoint,
  type TacticalMapProjection,
  type TacticalMapViewState,
} from "./models";
import {
  CELL_SIZE,
  MAX_ZOOM,
  MIN_ZOOM,
  centerOnToken,
  fitCamera,
  resolveSize,
  screenToCell,
  worldToScreen,
  zoomAt,
} from "./render/camera";
import { createCanvas2dRenderer } from "./render/canvas2d";
import { buildMapFrame } from "./render/frame";
import { planMotions, retainPath } from "./render/motion";
import { supportsWebGL2 } from "./render/select";
import type { MapCamera, MapFrame, MapRenderer, MapSize, MapTheme, RendererState, TokenMotion } from "./render/types";
import { TacticalMapTextTable } from "./TacticalMapTextTable";

export interface TacticalMapCanvasProps {
  readonly projection: TacticalMapProjection;
  readonly label?: string;
  readonly onSelectionChange?: (point: TacticalMapPoint, tile: TacticalMapProjection["tiles"][number] | null) => void;
  readonly onViewChange?: (view: TacticalMapViewState) => void;
  readonly controlledTokenId?: string | null;
}

/** Equality of plain JSON data. Shared sub-objects are skipped, so an unchanged tile list usually costs nothing. */
function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => key in b && sameData((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
  );
}

/**
 * Keeps the object identity while the content is unchanged. The panel refreshes every 15 seconds and builds a new
 * object on each render; treating those as new frames would cut a running animation short.
 */
function useStableProjection(projection: TacticalMapProjection): TacticalMapProjection {
  const stable = useRef(projection);
  return useMemo(() => {
    if (!sameData(stable.current, projection)) stable.current = projection;
    return stable.current;
  }, [projection]);
}

const cameraOf = (view: TacticalMapViewState): MapCamera => ({
  panX: view.pan.x,
  panY: view.pan.y,
  zoom: view.zoom,
});
const withCamera = (view: TacticalMapViewState, camera: MapCamera): TacticalMapViewState => ({
  ...view,
  pan: { x: camera.panX, y: camera.panY },
  zoom: camera.zoom,
});
const measure = (canvas: HTMLCanvasElement | null): MapSize => ({
  width: canvas?.clientWidth ?? 0,
  height: canvas?.clientHeight ?? 0,
  devicePixelRatio: window.devicePixelRatio || 1,
});
const currentTheme = (): MapTheme => {
  const { theme, contrast } = document.documentElement.dataset;
  return contrast === "more" ? "contrast" : theme === "dark" ? "night" : "default";
};
const prefersReducedMotion = (): boolean =>
  typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The renderer in use and what it was last given, so that `sync` makes no redundant (redrawing) call. */
interface AttachedRenderer {
  readonly renderer: MapRenderer;
  size: MapSize;
  theme: MapTheme;
  paused: boolean;
  camera: MapCamera | null;
  cursor: TacticalMapPoint | null;
  frame: MapFrame | null;
}

/** The latest frame, with the motions planned for it and the path the next frame may animate along (R-MAP-09). */
interface PlannedFrame {
  readonly frame: MapFrame;
  readonly motions: readonly TokenMotion[];
  readonly retained: readonly TacticalMapPoint[] | null;
}

interface Stage {
  /** The canvas's React key: 0, then 1 once its only permitted replacement has happened. */
  readonly generation: 0 | 1;
  readonly state: RendererState;
}

/**
 * Owns the renderer: which one, on which canvas, and what it is told. Everything that must survive a fallback lives
 * in refs here or in the component, never in the renderer.
 */
function useMapRenderer(frame: MapFrame, viewRef: RefObject<TacticalMapViewState>) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const attachedRef = useRef<AttachedRenderer | null>(null);
  const planRef = useRef<PlannedFrame | null>(null);
  const sizeRef = useRef<MapSize | null>(null);
  const laidOutRef = useRef(false);
  const hadAreaRef = useRef(false);
  const resizesRef = useRef<ResizeObserver | null>(null);
  const [stage, setStage] = useState<Stage>({ generation: 0, state: "pending" });
  const { generation } = stage;

  /** Brings the renderer up to date with the refs, calling only the setters whose value changed. */
  const sync = useCallback(() => {
    const measured = measure(canvasRef.current);
    const size = resolveSize(measured, sizeRef.current);
    sizeRef.current = size;
    const hasArea = measured.width > 0 && measured.height > 0;
    if (hasArea) laidOutRef.current = true;
    // The observer compares sizes once per rendering frame. If the canvas is shown again within this one, it would see
    // no change and nothing would resume the renderer. Observing afresh makes it report any size that is not zero.
    if (!hasArea && hadAreaRef.current && canvasRef.current) {
      resizesRef.current?.disconnect();
      resizesRef.current?.observe(canvasRef.current);
    }
    hadAreaRef.current = hasArea;

    const attached = attachedRef.current;
    if (!attached) return;
    const { renderer } = attached;
    // The 2D renderer has no loop to stop. Until the first real size it draws at the default one, as it always did, and
    // in a hidden document it keeps drawing, so that the browser cannot present an old picture on return (R-MAP-01).
    const paused = renderer.kind === "pixi" ? document.hidden || !hasArea : !hasArea && laidOutRef.current;
    const applyPaused = () => {
      if (paused === attached.paused) return;
      attached.paused = paused;
      renderer.setPaused(paused);
    };
    const applyCursor = () => {
      const view = viewRef.current;
      const cursor = view?.cursor ?? view?.selected ?? null;
      if (cursor?.x === attached.cursor?.x && cursor?.y === attached.cursor?.y) return;
      attached.cursor = cursor;
      renderer.setCursor(cursor);
    };

    // Pause before and resume after the other changes, so that they do not draw one by one.
    if (paused) applyPaused();
    if (size !== attached.size) {
      attached.size = size;
      renderer.setSize(size);
    }
    const theme = currentTheme();
    if (theme !== attached.theme) {
      attached.theme = theme;
      renderer.setTheme(theme);
    }
    const camera = cameraOf(viewRef.current ?? INITIAL_MAP_VIEW);
    if (
      camera.panX !== attached.camera?.panX ||
      camera.panY !== attached.camera.panY ||
      camera.zoom !== attached.camera.zoom
    ) {
      attached.camera = camera;
      renderer.setCamera(camera);
    }
    // The first frame starts the 2D renderer drawing, so everything else is in place before it.
    if (!attached.frame) applyCursor();
    const plan = planRef.current;
    if (plan && plan.frame !== attached.frame) {
      const previous = attached.frame;
      attached.frame = plan.frame;
      // A renderer that has just become ready shows the current state; it did not witness the change before it.
      renderer.setFrame(plan.frame, previous ? plan.motions : []);
      // The Pixi renderer drops its cursor on a map change.
      if (previous && previous.mapId !== plan.frame.mapId) attached.cursor = null;
    }
    applyCursor();
    applyPaused();
  }, [viewRef]);

  // A layout effect, because the ResizeObserver that reports the map being shown can run before passive effects do; it
  // would then draw the old frame. It also runs before the lifecycle effect, whose renderer finds the frame ready.
  useLayoutEffect(() => {
    const previous = planRef.current;
    // StrictMode runs this twice for one frame.
    if (previous?.frame === frame) return;
    planRef.current = {
      frame,
      motions: planMotions(previous?.frame ?? null, frame, previous?.retained ?? null, prefersReducedMotion()),
      retained: retainPath(frame),
    };
    sync();
  }, [frame, sync]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    let owned: MapRenderer | null = null;

    const options = () => {
      const size = resolveSize(measure(canvas), sizeRef.current);
      sizeRef.current = size;
      return { canvas, size, theme: currentTheme() };
    };
    const attach = (renderer: MapRenderer, { size, theme }: { size: MapSize; theme: MapTheme }) => {
      owned = renderer;
      attachedRef.current = { renderer, size, theme, paused: false, camera: null, cursor: null, frame: null };
      sync();
      setStage({ generation, state: renderer.kind });
    };
    const startCanvas2d = () => {
      const initial = options();
      attach(createCanvas2dRenderer(initial), initial);
    };
    // This canvas is locked to WebGL, so 2D needs a new one. The new generation never tries Pixi again.
    const replaceCanvas = () => {
      if (!cancelled) setStage({ generation: 1, state: "canvas2d" });
    };
    const startPixi = async () => {
      let pixi: typeof import("./render/pixi/index");
      try {
        pixi = await import("./render/pixi/index");
      } catch {
        // Nothing has touched the canvas yet, so it can still take a 2D context.
        if (!cancelled) startCanvas2d();
        return;
      }
      // StrictMode's first mount ends here, before it could use up the canvas.
      if (cancelled) return;
      const initial = options();
      let renderer: MapRenderer;
      try {
        renderer = await pixi.createPixiRenderer({ ...initial, onContextLost: replaceCanvas });
      } catch {
        replaceCanvas();
        return;
      }
      if (cancelled) renderer.destroy();
      else attach(renderer, initial);
    };

    if (generation === 0 && supportsWebGL2()) void startPixi();
    else startCanvas2d();
    return () => {
      cancelled = true;
      attachedRef.current = null;
      owned?.destroy();
    };
  }, [generation, sync]);

  useEffect(() => {
    // Observing the canvas itself also reports it being hidden (size 0) and shown again.
    const resizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    resizesRef.current = resizes;
    if (canvasRef.current) resizes?.observe(canvasRef.current);
    const themes = new MutationObserver(sync);
    themes.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-contrast"] });
    window.addEventListener("resize", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      resizesRef.current = null;
      resizes?.disconnect();
      themes.disconnect();
      window.removeEventListener("resize", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [generation, sync]);

  const viewport = useCallback(() => resolveSize(measure(canvasRef.current), sizeRef.current), []);
  return { canvasRef, generation, rendererState: stage.state, sync, viewport };
}

/** Draws a server projection. It performs no visibility, pathfinding, or rules calculations. */
export function TacticalMapCanvas({
  projection: receivedProjection,
  label = "Tactical map",
  onSelectionChange,
  onViewChange,
  controlledTokenId = null,
}: TacticalMapCanvasProps) {
  const projection = useStableProjection(receivedProjection);
  const frame = useMemo(() => buildMapFrame(projection, controlledTokenId), [projection, controlledTokenId]);
  const tiles = useMemo(
    () => new Map(projection.tiles.map((tile) => [tacticalPointKey(tile.position), tile])),
    [projection],
  );
  const [view, setView] = useState<TacticalMapViewState>(INITIAL_MAP_VIEW);
  // The current view, ahead of React's next render: handlers and the renderer read it from here.
  const viewRef = useRef(view);
  const { canvasRef, generation, rendererState, sync, viewport } = useMapRenderer(frame, viewRef);
  const dragRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
    panX: number;
    panY: number;
    /** The cell under the pointer when it went down; the page may scroll under it before it comes up. */
    cell: TacticalMapPoint;
  } | null>(null);
  // Lets the handlers below keep one identity, so the table stays memoised and the wheel listener stays attached.
  const latestRef = useRef({ projection, tiles, onSelectionChange, onViewChange });
  latestRef.current = { projection, tiles, onSelectionChange, onViewChange };
  const destinationRef = useRef<HTMLSpanElement>(null);
  const shownFrameRef = useRef<MapFrame | null>(null);
  /** The Confirm bar whose height is being followed. */
  const barRef = useRef<{ bar: Element; resizes: ResizeObserver | null } | null>(null);
  const descriptionId = useId();
  const controlledToken = frame.tokens.find((token) => token.controlled);
  const selectedTile = view.selected ? tiles.get(tacticalPointKey(view.selected)) : undefined;

  const updateView = useCallback(
    (next: TacticalMapViewState) => {
      viewRef.current = next;
      setView(next);
      sync();
      latestRef.current.onViewChange?.(next);
    },
    [sync],
  );
  const zoomTo = useCallback(
    (zoom: number, anchor?: TacticalMapPoint) => {
      const { width, height } = viewport();
      const current = viewRef.current;
      updateView(withCamera(current, zoomAt(cameraOf(current), zoom, anchor ?? { x: width / 2, y: height / 2 })));
    },
    [updateView, viewport],
  );
  const reportSelection = useCallback((point: TacticalMapPoint) => {
    const latest = latestRef.current;
    latest.onSelectionChange?.(point, latest.tiles.get(tacticalPointKey(point)) ?? null);
  }, []);
  const select = useCallback(
    (point: TacticalMapPoint) => {
      const { width, height } = latestRef.current.projection;
      const bounded = {
        x: Math.max(0, Math.min(width - 1, point.x)),
        y: Math.max(0, Math.min(height - 1, point.y)),
      };
      updateView({ ...viewRef.current, cursor: bounded, selected: bounded });
      reportSelection(bounded);
    },
    [reportSelection, updateView],
  );
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const current = viewRef.current;
    const next = applyTacticalMapKey(current, event.key, projection.width, projection.height);
    if (next === current) return;
    event.preventDefault();
    if (next.zoom !== current.zoom) {
      zoomTo(next.zoom);
      return;
    }
    updateView(next);
    if (next.selected !== current.selected && next.selected) reportSelection(next.selected);
  };
  const pointFromEvent = (event: PointerEvent<HTMLCanvasElement>): TacticalMapPoint => {
    const rect = event.currentTarget.getBoundingClientRect();
    return screenToCell(cameraOf(viewRef.current), { x: event.clientX - rect.left, y: event.clientY - rect.top });
  };
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    // Replacing the canvas released the pointer; without capture, a pan that ends outside the map would never end.
    if (dragRef.current) {
      try {
        canvas.setPointerCapture?.(dragRef.current.pointerId);
      } catch {
        // The pointer was lifted while the canvas was being replaced.
        dragRef.current = null;
      }
    }
    const wheel = (event: WheelEvent) => {
      const { zoom } = viewRef.current;
      // Nothing left to zoom: let the page scroll instead of trapping the wheel.
      if (event.deltaY < 0 ? zoom >= MAX_ZOOM : zoom <= MIN_ZOOM) return;
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      zoomTo(zoom * (event.deltaY < 0 ? 1.1 : 0.9), {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      });
    };
    // React delegates wheel events passively; a native listener prevents page scroll while zooming.
    canvas.addEventListener("wheel", wheel, { passive: false });
    return () => canvas.removeEventListener("wheel", wheel);
  }, [canvasRef, generation, zoomTo]);

  // Fonts, text size and width decide how many lines the Confirm bar takes, so the clearance follows its real height.
  // Before the effect below, which scrolls by it. Set up once for each bar rather than for each frame: measuring forces
  // a layout, and writing restyles the whole stage with every row of the text table. The observer sees later changes:
  // a resize, a late font, or the map being shown again.
  useLayoutEffect(() => {
    const stage = destinationRef.current?.closest<HTMLElement>(".tactical-map-stage");
    if (!stage) return;
    const bar = frame.path.length
      ? (stage.closest(".tactical-map-panel")?.querySelector(".tactical-map-confirm") ?? null)
      : null;
    if (bar === (barRef.current?.bar ?? null)) return;
    barRef.current?.resizes?.disconnect();
    barRef.current = null;
    if (!bar) {
      stage.style.removeProperty("--confirm-bar-clearance");
      return;
    }
    const follow = () => {
      const { height } = bar.getBoundingClientRect();
      // A hidden bar has no height; what was measured before, or the stylesheet's default, stays.
      if (height === 0) return;
      // One pixel more, because scrolling stops on whole pixels.
      const clearance = `calc(${Math.ceil(height) + 1}px + var(--confirm-bar-gap, 0.5rem))`;
      if (stage.style.getPropertyValue("--confirm-bar-clearance") !== clearance)
        stage.style.setProperty("--confirm-bar-clearance", clearance);
    };
    follow();
    const resizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(follow);
    resizes?.observe(bar, { box: "border-box" });
    barRef.current = { bar, resizes };
  }, [frame]);
  useLayoutEffect(
    () => () => {
      barRef.current?.resizes?.disconnect();
      barRef.current = null;
    },
    [],
  );

  // The Confirm bar that arrives with a new path may cover its destination. A layout effect, so that the map is never
  // painted with the cell covered; the bar is already in the document, and with it the scroll margin that clears it.
  useLayoutEffect(() => {
    const previous = shownFrameRef.current;
    shownFrameRef.current = frame;
    const destination = frame.path.at(-1);
    if (!previous || previous.path.length > 0 || !destination) return;
    const marker = destinationRef.current;
    const { width, height } = measure(canvasRef.current);
    const camera = cameraOf(viewRef.current);
    const start = worldToScreen(camera, destination);
    const side = CELL_SIZE * camera.zoom;
    // Only the part inside the canvas; a hidden map has no size, and so no such part.
    const left = Math.max(0, start.x);
    const top = Math.max(0, start.y);
    const right = Math.min(width, start.x + side);
    const bottom = Math.min(height, start.y + side);
    if (!marker || right <= left || bottom <= top) return;
    Object.assign(marker.style, {
      left: `${left}px`,
      top: `${top}px`,
      width: `${right - left}px`,
      height: `${bottom - top}px`,
    });
    // Laid out only for the call, so that it can never add to the page's scrollable area.
    marker.hidden = false;
    marker.scrollIntoView?.({ block: "nearest", inline: "nearest", behavior: "instant" });
    marker.hidden = true;
  }, [canvasRef, frame]);

  return (
    <section className="tactical-map-stage" aria-label={label}>
      <div className="button-row tactical-camera-toolbar">
        <button type="button" onClick={() => zoomTo(view.zoom + 0.25)}>
          Zoom in
        </button>
        <button type="button" onClick={() => zoomTo(view.zoom - 0.25)}>
          Zoom out
        </button>
        <button type="button" onClick={() => updateView(withCamera(view, fitCamera(projection, viewport())))}>
          Fit map
        </button>
        <button
          type="button"
          aria-label="Center controlled token"
          disabled={!controlledToken}
          onClick={() => {
            if (controlledToken)
              updateView(withCamera(view, centerOnToken(cameraOf(view), controlledToken, viewport())));
          }}
        >
          Center token
        </button>
      </div>
      <div
        className="tactical-map-viewport"
        role="group"
        aria-label={`${label} controls`}
        aria-describedby={descriptionId}
        tabIndex={0}
        onKeyDown={onKeyDown}
      >
        <canvas
          key={generation}
          ref={canvasRef}
          className="tactical-map-canvas"
          data-renderer={rendererState}
          aria-hidden="true"
          onPointerDown={(event) => {
            const cell = pointFromEvent(event);
            // Scrolling a partly visible map into view would move it away from under the pointer.
            event.currentTarget.parentElement?.focus({ preventScroll: true });
            const { pan } = viewRef.current;
            dragRef.current = {
              pointerId: event.pointerId,
              x: event.clientX,
              y: event.clientY,
              panX: pan.x,
              panY: pan.y,
              cell,
            };
            event.currentTarget.setPointerCapture?.(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (dragRef.current)
              updateView({
                ...viewRef.current,
                pan: {
                  x: dragRef.current.panX + event.clientX - dragRef.current.x,
                  y: dragRef.current.panY + event.clientY - dragRef.current.y,
                },
              });
          }}
          onPointerCancel={() => {
            dragRef.current = null;
          }}
          onPointerUp={(event) => {
            const drag = dragRef.current;
            dragRef.current = null;
            if (drag && Math.abs(event.clientX - drag.x) < 4 && Math.abs(event.clientY - drag.y) < 4) select(drag.cell);
          }}
        />
        <span ref={destinationRef} className="tactical-map-destination" aria-hidden="true" hidden />
      </div>
      <p role="status">
        {view.cursor
          ? `Map cursor: ${view.cursor.x + 1}, ${view.cursor.y + 1}. Press Enter to select.`
          : "Select a cell to inspect or preview movement."}
      </p>
      <p role="status" aria-label="Selected cell details">
        {view.selected
          ? selectedTile
            ? `Cell ${view.selected.x + 1}, ${view.selected.y + 1}: ${selectedTile.terrain}, ${selectedTile.visibility}.`
            : "No projected cell details are available for this selection."
          : "No cell selected."}
      </p>
      <details className="tactical-camera-details">
        <summary>Camera controls and movement help</summary>
        <p id={descriptionId}>
          Square grid, five feet per cell. Arrow keys move the map cursor; Enter selects; plus and minus zoom. Drag to
          pan, or use the pan buttons. Selecting a cell never moves a token: review the server path and confirm
          separately.
        </p>
        <div className="button-row" role="group" aria-label="Pan map">
          {[
            { name: "left", x: 80, y: 0 },
            { name: "right", x: -80, y: 0 },
            { name: "up", x: 0, y: 80 },
            { name: "down", x: 0, y: -80 },
          ].map((direction) => (
            <button
              type="button"
              key={direction.name}
              onClick={() => updateView({ ...view, pan: { x: view.pan.x + direction.x, y: view.pan.y + direction.y } })}
            >
              Pan {direction.name}
            </button>
          ))}
        </div>
        <button type="button" onClick={() => updateView(INITIAL_MAP_VIEW)}>
          Reset map view
        </button>
        <p aria-label="Map camera">
          Zoom: {Math.round(view.zoom * 100)}%. Pan: {Math.round(view.pan.x)}, {Math.round(view.pan.y)} pixels.
        </p>
      </details>
      <details className="tactical-map-legend">
        <summary>Map legend</summary>
        {rendererState === "canvas2d" ? (
          <>
            <p>
              Terrain: . floor; # wall; = door; ~ water; ^ rubble; : sand; double quote grass; + stone; ? unknown.
              Diagonal slash: previously explored, not currently visible. Blank space: no projected terrain.
            </p>
            <p>
              Blue tokens: friendly; red: hostile; gold: neutral. Pale square: your controlled token. White cell
              outline: cursor. Green cells: server-projected reachable cells; gold line: server-previewed path.
              Reachability is not a confirmed move.
            </p>
          </>
        ) : (
          <>
            <p>
              Terrain: flagstones, floor; raised block, wall; planks, door; ripples, water; scattered stones, rubble;
              stipple, sand; tufts, grass; cracks, stone; small diamond on dark, unknown. Gray diagonal hatching:
              previously explored, not currently visible. Blank space: no projected terrain.
            </p>
            <p>
              Token rings: solid blue, friendly; notched red, hostile; dashed gold, neutral. Extra pale ring: your
              controlled token. White corner brackets: cursor. Green cells: server-projected reachable cells; gold line:
              server-previewed path. Reachability is not a confirmed move.
            </p>
          </>
        )}
      </details>
      <details>
        <summary>Accessible cells and tokens</summary>
        <TacticalMapTextTable projection={projection} label={label} onSelect={select} />
      </details>
    </section>
  );
}
