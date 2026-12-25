import type { MapRenderer, MapRendererOptions } from "../types";
import { createFogLayer } from "./fog";
import type { LayerName, PixiLayerFactory } from "./layer";
import { createCursorLayer, createGridLayer, createPathLayer, createReachableLayer } from "./overlays";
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

/** Load this module only through a dynamic `import()`, so Pixi stays out of the main bundle. */
export async function createPixiRenderer(_options: MapRendererOptions): Promise<MapRenderer> {
  throw new Error("not implemented: createPixiRenderer");
}
