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
export function worldToScreen(camera: MapCamera, cell: TacticalMapPoint): TacticalMapPoint {
  // Same operand order as the canvas used before this moved here, so results match it bit for bit.
  const size = CELL_SIZE * camera.zoom;
  return { x: camera.panX + cell.x * size, y: camera.panY + cell.y * size };
}

/** Maps canvas-relative CSS pixels to the containing cell (floored). Not bounded to the map; the caller clamps. */
export function screenToCell(camera: MapCamera, screen: TacticalMapPoint): TacticalMapPoint {
  const size = CELL_SIZE * camera.zoom;
  return {
    x: Math.floor((screen.x - camera.panX) / size),
    y: Math.floor((screen.y - camera.panY) / size),
  };
}

/**
 * Sets an absolute zoom, clamped to MIN_ZOOM..MAX_ZOOM, keeping the map point under `anchor` still.
 * `anchor` is in canvas-relative CSS pixels: the pointer for the wheel, the viewport centre for buttons and keys.
 */
export function zoomAt(camera: MapCamera, zoom: number, anchor: TacticalMapPoint): MapCamera {
  const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
  return {
    panX: anchor.x - ((anchor.x - camera.panX) * nextZoom) / camera.zoom,
    panY: anchor.y - ((anchor.y - camera.panY) * nextZoom) / camera.zoom,
    zoom: nextZoom,
  };
}

/** Centres the whole map (size in cells). As today, only MAX_ZOOM applies: a huge map may fit below MIN_ZOOM. */
export function fitCamera(map: Extent, viewport: Extent): MapCamera {
  const zoom = Math.min(
    MAX_ZOOM,
    (viewport.width - FIT_MARGIN) / (map.width * CELL_SIZE),
    (viewport.height - FIT_MARGIN) / (map.height * CELL_SIZE),
  );
  return {
    panX: (viewport.width - map.width * CELL_SIZE * zoom) / 2,
    panY: (viewport.height - map.height * CELL_SIZE * zoom) / 2,
    zoom,
  };
}

/** Pans so the footprint's centre is at the viewport's centre. Zoom is unchanged. */
export function centerOnToken(camera: MapCamera, token: CellRect, viewport: Extent): MapCamera {
  const size = CELL_SIZE * camera.zoom;
  return {
    ...camera,
    panX: viewport.width / 2 - (token.x + token.width / 2) * size,
    panY: viewport.height / 2 - (token.y + token.height / 2) * size,
  };
}

/** Rounded CSS size * ratio. The ratio is clamped to 1..2 for "pixi", and only to at least 1 for "canvas2d". */
export function backingSize(size: MapSize, kind: RendererKind): BackingSize {
  // Pixi caps the ratio at 2 to bound fill cost on dense screens. The 2D fallback keeps its full ratio.
  const ratio = kind === "pixi" ? Math.min(2, Math.max(1, size.devicePixelRatio)) : Math.max(1, size.devicePixelRatio);
  return {
    width: Math.round(size.width * ratio),
    height: Math.round(size.height * ratio),
    ratio,
  };
}

/**
 * Chooses the size to render at from the canvas's measured client size.
 * If either measured side is 0 (hidden tab), returns `previous`, or DEFAULT_VIEWPORT at the measured ratio if null.
 * Returns the same `previous` object when nothing changed, so callers can skip `setSize` by identity.
 */
export function resolveSize(measured: MapSize, previous: MapSize | null): MapSize {
  // A hidden canvas measures 0; keeping the last real size avoids shrinking the map when its tab is shown again.
  if (measured.width === 0 || measured.height === 0) {
    return previous ?? { ...DEFAULT_VIEWPORT, devicePixelRatio: measured.devicePixelRatio };
  }
  if (
    previous &&
    previous.width === measured.width &&
    previous.height === measured.height &&
    previous.devicePixelRatio === measured.devicePixelRatio
  ) {
    return previous;
  }
  return { width: measured.width, height: measured.height, devicePixelRatio: measured.devicePixelRatio };
}
