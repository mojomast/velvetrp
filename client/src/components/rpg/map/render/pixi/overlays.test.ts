import type { Graphics, Renderer } from "pixi.js";
import { describe, expect, it, vi } from "vitest";
import { LINE_PX, type LayerUpdate, type PixiLayer } from "./layer";
import type { MapFrame } from "../types";
import {
  createCursorLayer,
  createGridLayer,
  createPathLayer,
  createReachableLayer,
  cursorCorners,
  gridSegments,
  outlineSegments,
  pathCentres,
} from "./overlays";

const context = { renderer: {} as Renderer, theme: "default" as const };
const frame = (overrides: Partial<MapFrame> = {}): MapFrame => ({
  mapId: "m",
  width: 10,
  height: 10,
  cells: [],
  tokens: [],
  reachable: [],
  path: [],
  ...overrides,
});
const input = (value: MapFrame, overrides: Partial<LayerUpdate> = {}): LayerUpdate => ({
  frame: value,
  zoom: 1,
  pixelRatio: 1,
  cursor: null,
  poses: new Map(),
  ...overrides,
});
const graphics = (layer: PixiLayer) => layer.root.children[0] as Graphics;
const strokeWidths = (layer: PixiLayer) =>
  graphics(layer).context.instructions.flatMap((instruction) =>
    instruction.action === "stroke" ? [(instruction.data.style as { width: number }).width] : [],
  );

describe("overlay geometry", () => {
  it("R-MAP-08 E1 two adjacent reachable cells give 6 outline sides", () => {
    expect(
      outlineSegments([
        { x: 0, y: 0, outline: 1 | 4 | 8 },
        { x: 1, y: 0, outline: 1 | 2 | 4 },
      ]),
    ).toHaveLength(6);
  });

  it("R-MAP-08 a shared grid side appears once", () => {
    expect(
      gridSegments([
        { x: 0, y: 0 },
        { x: 1, y: 0 },
      ]),
    ).toHaveLength(7);
  });

  it.each([
    [1, 1, 60, 100],
    [2, 2, 80, 120],
    [1, 2, 60, 120],
  ])("R-MAP-08 path centres use the %ix%i footprint", (width, height, x, y) => {
    expect(pathCentres([{ x: 1, y: 2 }], { width, height })).toEqual([{ x, y }]);
  });

  it("R-MAP-08 cursor corners stay inside the cell", () => {
    const corners = cursorCorners({ x: 1, y: 1 }, 1);
    expect(corners).toHaveLength(4);
    for (const value of corners.flat()) {
      expect(value).toBeGreaterThan(40);
      expect(value).toBeLessThan(80);
    }
  });
});

describe("overlay layers", () => {
  it("R-MAP-08 E2 a 1-point path draws no line", () => {
    const layer = createPathLayer(context);
    layer.update(input(frame({ path: [{ x: 1, y: 1 }] })));
    expect(graphics(layer).context.instructions).toHaveLength(0);
    layer.update(
      input(
        frame({
          path: [
            { x: 1, y: 1 },
            { x: 2, y: 1 },
          ],
        }),
      ),
    );
    expect(strokeWidths(layer)).toContain(LINE_PX.path);
    layer.destroy();
  });

  it.each([0.5, 1, 4])("R-MAP-08 line widths are CSS pixels at zoom %f", (zoom) => {
    const value = frame({
      cells: [{ x: 0, y: 0, terrain: "floor", visibility: "visible", variant: 0, fogEdges: 0, wallEdges: 0 }],
      reachable: [{ x: 0, y: 0, outline: 15 }],
    });
    const layers = [createGridLayer(context), createReachableLayer(context), createCursorLayer(context)];
    for (const layer of layers) layer.update(input(value, { zoom, cursor: { x: 0, y: 0 } }));
    const [grid, reachable, cursor] = layers.map((layer) => strokeWidths(layer).map((width) => width * zoom));
    expect(grid).toEqual([LINE_PX.grid]);
    expect(reachable!.at(-1)).toBeCloseTo(LINE_PX.reachable);
    expect(cursor!.at(-1)).toBeCloseTo(LINE_PX.cursor);
  });

  it("R-MAP-08 grid is hidden below 12 pixel cells", () => {
    const layer = createGridLayer(context);
    const value = frame({
      cells: [{ x: 0, y: 0, terrain: "floor", visibility: "visible", variant: 0, fogEdges: 0, wallEdges: 0 }],
    });
    layer.update(input(value, { zoom: 0.29 }));
    expect(graphics(layer).context.instructions).toHaveLength(0);
    layer.update(input(value, { zoom: 0.3 }));
    expect(strokeWidths(layer)).toHaveLength(1);
  });

  it("R-MAP-10 redraws only when its inputs or the theme change", () => {
    const layer = createCursorLayer(context);
    const clear = vi.spyOn(graphics(layer), "clear");
    const value = frame();
    layer.update(input(value, { cursor: { x: 1, y: 1 } }));
    layer.update(input(value, { cursor: { x: 1, y: 1 } }));
    expect(clear).toHaveBeenCalledTimes(1);
    layer.setTheme("contrast");
    layer.update(input(value, { cursor: { x: 1, y: 1 } }));
    layer.update(input(value));
    expect(clear).toHaveBeenCalledTimes(3);
    expect(graphics(layer).context.instructions).toHaveLength(0);
    layer.destroy();
  });
});
