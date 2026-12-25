import type { PixiLayer, PixiLayerContext } from "./layer";

/**
 * Visible cells only: textures, lit wall edges and wall shadows. Explored cells draw nothing here (the fog layer
 * paints them), and a shadow stays inside the visible cell that its `wallEdges` side faces.
 */
export function createTerrainLayer(_context: PixiLayerContext): PixiLayer {
  throw new Error("not implemented: createTerrainLayer");
}
