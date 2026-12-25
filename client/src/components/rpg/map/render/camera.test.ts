import { describe, expect, it } from "vitest";
import {
  DEFAULT_VIEWPORT,
  backingSize,
  centerOnToken,
  fitCamera,
  resolveSize,
  screenToCell,
  worldToScreen,
  zoomAt,
} from "./camera";
import type { MapCamera } from "./types";

const initial: MapCamera = { panX: 0, panY: 0, zoom: 1 };
const viewport = { width: 640, height: 360 };

describe("R-MAP-04 camera", () => {
  it("R-MAP-04 E1 fits a 2x1 map at the zoom cap and centres it", () => {
    expect(fitCamera({ width: 2, height: 1 }, viewport)).toEqual({ panX: 160, panY: 100, zoom: 4 });
  });

  it("R-MAP-04 E2 wheel up at the pointer zooms by 1.1 and keeps the point under it", () => {
    const pointer = { x: 120, y: 80 };
    const cellBefore = screenToCellExact(initial, pointer);
    const next = zoomAt(initial, initial.zoom * 1.1, pointer);
    expect(next.zoom).toBeCloseTo(1.1, 10);
    const screenAfter = worldToScreen(next, cellBefore);
    expect(screenAfter.x).toBeCloseTo(pointer.x, 10);
    expect(screenAfter.y).toBeCloseTo(pointer.y, 10);
  });

  it("R-MAP-04 E3 clamps zoom to 0.05 and 4", () => {
    const anchor = { x: 0, y: 0 };
    expect(zoomAt(initial, 10, anchor).zoom).toBe(4);
    expect(zoomAt(initial, 0.01, anchor).zoom).toBe(0.05);
  });

  it("R-MAP-04 E4 maps a pointer to a cell when pan is negative", () => {
    const camera: MapCamera = { panX: -100, panY: -50, zoom: 1 };
    expect(screenToCell(camera, { x: 0, y: 0 })).toEqual({ x: 2, y: 1 });
  });

  it("R-MAP-04 E5 centres a 2x2 token without changing zoom", () => {
    const token = { x: 3, y: 4, width: 2, height: 2 };
    expect(centerOnToken(initial, token, viewport)).toEqual({ panX: 160, panY: -20, zoom: 1 });
  });
});

describe("R-MAP-11 size", () => {
  it("R-MAP-11 E1 backs a 640x360 Pixi canvas at ratio 3 with 1280x720 pixels", () => {
    expect(backingSize({ width: 640, height: 360, devicePixelRatio: 3 }, "pixi")).toEqual({
      width: 1280,
      height: 720,
      ratio: 2,
    });
  });

  it("R-MAP-11 E2 ignores a hidden canvas and an unchanged size, so no resize is needed", () => {
    const previous = { width: 640, height: 360, devicePixelRatio: 1 };
    expect(resolveSize({ width: 0, height: 0, devicePixelRatio: 1 }, previous)).toBe(previous);
    expect(resolveSize({ width: 640, height: 360, devicePixelRatio: 1 }, previous)).toBe(previous);
  });

  it("R-MAP-11 E3 does not cap the 2D ratio above 2", () => {
    expect(backingSize({ width: 640, height: 360, devicePixelRatio: 3 }, "canvas2d")).toEqual({
      width: 1920,
      height: 1080,
      ratio: 3,
    });
  });

  it("R-MAP-11 E4 treats a ratio below 1 as 1", () => {
    expect(backingSize({ width: 640, height: 360, devicePixelRatio: 0.5 }, "pixi").ratio).toBe(1);
    expect(backingSize({ width: 640, height: 360, devicePixelRatio: 0.5 }, "canvas2d").ratio).toBe(1);
  });

  it("R-MAP-11 E5 keeps the last non-zero size when a side measures 0", () => {
    const previous = { width: 800, height: 450, devicePixelRatio: 2 };
    expect(resolveSize({ width: 0, height: 360, devicePixelRatio: 2 }, previous)).toBe(previous);
  });

  it("R-MAP-11 E6 uses 640x360 before any non-zero size is measured", () => {
    expect(DEFAULT_VIEWPORT).toEqual({ width: 640, height: 360 });
    expect(resolveSize({ width: 0, height: 0, devicePixelRatio: 1 }, null)).toEqual({
      width: 640,
      height: 360,
      devicePixelRatio: 1,
    });
  });

  it("R-MAP-11 E7 returns a new size when the measured size changes", () => {
    const previous = { width: 640, height: 360, devicePixelRatio: 1 };
    const next = resolveSize({ width: 800, height: 450, devicePixelRatio: 1 }, previous);
    expect(next).toEqual({ width: 800, height: 450, devicePixelRatio: 1 });
    expect(next).not.toBe(previous);
  });
});

/** Inverse of `worldToScreen` without the floor, so a fractional anchor cell is exact. */
function screenToCellExact(camera: MapCamera, screen: { x: number; y: number }) {
  return { x: (screen.x - camera.panX) / (40 * camera.zoom), y: (screen.y - camera.panY) / (40 * camera.zoom) };
}
