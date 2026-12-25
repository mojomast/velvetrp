import { describe, expect, it } from "vitest";
import type { TacticalMapPoint } from "../models";
import { planMotions, retainPath, sampleMotion } from "./motion";
import type { FrameToken, MapFrame, TokenMotion } from "./types";

function token(tokenId: string, x: number, y: number, controlled = false): FrameToken {
  return {
    tokenId,
    label: tokenId,
    monogram: tokenId.slice(0, 2),
    x,
    y,
    width: 1,
    height: 1,
    disposition: controlled ? "friendly" : "hostile",
    controlled,
  };
}
const hero = (x: number, y: number) => token("hero", x, y, true);

function frame(tokens: readonly FrameToken[], path: readonly TacticalMapPoint[] = [], mapId = "map"): MapFrame {
  return { mapId, width: 20, height: 20, cells: [], tokens, reachable: [], path };
}

/** Feeds frames through the documented caller sequence and returns the motions planned for each. */
function play(frames: readonly MapFrame[], reducedMotion = false): TokenMotion[][] {
  let previous: MapFrame | null = null;
  let retained: readonly TacticalMapPoint[] | null = null;
  return frames.map((next) => {
    const motions = planMotions(previous, next, retained, reducedMotion);
    previous = next;
    retained = retainPath(next);
    return motions;
  });
}

const line = (segments: number) => Array.from({ length: segments + 1 }, (_, x) => ({ x, y: 0 }));
// Five points with a corner, so that a straight glide cannot pass for path motion.
const bent = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 2, y: 1 },
  { x: 2, y: 2 },
];
const idle = frame([hero(0, 0), token("gob", 5, 5)]);
const preview = frame([hero(0, 0), token("gob", 5, 5)], bent);
const moved = frame([hero(2, 2), token("gob", 5, 5)]);
const appear = [{ kind: "appear", tokenId: "hero", durationMs: 160 }];
const glide = [{ kind: "path", tokenId: "hero", points: bent, durationMs: 440 }];

describe("motion planner", () => {
  it("R-MAP-01 E2 creates no motion for a token missing from the new frame", () => {
    expect(play([idle, frame([hero(0, 0)])])[1]).toEqual([]);
  });

  it("R-MAP-09 E1 moves 4 segments in 440 ms and is on point 3 at 220 ms", () => {
    const [motion] = play([preview, moved])[1]!;
    expect(motion).toEqual(glide[0]);
    expect(sampleMotion(motion!, hero(2, 2), 0)).toEqual({ x: 0, y: 0, alpha: 1, done: false });
    expect(sampleMotion(motion!, hero(2, 2), 220)).toEqual({ x: 1, y: 1, alpha: 1, done: false });
    expect(sampleMotion(motion!, hero(2, 2), 275)).toEqual({ x: 1.5, y: 1, alpha: 1, done: false });
    expect(sampleMotion(motion!, hero(2, 2), 440)).toEqual({ x: 2, y: 2, alpha: 1, done: true });
  });

  it("R-MAP-09 E2 caps 12 segments at 900 ms", () => {
    const path = line(12);
    const [motion] = play([frame([hero(0, 0)], path), frame([hero(12, 0)])])[1]!;
    expect(motion?.durationMs).toBe(900);
    expect(sampleMotion(motion!, hero(12, 0), 450)).toMatchObject({ x: 6, y: 0 });
  });

  it("R-MAP-09 E3 appears, without path motion, after a cancelled preview", () => {
    expect(play([preview, idle, moved])).toEqual([[], [], appear]);
  });

  it("R-MAP-09 row: a requested preview causes no motion", () => {
    expect(play([idle, preview])[1]).toEqual([]);
    expect(retainPath(preview)).toEqual(bent);
  });

  it("R-MAP-09 row: a cancelled preview causes no motion and drops the path", () => {
    expect(play([preview, idle])[1]).toEqual([]);
    expect(retainPath(idle)).toBeNull();
  });

  it("R-MAP-09 row: a confirmed move follows the path", () => {
    expect(play([idle, preview, moved])[2]).toEqual(glide);
  });

  it("R-MAP-09 row: an identical refresh causes no motion and keeps the preview path", () => {
    expect(play([idle, structuredClone(idle)])[1]).toEqual([]);
    expect(play([preview, structuredClone(preview), moved])).toEqual([[], [], glide]);
  });

  it("R-MAP-09 row: another token that moves appears, even during a preview", () => {
    const next = frame([hero(0, 0), token("gob", 6, 5)], bent);
    expect(play([preview, next])[1]).toEqual([{ kind: "appear", tokenId: "gob", durationMs: 160 }]);
  });

  it("R-MAP-09 row: a token that leaves view gets no motion", () => {
    expect(play([preview, frame([hero(0, 0)], bent)])[1]).toEqual([]);
  });

  it("R-MAP-09 row: a motion sampled long after it ended shows the final state", () => {
    for (const motion of [...play([preview, moved])[1]!, ...play([moved, idle])[1]!]) {
      expect(sampleMotion(motion, hero(2, 2), 60_000)).toEqual({ x: 2, y: 2, alpha: 1, done: true });
    }
  });

  it("R-MAP-09 fades a new token in at its position over 160 ms", () => {
    const rat = token("rat", 3, 4);
    const [motion] = play([frame([]), frame([rat])])[1]!;
    expect(motion).toEqual({ kind: "appear", tokenId: "rat", durationMs: 160 });
    expect(sampleMotion(motion!, rat, -5)).toEqual({ x: 3, y: 4, alpha: 0, done: false });
    expect(sampleMotion(motion!, rat, 80)).toEqual({ x: 3, y: 4, alpha: 0.5, done: false });
    expect(sampleMotion(motion!, rat, 160)).toEqual({ x: 3, y: 4, alpha: 1, done: true });
  });

  it("R-MAP-09 plans nothing for the first frame of a map", () => {
    expect(play([preview])).toEqual([[]]);
    const other = frame([hero(2, 2), token("rat", 1, 1)], [], "other");
    expect(play([preview, other])[1]).toEqual([]);
    // Returning to a map is a first frame again, and the old path is gone.
    expect(play([preview, other, moved])[2]).toEqual([]);
  });

  it("R-MAP-09 appears when the move does not match both ends of the path", () => {
    expect(play([preview, frame([hero(2, 1), token("gob", 5, 5)])])[1]).toEqual(appear);
    expect(planMotions(frame([hero(1, 0)]), frame([hero(2, 2)]), bent, false)).toEqual(appear);
  });

  it("R-MAP-09 keeps path motion to the controlled token", () => {
    const before = frame([token("hero", 0, 0)]);
    expect(planMotions(before, frame([token("hero", 2, 2)]), bent, false)).toEqual(appear);
    // Control passing to the token between frames must not hand it the path.
    expect(planMotions(before, moved, bent, false)).toContainEqual(appear[0]);
  });

  it("R-MAP-09 retains only a path of 2 or more points from the controlled token", () => {
    expect(retainPath(frame([hero(0, 0)], line(0)))).toBeNull();
    expect(retainPath(frame([hero(1, 0)], line(2)))).toBeNull();
    expect(retainPath(frame([token("gob", 0, 0)], line(2)))).toBeNull();
    expect(retainPath(frame([hero(0, 0)], line(1)))).toEqual(line(1));
  });

  it("R-MAP-09 gives reduced motion zero durations that are done at once", () => {
    const motions = play([preview, frame([hero(2, 2), token("gob", 6, 5)])], true)[1]!;
    expect(motions.map((motion) => [motion.kind, motion.durationMs])).toEqual([
      ["path", 0],
      ["appear", 0],
    ]);
    for (const motion of motions) {
      expect(sampleMotion(motion, hero(2, 2), 0)).toEqual({ x: 2, y: 2, alpha: 1, done: true });
    }
  });
});
