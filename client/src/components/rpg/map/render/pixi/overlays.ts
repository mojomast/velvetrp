import { Container, Graphics } from "pixi.js";
import type { TacticalMapPoint } from "../../models";
import { CELL_SIZE } from "../camera";
import { MAP_PALETTES, type MapPalette } from "../theme";
import type { FrameCell, FrameReachable, MapFrame } from "../types";
import {
  cssPxToWorld,
  GRID_MIN_CELL_PX,
  LINE_PX,
  type LayerUpdate,
  type PixiLayer,
  type PixiLayerContext,
} from "./layer";

/*
 * One factory per LAYER_ORDER entry, because tokens sit between the path and the cursor.
 * Each redraws its lines when the zoom changes, using `cssPxToWorld(LINE_PX.*, zoom)`.
 */

/** Dark (or contrast-black) rim on each side of an overlay line, in CSS pixels. */
const CASING_PX = 1.5;

/** A line in world units: [x1, y1, x2, y2]. */
export type Segment = readonly [number, number, number, number];

/** The four sides of a cell with their mask bits (N=1, E=2, S=4, W=8). */
function cellSides(x: number, y: number): [number, Segment][] {
  const left = x * CELL_SIZE;
  const top = y * CELL_SIZE;
  const right = left + CELL_SIZE;
  const bottom = top + CELL_SIZE;
  return [
    [1, [left, top, right, top]],
    [2, [right, top, right, bottom]],
    [4, [left, bottom, right, bottom]],
    [8, [left, top, left, bottom]],
  ];
}

/** Each side of each listed cell, once. */
export function gridSegments(cells: readonly Pick<FrameCell, "x" | "y">[]): Segment[] {
  const sides = new Map<string, Segment>();
  for (const cell of cells) {
    for (const [, segment] of cellSides(cell.x, cell.y)) sides.set(segment.join(), segment);
  }
  return [...sides.values()];
}

/** Only the sides named by each cell's outline mask. */
export function outlineSegments(cells: readonly FrameReachable[]): Segment[] {
  return cells.flatMap((cell) =>
    cellSides(cell.x, cell.y)
      .filter(([bit]) => (cell.outline & bit) !== 0)
      .map(([, segment]) => segment),
  );
}

/** World points through the centre of the footprint at each step; one cell when there is no controlled token. */
export function pathCentres(
  path: readonly TacticalMapPoint[],
  footprint: { readonly width: number; readonly height: number } = { width: 1, height: 1 },
): TacticalMapPoint[] {
  return path.map((point) => ({
    x: (point.x + footprint.width / 2) * CELL_SIZE,
    y: (point.y + footprint.height / 2) * CELL_SIZE,
  }));
}

/**
 * Four separate L-shaped corners as [x1, y1, x2, y2, x3, y3]. Inside the cell when there is room; on small cells
 * they move outwards so that the destination ring of the path shows between them.
 */
export function cursorCorners(cell: TacticalMapPoint, zoom: number): number[][] {
  // In CSS pixels. Below 16px cells the bracket stops shrinking, to stay findable.
  const cellPx = Math.max(16, CELL_SIZE * zoom);
  const edge = LINE_PX.cursor / 2 + CASING_PX;
  const ringEdge = Math.min(9, cellPx * 0.4) + 1.5;
  const halfPx = Math.max(cellPx / 2 - edge, ringEdge + edge);
  const half = cssPxToWorld(halfPx, zoom);
  // Short enough to leave a gap between neighbouring corners after their square caps.
  const arm = cssPxToWorld(Math.min(cellPx * 0.28, halfPx - 2 * edge), zoom);
  const cx = (cell.x + 0.5) * CELL_SIZE;
  const cy = (cell.y + 0.5) * CELL_SIZE;
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([sx, sy]) => {
    const x = cx + sx! * half;
    const y = cy + sy! * half;
    return [x, y - sy! * arm, x, y, x - sx! * arm, y];
  });
}

/** Shared lifecycle: `draw` runs only when `key` changes, or after a theme change. */
function overlayLayer(
  context: PixiLayerContext,
  name: string,
  key: (input: LayerUpdate) => readonly unknown[],
  draw: (graphics: Graphics, input: LayerUpdate, palette: MapPalette) => void,
): PixiLayer {
  const root = new Container({ label: name });
  const graphics = root.addChild(new Graphics());
  let palette = MAP_PALETTES[context.theme];
  let drawn: readonly unknown[] | null = null;
  return {
    root,
    update(input) {
      const next = key(input);
      if (drawn && next.every((value, index) => value === drawn![index])) return;
      drawn = next;
      graphics.clear();
      draw(graphics, input, palette);
    },
    setTheme(theme) {
      palette = MAP_PALETTES[theme];
      drawn = null;
    },
    destroy() {
      root.destroy({ children: true });
    },
  };
}

const byFrameAndZoom = (input: LayerUpdate): readonly [MapFrame, number] => [input.frame, input.zoom];

function addSegments(graphics: Graphics, segments: readonly Segment[]): Graphics {
  for (const [x1, y1, x2, y2] of segments) graphics.moveTo(x1, y1).lineTo(x2, y2);
  return graphics;
}

/** Lines around listed cells only (visible and explored). A shared side is drawn once, so opacity does not double. */
export function createGridLayer(context: PixiLayerContext): PixiLayer {
  return overlayLayer(context, "grid", byFrameAndZoom, (graphics, { frame, zoom }, palette) => {
    if (CELL_SIZE * zoom < GRID_MIN_CELL_PX || frame.cells.length === 0) return;
    addSegments(graphics, gridSegments(frame.cells)).stroke({
      ...palette.grid,
      width: cssPxToWorld(LINE_PX.grid, zoom),
    });
  });
}

export function createReachableLayer(context: PixiLayerContext): PixiLayer {
  return overlayLayer(context, "reachable", byFrameAndZoom, (graphics, { frame, zoom }, palette) => {
    if (frame.reachable.length === 0) return;
    for (const cell of frame.reachable) graphics.rect(cell.x * CELL_SIZE, cell.y * CELL_SIZE, CELL_SIZE, CELL_SIZE);
    graphics.fill(palette.reachableFill);
    const segments = outlineSegments(frame.reachable);
    if (segments.length === 0) return;
    // All casing first, so one side's casing never cuts across another side's line at a corner.
    addSegments(graphics, segments).stroke({
      color: palette.reachableCasing,
      width: cssPxToWorld(LINE_PX.reachable + CASING_PX * 2, zoom),
      cap: "square",
    });
    addSegments(graphics, segments).stroke({
      color: palette.reachableOutline,
      width: cssPxToWorld(LINE_PX.reachable, zoom),
      cap: "square",
    });
  });
}

/** Points are offset by half the controlled token's footprint, or half a cell when there is no controlled token. */
export function createPathLayer(context: PixiLayerContext): PixiLayer {
  return overlayLayer(context, "path", byFrameAndZoom, (graphics, { frame, zoom }, palette) => {
    if (frame.path.length < 2) return;
    const points = pathCentres(
      frame.path,
      frame.tokens.find((token) => token.controlled),
    );
    const px = (value: number) => cssPxToWorld(value, zoom);
    const last = points[points.length - 1]!;
    const interior = points.slice(1, -1);
    // Constant on screen, but never wider than the destination cell when zoomed far out.
    const ring = Math.min(px(9), CELL_SIZE * 0.4);
    const dot = Math.min(px(4), CELL_SIZE * 0.2);
    // The line stops at the ring, so the destination stays open.
    const before = points[points.length - 2]!;
    const length = Math.hypot(last.x - before.x, last.y - before.y);
    const trim = length > 0 ? Math.min(ring / length, 1) : 0;
    const line = [
      ...points.slice(0, -1),
      { x: last.x - (last.x - before.x) * trim, y: last.y - (last.y - before.y) * trim },
    ].flatMap((point) => [point.x, point.y]);
    const stroke = (color: string, width: number) =>
      graphics.poly(line, false).stroke({ color, width: px(width), cap: "round", join: "round" });

    stroke(palette.pathCasing, LINE_PX.path + CASING_PX * 2);
    for (const point of interior) graphics.circle(point.x, point.y, dot + px(CASING_PX)).fill(palette.pathCasing);
    graphics.circle(last.x, last.y, ring).stroke({ color: palette.pathCasing, width: px(3 + CASING_PX * 2) });
    stroke(palette.path, LINE_PX.path);
    for (const point of interior) graphics.circle(point.x, point.y, dot).fill(palette.path);
    graphics.circle(last.x, last.y, ring).stroke({ color: palette.path, width: px(3) });
  });
}

/** The only layer above the tokens. */
export function createCursorLayer(context: PixiLayerContext): PixiLayer {
  return overlayLayer(
    context,
    "cursor",
    ({ cursor, zoom }) => [cursor?.x, cursor?.y, zoom],
    (graphics, { cursor, zoom }, palette) => {
      if (!cursor) return;
      const corners = cursorCorners(cursor, zoom);
      for (const [color, width] of [
        [palette.cursorCasing, LINE_PX.cursor + CASING_PX * 2],
        [palette.cursor, LINE_PX.cursor],
      ] as const) {
        for (const corner of corners) graphics.poly(corner, false);
        graphics.stroke({ color, width: cssPxToWorld(width, zoom), cap: "square", join: "miter" });
      }
    },
  );
}
