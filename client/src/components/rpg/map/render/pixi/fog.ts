import type { PixiLayer, PixiLayerContext } from "./layer";

/**
 * Explored cells (opaque tone and hatching), the soft edge inside visible cells, and the controlled token's glow.
 * Draws nothing on absent cells, so they stay plain background.
 */
export function createFogLayer(_context: PixiLayerContext): PixiLayer {
  throw new Error("not implemented: createFogLayer");
}
