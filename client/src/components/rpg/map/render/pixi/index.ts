/// <reference types="vite/client" />
import { Application, Container, GlobalResourceRegistry, Ticker, type WebGLRenderer } from "pixi.js";
// Graphics, Text and Mesh register themselves when their class is imported. Filters and sprite masks do not.
import "pixi.js/filters";
import type { TacticalMapPoint } from "../../models";
import { backingSize, DEFAULT_VIEWPORT } from "../camera";
import { sampleMotion } from "../motion";
import { MAP_PALETTES } from "../theme";
import type {
  FrameToken,
  MapCamera,
  MapFrame,
  MapRenderer,
  MapRendererOptions,
  MapSize,
  TokenMotion,
  TokenPose,
} from "../types";
import { createFogLayer } from "./fog";
import { LAYER_ORDER, type LayerName, type PixiLayer, type PixiLayerFactory } from "./layer";
import { createCursorLayer, createGridLayer, createPathLayer, createReachableLayer } from "./overlays";
import { createDrawScheduler } from "./scheduler";
import { createTerrainLayer } from "./terrain";
import { createTokenLayer } from "./tokens";

/** Instantiate by iterating LAYER_ORDER, never this object's keys: LAYER_ORDER fixes the stacking. */
export const LAYER_FACTORIES: Readonly<Record<LayerName, PixiLayerFactory>> = {
  terrain: createTerrainLayer,
  fog: createFogLayer,
  grid: createGridLayer,
  reachable: createReachableLayer,
  path: createPathLayer,
  tokens: createTokenLayer,
  cursor: createCursorLayer,
};

/** How long the browser gets to restore a lost WebGL context before the map falls back (R-MAP-03). */
const CONTEXT_RESTORE_MS = 3_000;

/** A canvas gets one initialisation, even a failed one: a second `init` on it can hang the page. */
const usedCanvases = new WeakSet<HTMLCanvasElement>();
/** Renderers initialising or alive. Pixi's global pools may only be released when none is left. */
let liveRenderers = 0;

interface RunningMotion {
  readonly motion: TokenMotion;
  readonly token: FrameToken;
  /** Set by the first draw, so a late animation frame does not skip the start. */
  startMs: number | null;
}

function hasArea(size: MapSize): boolean {
  return size.width > 0 && size.height > 0;
}

/** Runs every step even if one throws, so that a failing layer cannot leak the WebGL context. */
function runAll(steps: readonly (() => unknown)[]): void {
  for (const step of steps) {
    try {
      step();
    } catch {
      // Best-effort cleanup: nothing useful can be done, and the remaining steps matter more.
    }
  }
}

/** For an `init` that failed half-way, when Pixi has not handed over the renderer that owns the context. */
function releaseContext(canvas: HTMLCanvasElement): void {
  canvas.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext();
}

/**
 * Load this module only through a dynamic `import()`, so Pixi stays out of the main bundle.
 *
 * Rejects if WebGL cannot be initialised, or if `canvas` was passed here before. Either way the canvas is spent: the
 * caller must replace it before using another renderer.
 */
export async function createPixiRenderer(options: MapRendererOptions): Promise<MapRenderer> {
  const { canvas } = options;
  if (usedCanvases.has(canvas)) throw new Error("This canvas already had a Pixi renderer");
  usedCanvases.add(canvas);

  // Pixi's housekeeping runs on this ticker, which would otherwise request animation frames for ever (R-MAP-10).
  Ticker.system.autoStart = false;
  Ticker.system.stop();

  const app = new Application();
  const layers: PixiLayer[] = [];
  let size = hasArea(options.size) ? options.size : { ...options.size, ...DEFAULT_VIEWPORT };
  let theme = options.theme;
  const world = new Container({ isRenderGroup: true });

  liveRenderers += 1;
  const releaseApp = () => {
    liveRenderers -= 1;
    const releaseGlobalResources = liveRenderers === 0;
    runAll(layers.map((layer) => () => layer.destroy()));
    if (app.renderer) {
      runAll([() => app.destroy({ removeView: false, releaseGlobalResources }, { children: true })]);
      return;
    }
    // `init` failed before handing over a renderer, and Application.destroy() throws without one.
    runAll([
      () => world.destroy(),
      () => app.stage.destroy(),
      () => releaseContext(canvas),
      () => releaseGlobalResources && GlobalResourceRegistry.release(),
    ]);
  };

  try {
    await app.init({
      canvas,
      width: size.width,
      height: size.height,
      resolution: backingSize(size, "pixi").ratio,
      // The canvas is sized by CSS; Pixi must not write inline pixel sizes on it.
      autoDensity: false,
      background: MAP_PALETTES[theme].background,
      antialias: true,
      // An array excludes the other renderers; a plain string would still fall back to them.
      preference: ["webgl"],
      autoStart: false,
      sharedTicker: false,
      // Skips Pixi's accessibility, DOM and event systems. The first adds a focusable button to the body on touch
      // devices whatever its options say. The two options below keep them inert should they ever be registered.
      manageImports: false,
      eventFeatures: { move: false, globalMove: false, click: false, wheel: false },
      accessibilityOptions: { activateOnTab: false },
      // Collection is driven by the stopped ticker. Layers free what they replace, and nothing else is allocated.
      gcActive: false,
    });
    app.stage.addChild(world);
    for (const name of LAYER_ORDER) {
      const layer = LAYER_FACTORIES[name]({ renderer: app.renderer, theme });
      layers.push(layer);
      world.addChild(layer.root);
    }
  } catch (error) {
    releaseApp();
    throw error;
  }

  let frame: MapFrame | null = null;
  /** The frame whose pixels are on the canvas. */
  let drawnFrame: MapFrame | null = null;
  let camera: MapCamera = { panX: 0, panY: 0, zoom: 1 };
  let cursor: TacticalMapPoint | null = null;
  const motions = new Map<string, RunningMotion>();
  const poses = new Map<string, TokenPose>();
  let sizeChanged = false;
  let themeStale = false;
  let paused = false;
  let zeroSize = !hasArea(options.size);
  let contextLost = false;
  let restoreTimer: ReturnType<typeof setTimeout> | null = null;
  let destroyed = false;
  let drawCount = 0;

  const draw = (nowMs: number): boolean => {
    if (!frame) return false;
    // Resizing clears the canvas, so it waits for the draw that repaints it; otherwise a blank frame could show.
    if (sizeChanged) {
      app.renderer.resize(size.width, size.height, backingSize(size, "pixi").ratio);
      sizeChanged = false;
    }
    if (themeStale) {
      app.renderer.background.color = MAP_PALETTES[theme].background;
      for (const layer of layers) layer.setTheme(theme);
      themeStale = false;
    }
    poses.clear();
    for (const [tokenId, running] of motions) {
      running.startMs ??= nowMs;
      const pose = sampleMotion(running.motion, running.token, Math.max(0, nowMs - running.startMs));
      // A finished token has no pose: it rests at its frame position.
      if (pose.done) motions.delete(tokenId);
      else poses.set(tokenId, pose);
    }
    world.position.set(camera.panX, camera.panY);
    world.scale.set(camera.zoom);
    const update = { frame, zoom: camera.zoom, pixelRatio: app.renderer.resolution, cursor, poses };
    for (const layer of layers) layer.update(update);
    app.render();
    drawnFrame = frame;
    if (import.meta.env.DEV) canvas.dataset.frameCount = String((drawCount += 1));
    return motions.size > 0;
  };

  const scheduler = createDrawScheduler({ draw });
  const invalidate = () => {
    if (frame) scheduler.invalidate();
  };
  const isBlocked = () => paused || zeroSize || contextLost || document.hidden;
  let wasBlocked = false;
  /**
   * While blocked, no animation frame will replace the pixels of an older frame, and the browser may present them
   * again on return. So a newer frame costs one draw even then (R-MAP-01). A lost context has no pixels to replace.
   */
  const replaceOldPixels = () => {
    if (wasBlocked && !contextLost && drawnFrame && drawnFrame !== frame) scheduler.drawNow();
  };
  /** Merges every reason not to draw, so coming back from several at once still draws once. */
  const syncPaused = () => {
    const blocked = isBlocked();
    const resumed = wasBlocked && !blocked;
    wasBlocked = blocked;
    // Motions finish while nothing is drawn; the final state shows on return (R-MAP-09).
    if (blocked) motions.clear();
    scheduler.setPaused(blocked);
    // Not in the next animation frame: the browser may paint before it.
    if (resumed) scheduler.drawNow();
    else replaceOldPixels();
  };

  const clearRestoreTimer = () => {
    if (restoreTimer !== null) clearTimeout(restoreTimer);
    restoreTimer = null;
  };
  const handleContextLost = (event?: Event) => {
    // The browser restores a context only if the default is prevented.
    event?.preventDefault();
    if (contextLost) return;
    contextLost = true;
    syncPaused();
    restoreTimer = setTimeout(() => {
      restoreTimer = null;
      options.onContextLost?.();
    }, CONTEXT_RESTORE_MS);
  };
  const handleContextRestored = () => {
    // After the deadline the caller is already replacing the canvas.
    if (restoreTimer === null) return;
    clearRestoreTimer();
    contextLost = false;
    // Pixi re-uploads geometry and image textures, but generated textures come back empty.
    themeStale = true;
    syncPaused();
  };
  canvas.addEventListener("webglcontextlost", handleContextLost);
  canvas.addEventListener("webglcontextrestored", handleContextRestored);
  document.addEventListener("visibilitychange", syncPaused);
  syncPaused();
  // The event may have fired during `init`, before the listener existed.
  if ((app.renderer as Partial<WebGLRenderer>).context?.isLost) handleContextLost();

  return {
    kind: "pixi",
    setFrame(next, nextMotions) {
      if (destroyed || (next === frame && nextMotions.length === 0)) return;
      const mapChanged = frame?.mapId !== next.mapId;
      if (frame && mapChanged) cursor = null;
      frame = next;
      motions.clear();
      // The first frame of a map never animates.
      if (!mapChanged && !isBlocked()) {
        const tokens = new Map(next.tokens.map((token) => [token.tokenId, token]));
        for (const motion of nextMotions) {
          const token = tokens.get(motion.tokenId);
          if (token && motion.durationMs > 0) motions.set(motion.tokenId, { motion, token, startMs: null });
        }
      }
      invalidate();
      replaceOldPixels();
    },
    setCamera(next) {
      if (destroyed) return;
      if (next.panX === camera.panX && next.panY === camera.panY && next.zoom === camera.zoom) return;
      camera = next;
      invalidate();
    },
    setSize(next) {
      if (destroyed) return;
      zeroSize = !hasArea(next);
      // A hidden canvas keeps its last real size, so showing it again at that size resizes nothing.
      if (
        !zeroSize &&
        (next.width !== size.width || next.height !== size.height || next.devicePixelRatio !== size.devicePixelRatio)
      ) {
        size = next;
        sizeChanged = true;
        invalidate();
      }
      syncPaused();
    },
    setCursor(next) {
      if (destroyed || (next?.x === cursor?.x && next?.y === cursor?.y)) return;
      cursor = next;
      invalidate();
    },
    setTheme(next) {
      if (destroyed || next === theme) return;
      theme = next;
      themeStale = true;
      invalidate();
    },
    setPaused(next) {
      if (destroyed) return;
      paused = next;
      syncPaused();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      scheduler.destroy();
      clearRestoreTimer();
      // Before the app goes: destroying it loses the context on purpose, and that loss is not a failure.
      canvas.removeEventListener("webglcontextlost", handleContextLost);
      canvas.removeEventListener("webglcontextrestored", handleContextRestored);
      document.removeEventListener("visibilitychange", syncPaused);
      motions.clear();
      poses.clear();
      frame = drawnFrame = null;
      releaseApp();
    },
  };
}
