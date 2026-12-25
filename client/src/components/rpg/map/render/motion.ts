import type { TacticalMapPoint } from "../models";
import type { FrameToken, MapFrame, TokenMotion, TokenPose } from "./types";

/** The path to remember for the next frame only, or null when this frame has none worth keeping (R-MAP-09). */
export function retainPath(_frame: MapFrame): readonly TacticalMapPoint[] | null {
  throw new Error("not implemented: retainPath");
}

/** `retained` is `retainPath(previous)`. Never plans a motion for a token absent from `next`. */
export function planMotions(
  _previous: MapFrame | null,
  _next: MapFrame,
  _retained: readonly TacticalMapPoint[] | null,
  _reducedMotion: boolean,
): TokenMotion[] {
  throw new Error("not implemented: planMotions");
}

/** `token` is the token in the current frame. The pose is the footprint's top-left corner, in cells. */
export function sampleMotion(_motion: TokenMotion, _token: FrameToken, _elapsedMs: number): TokenPose {
  throw new Error("not implemented: sampleMotion");
}
