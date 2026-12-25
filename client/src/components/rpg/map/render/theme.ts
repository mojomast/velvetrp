import type { Disposition, MapTheme, Terrain } from "./types";

/** Always "#rrggbb", so Pixi, canvas 2D and the contrast helpers all accept it. Opacity is carried separately. */
export type HexColor = `#${string}`;

export interface MapPaint {
  readonly color: HexColor;
  /** 0..1 */
  readonly alpha: number;
}
export interface TerrainPaint {
  readonly base: HexColor;
  /** Darker and lighter marks of the procedural texture. */
  readonly shade: HexColor;
  readonly highlight: HexColor;
}

export interface MapPalette {
  /** Absent cells and everything outside the map. */
  readonly background: HexColor;
  /** Explored cells: one opaque neutral tone, whatever the terrain. */
  readonly explored: HexColor;
  readonly exploredHatch: MapPaint;
  readonly terrain: Readonly<Record<Terrain, TerrainPaint>>;
  readonly wallLitEdge: MapPaint;
  readonly wallShadow: MapPaint;
  readonly grid: MapPaint;
  /** Peak darkening at a visible cell's fogged side. Null: no soft edge. */
  readonly fogEdge: MapPaint | null;
  /** Decorative; `edgeDim` is the brightness lost at the radius. Null: no glow. */
  readonly glow: { readonly color: HexColor; readonly alpha: number; readonly edgeDim: number } | null;
  readonly reachableFill: MapPaint;
  readonly reachableOutline: HexColor;
  readonly reachableCasing: HexColor;
  readonly path: HexColor;
  readonly pathCasing: HexColor;
  readonly tokenDisc: HexColor;
  readonly tokenRing: Readonly<Record<Disposition, HexColor>>;
  /** Separates the disc and rings from any terrain. */
  readonly tokenCasing: HexColor;
  readonly tokenShadow: MapPaint;
  readonly controlledRing: HexColor;
  /** Disposition and controlled ring thickness, in world units (CSS pixels at zoom 1). */
  readonly tokenRingWidth: number;
  /** Drawn on `tokenDisc`. */
  readonly monogram: HexColor;
  /** Drawn on a `labelCasing` plate or outline. */
  readonly label: HexColor;
  readonly labelCasing: HexColor;
  readonly cursor: HexColor;
  readonly cursorCasing: HexColor;
}

const TERRAIN: MapPalette["terrain"] = {
  unknown: { base: "#20242a", shade: "#181b20", highlight: "#343a43" },
  floor: { base: "#a8997f", shade: "#8b7d66", highlight: "#bbad94" },
  wall: { base: "#4a4f59", shade: "#343841", highlight: "#666c78" },
  door: { base: "#7d5636", shade: "#5c3d25", highlight: "#9a6f4a" },
  water: { base: "#2f6b8c", shade: "#235470", highlight: "#5590ad" },
  rubble: { base: "#776d5f", shade: "#584f44", highlight: "#93897a" },
  sand: { base: "#c2a66a", shade: "#a28850", highlight: "#d5bd88" },
  grass: { base: "#5f8249", shade: "#486637", highlight: "#7b9e63" },
  stone: { base: "#85837d", shade: "#67655f", highlight: "#9e9c96" },
};

const DEFAULT_PALETTE: MapPalette = {
  background: "#11151a",
  explored: "#292d34",
  exploredHatch: { color: "#8c94a0", alpha: 0.18 },
  terrain: TERRAIN,
  wallLitEdge: { color: "#9aa1ae", alpha: 0.8 },
  wallShadow: { color: "#000000", alpha: 0.35 },
  grid: { color: "#ffffff", alpha: 0.14 },
  fogEdge: { color: "#000000", alpha: 0.15 },
  glow: { color: "#ffc877", alpha: 0.1, edgeDim: 0.12 },
  reachableFill: { color: "#53c987", alpha: 0.22 },
  reachableOutline: "#53c987",
  reachableCasing: "#11151a",
  path: "#f6d365",
  pathCasing: "#11151a",
  tokenDisc: "#1c2129",
  tokenRing: { friendly: "#4db2f0", neutral: "#e0b04f", hostile: "#e05a55" },
  tokenCasing: "#11151a",
  tokenShadow: { color: "#000000", alpha: 0.4 },
  controlledRing: "#fff2ad",
  tokenRingWidth: 3,
  monogram: "#ffffff",
  label: "#ffffff",
  labelCasing: "#11151a",
  cursor: "#ffffff",
  cursorCasing: "#11151a",
};

/** Starting values. T4 may tune them while keeping the contrast ratios in both themes. */
export const MAP_PALETTES: Readonly<Record<MapTheme, MapPalette>> = {
  default: DEFAULT_PALETTE,
  contrast: {
    ...DEFAULT_PALETTE,
    background: "#000000",
    exploredHatch: { color: "#ffffff", alpha: 0.35 },
    grid: { color: "#ffffff", alpha: 0.4 },
    fogEdge: null,
    glow: null,
    reachableCasing: "#000000",
    pathCasing: "#000000",
    tokenDisc: "#000000",
    tokenCasing: "#000000",
    tokenRingWidth: 5,
    labelCasing: "#000000",
    cursorCasing: "#000000",
  },
};

/** WCAG 2 relative luminance, 0..1. */
export function relativeLuminance(_color: HexColor): number {
  throw new Error("not implemented: relativeLuminance");
}

/** WCAG 2 contrast ratio, 1..21, independent of argument order. */
export function contrastRatio(_first: HexColor, _second: HexColor): number {
  throw new Error("not implemented: contrastRatio");
}

/** The opaque colour seen when `paint` is drawn over `backdrop`. */
export function compositeOver(_paint: MapPaint, _backdrop: HexColor): HexColor {
  throw new Error("not implemented: compositeOver");
}
