import type { PixiLayer, PixiLayerContext } from "./layer";

/**
 * Discs, rings, shadows and monograms scale with the world. Labels keep a constant 12 CSS pixel font: scale them by
 * `cssPxToWorld(1, zoom)`, and show them only from LABEL_MIN_ZOOM. Children follow `frame.tokens` order.
 */
export function createTokenLayer(_context: PixiLayerContext): PixiLayer {
  throw new Error("not implemented: createTokenLayer");
}
