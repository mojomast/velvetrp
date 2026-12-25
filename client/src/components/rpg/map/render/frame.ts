import type { TacticalMapPoint, TacticalMapProjection } from "../models";
import type { FrameCell, FrameToken, MapFrame, SideMask } from "./types";

// [dx, dy, bit] in the SideMask order N, E, S, W.
const SIDES = [
  [0, -1, 1],
  [1, 0, 2],
  [0, 1, 4],
  [-1, 0, 8],
] as const;

/** Sides whose neighbour matches. Cells outside the map are never looked up, so row keys cannot wrap. */
function sideMask(
  point: TacticalMapPoint,
  width: number,
  height: number,
  matches: (key: number | null) => boolean,
): SideMask {
  let mask = 0;
  for (const [dx, dy, bit] of SIDES) {
    const x = point.x + dx;
    const y = point.y + dy;
    const inside = x >= 0 && y >= 0 && x < width && y < height;
    if (matches(inside ? y * width + x : null)) mask |= bit;
  }
  return mask;
}

/** Code-unit order, so draw order does not depend on the viewer's locale. */
function compareTokens(a: FrameToken, b: FrameToken): number {
  return (
    Number(a.controlled) - Number(b.controlled) ||
    a.y - b.y ||
    a.x - b.x ||
    (a.tokenId < b.tokenId ? -1 : a.tokenId > b.tokenId ? 1 : 0)
  );
}

/** Derives everything drawable from this projection alone; never consults an earlier one (R-MAP-01). */
export function buildMapFrame(projection: TacticalMapProjection, controlledTokenId: string | null): MapFrame {
  const { mapId, width, height } = projection;
  const keyOf = (point: TacticalMapPoint) => point.y * width + point.x;

  // Only visible cells are indexed: masks must not depend on anything about absent or explored neighbours.
  const visible = new Map<number, TacticalMapProjection["tiles"][number]["terrain"]>();
  for (const tile of projection.tiles) {
    if (tile.visibility === "visible") visible.set(keyOf(tile.position), tile.terrain);
  }

  const cells = projection.tiles.map(({ position, terrain, visibility }): FrameCell => {
    const seen = visibility === "visible";
    return {
      x: position.x,
      y: position.y,
      terrain,
      visibility,
      variant: cellVariant(mapId, position.x, position.y),
      fogEdges: seen ? sideMask(position, width, height, (key) => key === null || !visible.has(key)) : 0,
      wallEdges:
        seen && terrain === "wall"
          ? sideMask(position, width, height, (key) => {
              const neighbour = key === null ? undefined : visible.get(key);
              return neighbour !== undefined && neighbour !== "wall";
            })
          : 0,
    };
  });

  const tokens = projection.tokens
    .map((token): FrameToken => ({
      tokenId: token.tokenId,
      label: token.label,
      monogram: monogramFor(token.label),
      x: token.position.x,
      y: token.position.y,
      width: token.footprint.width,
      height: token.footprint.height,
      disposition: token.disposition,
      controlled: token.tokenId === controlledTokenId,
    }))
    .sort(compareTokens);

  // Keyed first so a repeated point is not filled twice.
  const reachablePoints = new Map(projection.reachable.map((point) => [keyOf(point), point]));
  const reachable = Array.from(reachablePoints.values(), (point) => ({
    x: point.x,
    y: point.y,
    outline: sideMask(point, width, height, (key) => key === null || !reachablePoints.has(key)),
  }));

  // A single point is no movement, so no layer has to special-case it.
  const steps = projection.authoritativePath ?? [];
  const path = steps.length < 2 ? [] : steps.map(({ x, y }) => ({ x, y }));

  return { mapId, width, height, cells, tokens, reachable, path };
}

export function monogramFor(label: string): string {
  const words = label.split(/\s+/).filter(Boolean);
  const [first, second] = words;
  // The server rejects blank labels; this only keeps a bad one from breaking the draw.
  if (first === undefined) return "?";
  const last = words[words.length - 1]!;
  // Array.from splits by code point, so a surrogate pair is never cut in half.
  const initial = (word: string) => Array.from(word)[0]!;
  let letters: string;
  let limit = 2;
  if (second !== undefined && /^\d+$/.test(last)) {
    letters = initial(first) + last;
    limit = 3;
  } else if (second !== undefined) {
    letters = initial(first) + initial(second);
  } else {
    letters = first;
  }
  // Cut after uppercasing, which can lengthen text.
  return Array.from(letters.toUpperCase()).slice(0, limit).join("");
}

/** FNV-1a 32-bit of `mapId + ":" + x + ":" + y`, modulo 4. */
export function cellVariant(mapId: string, x: number, y: number): 0 | 1 | 2 | 3 {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(`${mapId}:${x}:${y}`)) hash = Math.imul(hash ^ byte, 0x01000193);
  return ((hash >>> 0) % 4) as 0 | 1 | 2 | 3;
}
