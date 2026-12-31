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
  // Bright rings cover dark terrain and the black casing covers the rest; a dimmer red leaves mid tones at under 3:1.
  tokenRing: { friendly: "#5cbcf7", neutral: "#e0b04f", hostile: "#ff857d" },
  tokenCasing: "#000000",
  tokenShadow: { color: "#000000", alpha: 0.4 },
  controlledRing: "#fff2ad",
  tokenRingWidth: 3,
  monogram: "#ffffff",
  label: "#ffffff",
  labelCasing: "#11151a",
  cursor: "#ffffff",
  cursorCasing: "#11151a",
};

const TERRAIN_AT_NIGHT: MapPalette["terrain"] = {
  unknown: { base: "#191b21", shade: "#13151a", highlight: "#272a32" },
  floor: { base: "#6b6459", shade: "#565046", highlight: "#7b7366" },
  wall: { base: "#343842", shade: "#252830", highlight: "#4a4f5b" },
  door: { base: "#66472f", shade: "#4a3321", highlight: "#7f5b3d" },
  water: { base: "#24506b", shade: "#1a3d54", highlight: "#3d708b" },
  rubble: { base: "#534d46", shade: "#3d3833", highlight: "#696259" },
  sand: { base: "#7d6d4c", shade: "#67593c", highlight: "#8f7f5e" },
  grass: { base: "#435a3a", shade: "#32452b", highlight: "#57704b" },
  stone: { base: "#5b5b5c", shade: "#464647", highlight: "#6e6e6f" },
};

/** theme.test.ts holds the contrast ratios that any change to these values must keep. */
export const MAP_PALETTES: Readonly<Record<MapTheme, MapPalette>> = {
  default: DEFAULT_PALETTE,
  // The same map by lamplight, for a dark page: every ground lies lower, what glows is a little stronger.
  night: {
    ...DEFAULT_PALETTE,
    explored: "#1f2229",
    exploredHatch: { color: "#7d8592", alpha: 0.16 },
    terrain: TERRAIN_AT_NIGHT,
    wallLitEdge: { color: "#7e8593", alpha: 0.7 },
    grid: { color: "#ffffff", alpha: 0.1 },
    glow: { color: "#ffc877", alpha: 0.16, edgeDim: 0.12 },
    // Fainter ground and brighter lines: on dark ground the black casing no longer helps them.
    reachableFill: { color: "#53c987", alpha: 0.16 },
    reachableOutline: "#6fdc9f",
    tokenRing: { friendly: "#74c6f9", neutral: "#e6bb61", hostile: "#ff9a93" },
    path: "#edbd72",
  },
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
    tokenRingWidth: 5,
    labelCasing: "#000000",
    cursorCasing: "#000000",
  },
};

function channels(color: HexColor): [number, number, number] {
  const value = Number.parseInt(color.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/** WCAG 2 relative luminance, 0..1. */
export function relativeLuminance(color: HexColor): number {
  const [red, green, blue] = channels(color).map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** WCAG 2 contrast ratio, 1..21, independent of argument order. */
export function contrastRatio(first: HexColor, second: HexColor): number {
  const a = relativeLuminance(first);
  const b = relativeLuminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** The opaque colour seen when `paint` is drawn over `backdrop`. */
export function compositeOver(paint: MapPaint, backdrop: HexColor): HexColor {
  const alpha = Math.max(0, Math.min(1, paint.alpha));
  const under = channels(backdrop);
  const mixed = channels(paint.color).map((channel, index) =>
    Math.round(channel * alpha + under[index]! * (1 - alpha))
      .toString(16)
      .padStart(2, "0"),
  );
  return `#${mixed.join("")}`;
}
