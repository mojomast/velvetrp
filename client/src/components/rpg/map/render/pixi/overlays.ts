import type { PixiLayer, PixiLayerContext } from "./layer";

/*
 * One factory per LAYER_ORDER entry, because tokens sit between the path and the cursor.
 * Each redraws its lines when the zoom changes, using `cssPxToWorld(LINE_PX.*, zoom)`.
 */

/** Lines around listed cells only (visible and explored). A shared side is drawn once, so opacity does not double. */
export function createGridLayer(_context: PixiLayerContext): PixiLayer {
  throw new Error("not implemented: createGridLayer");
}

export function createReachableLayer(_context: PixiLayerContext): PixiLayer {
  throw new Error("not implemented: createReachableLayer");
}

/** Points are offset by half the controlled token's footprint, or half a cell when there is no controlled token. */
export function createPathLayer(_context: PixiLayerContext): PixiLayer {
  throw new Error("not implemented: createPathLayer");
}

/** The only layer above the tokens. */
export function createCursorLayer(_context: PixiLayerContext): PixiLayer {
  throw new Error("not implemented: createCursorLayer");
}
