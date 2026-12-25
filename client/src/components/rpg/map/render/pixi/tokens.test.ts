import { type Container, Graphics, type Renderer, Text } from "pixi.js";
import { describe, expect, it } from "vitest";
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
const makeLayer = () => createTokenLayer({ renderer: {} as Renderer, theme: "default" });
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
