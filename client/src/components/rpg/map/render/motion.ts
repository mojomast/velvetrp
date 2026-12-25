import type { TacticalMapPoint } from "../models";
import type { FrameToken, MapFrame, TokenMotion, TokenPose } from "./types";

/*
 * Movement animation (R-MAP-09). These functions hold no state. For every new frame, including one identical to the
 * last, the caller does the following in this order:
 *
 *   1. Discards all running motions, so each token rests at its frame position.
 *   2. motions = planMotions(previous, next, retained, reducedMotion)
 *   3. previous = next; retained = retainPath(next), overwriting the old value even when the result is null.
 *   4. Samples each motion with the time since step 2, dropping it once `done`.
 *
 * Start with previous = retained = null. A redraw of the same frame object (pan, zoom, cursor) is not a new frame.
 *
 * Step 3 is what drops a path after the following frame:
 * - preview, confirm: the preview frame's path is retained and the confirming frame moves along it.
 * - preview, identical refresh, confirm: the refresh still carries the path, so it is retained again.
 * - preview, cancel, move: the cancel frame has no path, so the later move only appears.
 * - map change: planMotions ignores `retained` across maps, and step 3 then replaces it.
 */

const STEP_MS = 110;
const MAX_PATH_MS = 900;
const APPEAR_MS = 160;

const samePoint = (a: TacticalMapPoint, b: TacticalMapPoint): boolean => a.x === b.x && a.y === b.y;

/** The path to remember for the next frame only, or null when this frame has none worth keeping (R-MAP-09). */
export function retainPath(frame: MapFrame): readonly TacticalMapPoint[] | null {
  const controlled = frame.tokens.find((token) => token.controlled);
  const start = frame.path[0];
  return controlled && start && frame.path.length >= 2 && samePoint(controlled, start) ? frame.path : null;
}

/**
 * `retained` is `retainPath(previous)`. Never plans a motion for a token absent from `next`.
 * With reduced motion the same motions are returned with a duration of 0, not omitted.
 */
export function planMotions(
  previous: MapFrame | null,
  next: MapFrame,
  retained: readonly TacticalMapPoint[] | null,
  reducedMotion: boolean,
): TokenMotion[] {
  if (!previous || previous.mapId !== next.mapId) return [];
  const before = new Map(previous.tokens.map((token) => [token.tokenId, token]));
  const start = retained?.[0];
  const end = retained?.[retained.length - 1];
  const motions: TokenMotion[] = [];
  for (const token of next.tokens) {
    const old = before.get(token.tokenId);
    if (old && samePoint(old, token)) continue;
    const { tokenId } = token;
    // Control must hold in both frames: a path previewed for one token says nothing about another's route.
    if (retained && start && end && old?.controlled && token.controlled) {
      if (samePoint(old, start) && samePoint(token, end)) {
        const durationMs = reducedMotion ? 0 : Math.min(MAX_PATH_MS, STEP_MS * (retained.length - 1));
        motions.push({ kind: "path", tokenId, points: retained, durationMs });
        continue;
      }
    }
    // Anything else fades in where it now is; a glide would imply a route the server did not show.
    motions.push({ kind: "appear", tokenId, durationMs: reducedMotion ? 0 : APPEAR_MS });
  }
  return motions;
}

/** Point at `fraction` (0..1) of the path's length, so that speed is constant along it. */
function pointAlong(points: readonly TacticalMapPoint[], fraction: number): TacticalMapPoint | null {
  const lengths = points
    .slice(1)
    .map((point, index) => Math.hypot(point.x - points[index]!.x, point.y - points[index]!.y));
  let remaining = fraction * lengths.reduce((sum, length) => sum + length, 0);
  for (const [index, length] of lengths.entries()) {
    if (length > 0 && remaining <= length) {
      const from = points[index]!;
      const to = points[index + 1]!;
      const t = remaining / length;
      return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
    }
    remaining -= length;
  }
  return null;
}

/** `token` is the token in the current frame. The pose is the footprint's top-left corner, in cells. */
export function sampleMotion(motion: TokenMotion, token: FrameToken, elapsedMs: number): TokenPose {
  // An animation frame's timestamp can precede the time the motion was planned.
  const elapsed = Math.max(0, elapsedMs);
  const rest = { x: token.x, y: token.y };
  // Covers zero durations before any division, and a tab that was hidden past the end.
  if (elapsed >= motion.durationMs) return { ...rest, alpha: 1, done: true };
  const fraction = elapsed / motion.durationMs;
  if (motion.kind === "appear") return { ...rest, alpha: fraction, done: false };
  return { ...(pointAlong(motion.points, fraction) ?? rest), alpha: 1, done: false };
}
