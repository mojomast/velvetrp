import type { TacticalMapPoint } from "../models";
import type { MapCamera, MapSize, RendererKind } from "./types";

/** CSS pixels per cell at zoom 1. Also the cell size in Pixi world units. */
export const CELL_SIZE = 40;
export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 4;
/** Total (both sides together) margin left by `fitCamera`, in CSS pixels. */
export const FIT_MARGIN = 32;
/** Used until the canvas first reports a non-zero client size. */
export const DEFAULT_VIEWPORT: Extent = { width: 640, height: 360 };

export interface Extent {
  readonly width: number;
  readonly height: number;
}
/** A footprint in cells; every `FrameToken` satisfies it. */
export interface CellRect extends Extent {
  readonly x: number;
  readonly y: number;
}
/** Integer canvas backing-store size, and the ratio that produced it. */
export interface BackingSize extends Extent {
  readonly ratio: number;
}

/** Maps a (possibly fractional) cell coordinate to canvas-relative CSS pixels: pan + cell * 40 * zoom. */
export function worldToScreen(_camera: MapCamera, _cell: TacticalMapPoint): TacticalMapPoint {
  throw new Error("not implemented: worldToScreen");
}

/** Maps canvas-relative CSS pixels to the containing cell (floored). Not bounded to the map; the caller clamps. */
export function screenToCell(_camera: MapCamera, _screen: TacticalMapPoint): TacticalMapPoint {
  throw new Error("not implemented: screenToCell");
}

/**
 * Sets an absolute zoom, clamped to MIN_ZOOM..MAX_ZOOM, keeping the map point under `anchor` still.
 * `anchor` is in canvas-relative CSS pixels: the pointer for the wheel, the viewport centre for buttons and keys.
 */
export function zoomAt(_camera: MapCamera, _zoom: number, _anchor: TacticalMapPoint): MapCamera {
  throw new Error("not implemented: zoomAt");
}

/** Centres the whole map (size in cells). As today, only MAX_ZOOM applies: a huge map may fit below MIN_ZOOM. */
export function fitCamera(_map: Extent, _viewport: Extent): MapCamera {
  throw new Error("not implemented: fitCamera");
}

/** Pans so the footprint's centre is at the viewport's centre. Zoom is unchanged. */
export function centerOnToken(_camera: MapCamera, _token: CellRect, _viewport: Extent): MapCamera {
  throw new Error("not implemented: centerOnToken");
}

/** Rounded CSS size * ratio. The ratio is clamped to 1..2 for "pixi", and only to at least 1 for "canvas2d". */
export function backingSize(_size: MapSize, _kind: RendererKind): BackingSize {
  throw new Error("not implemented: backingSize");
}

/**
 * Chooses the size to render at from the canvas's measured client size.
 * If either measured side is 0 (hidden tab), returns `previous`, or DEFAULT_VIEWPORT at the measured ratio if null.
 * Returns the same `previous` object when nothing changed, so callers can skip `setSize` by identity.
 */
export function resolveSize(_measured: MapSize, _previous: MapSize | null): MapSize {
  throw new Error("not implemented: resolveSize");
}
