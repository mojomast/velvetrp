import { CanvasTextMetrics, type Container, Graphics, type Renderer, Text, type TextStyle } from "pixi.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAP_PALETTES } from "../theme";
import type { Disposition, FrameToken, MapFrame, TokenPose } from "../types";
import type { LayerUpdate } from "./layer";
import {
  createTokenLayer,
  monogramFontSize,
  ringShape,
  textZoomStep,
  tokenCentre,
  tokenDiameter,
  truncateLabel,
} from "./tokens";

const token = (tokenId: string, overrides: Partial<FrameToken> = {}): FrameToken => ({
  tokenId,
  label: "Visible Hero",
  monogram: "VH",
  x: 1,
  y: 2,
  width: 1,
  height: 1,
  disposition: "friendly",
  controlled: false,
  ...overrides,
});
const frame = (tokens: FrameToken[]): MapFrame => ({
  mapId: "m",
  width: 10,
  height: 10,
  cells: [],
  tokens,
  reachable: [],
  path: [],
});
const input = (value: MapFrame, overrides: Partial<LayerUpdate> = {}): LayerUpdate => ({
  frame: value,
  zoom: 1,
  pixelRatio: 2,
  cursor: null,
  poses: new Map<string, TokenPose>(),
  ...overrides,
});
// jsdom has no 2D canvas. A wide bold face, so that a fit which holds here holds for real fonts.
const WIDE_EM = 0.9;
beforeEach(() => {
  vi.spyOn(CanvasTextMetrics, "measureText").mockImplementation((text?: string, style?: TextStyle) => {
    const size = style!.fontSize;
    return { width: Array.from(text!).length * WIDE_EM * size, height: size * 1.2 } as CanvasTextMetrics;
  });
});
const makeLayer = (theme: "default" | "contrast" = "default") => createTokenLayer({ renderer: {} as Renderer, theme });
const nodes = (root: Container) => root.children.filter((child) => child.label !== null) as Container[];
const parts = (node: Container) => node.children[0]!.children;
const texts = (node: Container) => parts(node).filter((child): child is Text => child instanceof Text);

describe("token geometry", () => {
  it.each([
    [1, 1, 33.6, 20, 20],
    [2, 2, 67.2, 40, 40],
    [1, 2, 33.6, 20, 40],
  ])("R-MAP-07 E2 %ix%i footprint", (width, height, diameter, x, y) => {
    expect(tokenDiameter({ width, height })).toBeCloseTo(diameter);
    expect(tokenCentre({ width, height })).toEqual({ x, y });
  });

  it("R-MAP-07 label is cut to 14 characters counting the ellipsis", () => {
    expect(truncateLabel("Fourteen chars")).toBe("Fourteen chars");
    expect(truncateLabel("Fifteen chars!!")).toBe("Fifteen chars…");
    expect(Array.from(truncateLabel("🐉".repeat(20)))).toHaveLength(14);
  });

  it.each<[Disposition, number, number]>([
    ["friendly", 0, 0],
    ["neutral", 8, 0],
    ["hostile", 0, 4],
  ])("R-MAP-07 %s ring shape", (disposition, dashes, notches) => {
    expect(ringShape(disposition)).toEqual({ dashes, notches });
  });

  it("R-MAP-07 monogram fits inside the thicker contrast ring", () => {
    expect(monogramFontSize(33.6, 5, 3)).toBeLessThan(monogramFontSize(33.6, 3, 3));
  });

  it("R-MAP-07 text is re-rasterised only at zoom steps", () => {
    expect(textZoomStep(1.05)).toBe(textZoomStep(1.4));
    expect(textZoomStep(0.05)).toBe(0.25);
    expect(textZoomStep(4)).toBe(4);
    for (const zoom of [0.3, 1, 1.3, 2.9]) expect(textZoomStep(zoom)).toBeGreaterThanOrEqual(zoom);
  });
});

describe("token layer", () => {
  it("R-MAP-07 label shows from zoom 1.25 at a constant screen size", () => {
    const layer = makeLayer();
    const value = frame([token("a", { label: "A very long hero name" })]);
    layer.update(input(value, { zoom: 1.24 }));
    const [monogram, label] = texts(nodes(layer.root)[0]!);
    expect(monogram!.text).toBe("VH");
    expect(label!.visible).toBe(false);
    layer.update(input(value, { zoom: 1.25 }));
    expect(label!.visible).toBe(true);
    expect(label!.text).toBe("A very long h…");
    expect(label!.scale.x).toBeCloseTo(0.8);
    expect(label!.resolution).toBe(2);
    expect(monogram!.resolution).toBeCloseTo(2 * Math.SQRT2);
    layer.destroy();
  });

  it("R-MAP-07 follows frame order for every disposition and footprint", () => {
    const layer = makeLayer();
    layer.update(
      input(
        frame([
          token("big", { width: 2, height: 2, disposition: "hostile" }),
          token("tall", { height: 2, disposition: "neutral" }),
          token("me", { controlled: true }),
        ]),
      ),
    );
    expect(nodes(layer.root).map((node) => node.label)).toEqual(["big", "tall", "me"]);
    expect(nodes(layer.root).every((node) => parts(node)[0] instanceof Graphics)).toBe(true);
    expect(nodes(layer.root)[0]!.children[0]!.position).toMatchObject({ x: 40, y: 40 });
    layer.destroy();
  });

  it("R-MAP-09 applies poses without rebuilding, then rests the token", () => {
    const layer = makeLayer();
    const value = frame([token("a")]);
    layer.update(input(value));
    const node = nodes(layer.root)[0]!;
    layer.update(input(value, { poses: new Map([["a", { x: 1.5, y: 2, alpha: 0.5, done: false }]]) }));
    expect(nodes(layer.root)[0]).toBe(node);
    expect(node.position).toMatchObject({ x: 60, y: 80 });
    expect(node.alpha).toBe(0.5);
    layer.update(input(value));
    expect(node.position).toMatchObject({ x: 40, y: 80 });
    expect(node.alpha).toBe(1);
    layer.destroy();
  });

  it("R-MAP-01 E2 a token missing from the new frame is gone in the same update", () => {
    const layer = makeLayer();
    layer.update(input(frame([token("hero"), token("gob")])));
    const gob = nodes(layer.root)[1]!;
    layer.update(input(frame([token("hero")])));
    expect(nodes(layer.root).map((node) => node.label)).toEqual(["hero"]);
    expect(gob.destroyed).toBe(true);
    layer.destroy();
  });

  it("R-MAP-07 rebuilds after a theme change with the same frame", () => {
    const layer = makeLayer();
    const value = frame([token("a")]);
    layer.update(input(value));
    const before = nodes(layer.root)[0]!;
    layer.setTheme("contrast");
    layer.update(input(value));
    expect(nodes(layer.root)[0]).not.toBe(before);
    layer.destroy();
    expect(layer.root.destroyed).toBe(true);
  });
});

describe("token layer review fixes", () => {
  const byId = (root: Container, id: string) => nodes(root).find((node) => node.label === id)!;
  const labelOf = (root: Container, id: string) => texts(byId(root, id))[1]!;
  /** Position in the root's draw order of whatever renders `label`: its render layer, or its own token. */
  const drawnAt = (root: Container, label: Text) =>
    root.children.indexOf((label.parentRenderLayer ?? label.parent!.parent!) as Container);

  it.each(["default", "contrast"] as const)(
    "R-MAP-07 monogram box of 1 to 3 characters stays inside the inner disc (%s)",
    (theme) => {
      for (const monogram of ["W", "WO", "OM", "G12"]) {
        const layer = makeLayer(theme);
        layer.update(input(frame([token("a", { monogram })])));
        const size = texts(nodes(layer.root)[0]!)[0]!.style.fontSize;
        const inner = tokenDiameter({ width: 1, height: 1 }) / 2 - 1.5 - MAP_PALETTES[theme].tokenRingWidth;
        // Capitals and digits are about 0.8em tall.
        const corner = Math.hypot(monogram.length * WIDE_EM * size, 0.8 * size) / 2;
        expect(corner).toBeLessThanOrEqual(inner - 0.5);
        expect(size).toBeGreaterThan(5);
        layer.destroy();
      }
    },
  );

  it("R-MAP-07 label moves above its token when below would cover another disc", () => {
    const layer = makeLayer();
    const value = frame([
      token("om", { label: "Old Merchant", x: 5, y: 1 }),
      token("ogre", { label: "Ogre", x: 4, y: 2, width: 2, height: 2 }),
    ]);
    layer.update(input(value, { zoom: 1.3 }));
    expect(labelOf(layer.root, "om").position.y).toBeLessThan(-16);
    expect(labelOf(layer.root, "ogre").position.y).toBeGreaterThan(0);
    layer.destroy();
  });

  it("R-MAP-07 label with no free side draws beneath every disc", () => {
    const layer = makeLayer();
    const value = frame([token("top", { x: 1, y: 0 }), token("mid", { x: 1, y: 1 }), token("low", { x: 1, y: 2 })]);
    layer.update(input(value, { zoom: 1.3 }));
    const label = labelOf(layer.root, "mid");
    expect(label.visible).toBe(true);
    expect(label.position.y).toBeGreaterThan(0);
    for (const node of nodes(layer.root))
      expect(drawnAt(layer.root, label)).toBeLessThan(layer.root.children.indexOf(node));
    layer.destroy();
  });

  it("R-MAP-07 the controlled token is drawn over every other token's label, also while moving", () => {
    const layer = makeLayer();
    layer.update(input(frame([token("a", { x: 3 }), token("me", { controlled: true })]), { zoom: 1.3 }));
    const me = layer.root.children.indexOf(byId(layer.root, "me"));
    expect(drawnAt(layer.root, labelOf(layer.root, "a"))).toBeLessThan(me);
    layer.destroy();
  });

  it("R-MAP-07 labels are placed again on zoom, not on a pan", () => {
    const layer = makeLayer();
    const value = frame([token("a", { x: 1, y: 1 }), token("b", { x: 1, y: 2 })]);
    layer.update(input(value, { zoom: 1.3 }));
    const calls = vi.mocked(CanvasTextMetrics.measureText).mock.calls.length;
    const label = labelOf(layer.root, "a");
    expect(label.position.y).toBeLessThan(0);
    label.position.y = 123;
    layer.update(input(value, { zoom: 1.3 }));
    expect(label.position.y).toBe(123);
    layer.update(input(value, { zoom: 2 }));
    expect(label.position.y).toBeLessThan(0);
    expect(vi.mocked(CanvasTextMetrics.measureText).mock.calls).toHaveLength(calls);
    layer.destroy();
  });

  it("R-MAP-07 the controlled ring stays at least 14px across on screen when cells are tiny", () => {
    const layer = makeLayer();
    const value = frame([token("a", { x: 3 }), token("me", { controlled: true })]);
    const widest = (id: string) =>
      Math.max(
        ...parts(byId(layer.root, id))
          .filter((child) => child instanceof Graphics)
          .map((child) => child.getLocalBounds().width),
      );
    for (const zoom of [0.12, 0.2]) {
      layer.update(input(value, { zoom }));
      expect(widest("me") * zoom).toBeGreaterThanOrEqual(14);
      expect(widest("a") * zoom).toBeLessThan(10);
    }
    layer.update(input(value, { zoom: 1 }));
    expect(widest("me")).toBeLessThan(44);
    layer.destroy();
  });
});
