import type { TacticalMapPoint, TacticalMapProjection } from "../models";

export type RendererKind = "pixi" | "canvas2d";
export type RendererState = "pending" | RendererKind;
export type MapTheme = "default" | "night" | "contrast";
export type Terrain = TacticalMapProjection["tiles"][number]["terrain"];
export type Disposition = TacticalMapProjection["tokens"][number]["disposition"];

export interface MapCamera {
  readonly panX: number;
  readonly panY: number;
  readonly zoom: number;
}
/** CSS pixels. Each renderer applies its own ratio policy. */
export interface MapSize {
  readonly width: number;
  readonly height: number;
  readonly devicePixelRatio: number;
}

/** Side masks: N=1, E=2, S=4, W=8. */
export type SideMask = number;

export interface FrameCell {
  readonly x: number;
  readonly y: number;
  readonly terrain: Terrain;
  readonly visibility: "explored" | "visible";
  readonly variant: 0 | 1 | 2 | 3;
  /** Visible cells only: sides whose neighbour is not visible. Otherwise 0. */
  readonly fogEdges: SideMask;
  /** Visible walls only: sides facing a visible non-wall. Otherwise 0. */
  readonly wallEdges: SideMask;
}
export interface FrameToken {
  readonly tokenId: string;
  readonly label: string;
  readonly monogram: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly disposition: Disposition;
  readonly controlled: boolean;
}
export interface FrameReachable {
  readonly x: number;
  readonly y: number;
  readonly outline: SideMask;
}
export interface MapFrame {
  readonly mapId: string;
  readonly width: number;
  readonly height: number;
  readonly cells: readonly FrameCell[];
  /** Already in draw order. */
  readonly tokens: readonly FrameToken[];
  readonly reachable: readonly FrameReachable[];
  /** Top-left cell of the footprint at each step. Empty when there is no path. */
  readonly path: readonly TacticalMapPoint[];
}

export type TokenMotion =
  | {
      readonly kind: "path";
      readonly tokenId: string;
      readonly points: readonly TacticalMapPoint[];
      readonly durationMs: number;
    }
  | { readonly kind: "appear"; readonly tokenId: string; readonly durationMs: number };
/** Fractional cell coordinates. */
export interface TokenPose {
  readonly x: number;
  readonly y: number;
  readonly alpha: number;
  readonly done: boolean;
}

export interface MapRenderer {
  readonly kind: RendererKind;
  setFrame(frame: MapFrame, motions: readonly TokenMotion[]): void;
  setCamera(camera: MapCamera): void;
  setSize(size: MapSize): void;
  setCursor(cursor: TacticalMapPoint | null): void;
  setTheme(theme: MapTheme): void;
  setPaused(paused: boolean): void;
  /** Idempotent. */
  destroy(): void;
}
export interface MapRendererOptions {
  readonly canvas: HTMLCanvasElement;
  readonly size: MapSize;
  readonly theme: MapTheme;
  readonly onContextLost?: () => void;
}
