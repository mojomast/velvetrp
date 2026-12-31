import { describe, expect, it } from "vitest";
import { compositeOver, contrastRatio, MAP_PALETTES, relativeLuminance, type HexColor } from "./theme";
import type { MapTheme } from "./types";

const THEMES = Object.keys(MAP_PALETTES) as MapTheme[];

/** Every colour an overlay or token can sit on: terrain and its texture marks, fog and background, plain or reachable. */
function backdrops(theme: MapTheme): [string, HexColor][] {
  const palette = MAP_PALETTES[theme];
  const plain: [string, HexColor][] = [
    ...Object.entries(palette.terrain).flatMap(([terrain, paint]) =>
      Object.entries(paint).map(([part, color]): [string, HexColor] => [`${terrain} ${part}`, color]),
    ),
    ["explored", palette.explored],
    ["background", palette.background],
  ];
  return [
    ...plain,
    ...plain.map(([name, color]): [string, HexColor] => [
      `reachable ${name}`,
      compositeOver(palette.reachableFill, color),
    ]),
  ];
}

/** Backdrops against which neither the element nor its casing reaches 3:1. */
function lost(theme: MapTheme, element: HexColor, casing: HexColor): string[] {
  return backdrops(theme)
    .filter(([, color]) => Math.max(contrastRatio(element, color), contrastRatio(casing, color)) < 3)
    .map(([name]) => name);
}

describe("contrast helpers", () => {
  it("R-MAP-07 computes WCAG luminance and contrast", () => {
    expect(relativeLuminance("#000000")).toBe(0);
    expect(relativeLuminance("#ffffff")).toBeCloseTo(1, 10);
    expect(relativeLuminance("#ff0000")).toBeCloseTo(0.2126, 4);
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 10);
    expect(contrastRatio("#ffffff", "#000000")).toBeCloseTo(21, 10);
    expect(contrastRatio("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
  });

  it("R-MAP-06 composites a translucent paint over an opaque backdrop", () => {
    expect(compositeOver({ color: "#ffffff", alpha: 0 }, "#102030")).toBe("#102030");
    expect(compositeOver({ color: "#ffffff", alpha: 1 }, "#102030")).toBe("#ffffff");
    expect(compositeOver({ color: "#000000", alpha: 0.5 }, "#ff8000")).toBe("#804000");
  });
});

describe.each(THEMES)("%s theme", (theme) => {
  const palette = MAP_PALETTES[theme];

  it("R-MAP-07 keeps every token ring or its casing at 3:1 on every terrain", () => {
    for (const ring of [...Object.values(palette.tokenRing), palette.controlledRing]) {
      expect(lost(theme, ring, palette.tokenCasing)).toEqual([]);
    }
  });

  it("R-MAP-07 keeps monograms and labels at 4.5:1", () => {
    expect(contrastRatio(palette.monogram, palette.tokenDisc)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(palette.label, palette.labelCasing)).toBeGreaterThanOrEqual(4.5);
  });

  it("R-MAP-08 keeps path, reachable outline and cursor or their casings at 3:1 on every terrain", () => {
    expect(lost(theme, palette.path, palette.pathCasing)).toEqual([]);
    expect(lost(theme, palette.reachableOutline, palette.reachableCasing)).toEqual([]);
    expect(lost(theme, palette.cursor, palette.cursorCasing)).toEqual([]);
  });

  it("R-MAP-05 gives all eight known terrains texture marks that differ from their base", () => {
    const known = Object.entries(palette.terrain).filter(([terrain]) => terrain !== "unknown");

    expect(known).toHaveLength(8);
    for (const [, paint] of known) expect(new Set([paint.base, paint.shade, paint.highlight]).size).toBe(3);
    expect(palette.grid).toMatchObject({
      color: "#ffffff",
      alpha: { default: 0.14, night: 0.1, contrast: 0.4 }[theme],
    });
  });
});

describe("theme differences", () => {
  it("R-MAP-06 removes the glow and soft edge in the contrast theme only", () => {
    expect(MAP_PALETTES.contrast).toMatchObject({ background: "#000000", glow: null, fogEdge: null });
    expect(MAP_PALETTES.default.background).toBe("#11151a");
    expect(MAP_PALETTES.default.fogEdge!.alpha).toBeLessThanOrEqual(0.15);
    expect(MAP_PALETTES.default.glow!.edgeDim).toBeLessThanOrEqual(0.12);
  });

  it("lies darker at night than by day, ground for ground", () => {
    for (const [terrain, paint] of Object.entries(MAP_PALETTES.night.terrain))
      expect(relativeLuminance(paint.base)).toBeLessThan(
        relativeLuminance(MAP_PALETTES.default.terrain[terrain as keyof typeof MAP_PALETTES.default.terrain].base),
      );
  });

  it("R-MAP-07 draws thicker rings in the contrast theme", () => {
    expect(MAP_PALETTES.contrast.tokenRingWidth).toBeGreaterThan(MAP_PALETTES.default.tokenRingWidth);
  });
});
