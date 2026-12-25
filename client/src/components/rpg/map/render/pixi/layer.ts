import type { Container, Renderer } from "pixi.js";
import type { TacticalMapPoint } from "../../models";
import type { MapFrame, MapTheme, TokenPose } from "../types";

/*
 * Contract between the draw loop (index.ts) and the layers.
 *
 * Coordinate space: EVERY layer root lives in world space. One cell is CELL_SIZE (40) units, cell (x, y) has its
 * top-left corner at (x * 40, y * 40), and one unit is one CSS pixel at zoom 1. There are no screen-space layers.
 *
 * Camera: index.ts alone applies it. It owns one `world` Container (a render group, so a pan is a single transform
 * upload), adds the roots to it in LAYER_ORDER, and sets world.position = pan and world.scale = zoom, both in CSS
 * pixels because the Pixi renderer's `resolution` carries the device ratio. Layers never read the pan, never cull by
 * viewport and never set their own root's position, scale, alpha or parent.
 *
 * Draw sequence, all synchronous: setTheme on each layer if needed, update on each layer in LAYER_ORDER, one render.
 */

/** Bottom to top (R-MAP-08). `fog` holds the explored tone, the soft edge and the glow. */
export const LAYER_ORDER = ["terrain", "fog", "grid", "reachable", "path", "tokens", "cursor"] as const;
export type LayerName = (typeof LAYER_ORDER)[number];

/** Grid lines are hidden while CELL_SIZE * zoom is below this many CSS pixels. */
export const GRID_MIN_CELL_PX = 12;
/** Full token labels are shown at this zoom and above. */
export const LABEL_MIN_ZOOM = 1.25;

/** Line widths that stay constant on screen, in CSS pixels. Convert with `cssPxToWorld`. */
export const LINE_PX = { grid: 1, reachable: 2, path: 4, cursor: 3 } as const;

/**
 * World length that appears as `px` CSS pixels at this zoom. Do not use Pixi's `pixelLine`: it is one device pixel,
 * which is thinner than one CSS pixel on high-density screens.
 */
export function cssPxToWorld(px: number, zoom: number): number {
  return px / zoom;
}

/**
 * Everything a layer may draw from. Pan is left out on purpose: a pan changes no field here, so it causes no rebuild.
 *
 * Layers find out what changed by comparing with what they last built from:
 * - `frame` by identity (`!==`). Frames are immutable. A new identity means rebuild now, in this call, so that
 *   nothing from the old frame survives into the draw (R-MAP-01). The same identity means the content is the same.
 * - `zoom` and `pixelRatio` by value. Only fixed-pixel lines, labels and visibility thresholds depend on them.
 * - `cursor` by coordinates.
 * - `poses` is not compared: apply it on every call.
 */
export interface LayerUpdate {
  readonly frame: MapFrame;
  readonly zoom: number;
  /** Backing pixels per CSS pixel, already clamped to 1..2. Use it for text resolution. */
  readonly pixelRatio: number;
  /** Cell to bracket, or null. Used by the cursor layer only. */
  readonly cursor: TacticalMapPoint | null;
  /**
   * tokenId -> pose, for tokens with a running motion only. A token with no entry rests at its frame position with
   * alpha 1, so the token layer must reset any token whose entry has gone. A pose is the footprint's top-left corner
   * in fractional cells (multiply by CELL_SIZE), replacing the token's frame x/y. index.ts samples the motions and
   * never passes a tokenId that is missing from `frame`. The map may be reused between draws: do not keep it.
   *
   * Applying a pose only moves or fades existing objects; it never rebuilds. The fog layer moves its glow to the
   * controlled token's pose, still clipped to this frame's visible cells. The other layers ignore poses.
   */
  readonly poses: ReadonlyMap<string, TokenPose>;
}

export interface PixiLayerContext {
  /**
   * The initialised renderer, supplied by index.ts. Layers use it for `generateTexture` only, from the factory,
   * `setTheme` or `update`, and never call `render`. Textures must not depend on zoom.
   */
  readonly renderer: Renderer;
  readonly theme: MapTheme;
}

export interface PixiLayer {
  /** Created by the factory and stable until `destroy`. index.ts parents it. */
  readonly root: Container;
  /**
   * Called before every draw, once a frame exists. Must be cheap when only the pan changed: with the same frame,
   * zoom, ratio and cursor and no poses, it does no work beyond the comparisons.
   */
  update(input: LayerUpdate): void;
  /**
   * Regenerates generated textures and marks everything for rebuild in the next `update`, which always follows before
   * the next render. Do NOT return early when the theme is unchanged: index.ts also calls this after a WebGL context
   * is restored, because the contents of generated textures are lost with the context.
   */
  setTheme(theme: MapTheme): void;
  /** Called once, before the Pixi app is destroyed. Destroys the root, its children and the textures it generated. */
  destroy(): void;
}

export type PixiLayerFactory = (context: PixiLayerContext) => PixiLayer;
