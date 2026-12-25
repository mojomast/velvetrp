import type { TacticalMapPoint, TacticalMapProjection } from "../components/rpg/map/models";

type Tile = TacticalMapProjection["tiles"][number];
type Token = TacticalMapProjection["tokens"][number];

export interface Scene {
  readonly name: string;
  readonly mode: "exploration" | "combat";
  readonly projection: TacticalMapProjection;
  /** What confirming the previewed move returns. Present only where the scene previews one. */
  readonly moved?: TacticalMapProjection;
  readonly controlledTokenId: string;
  /** Previewed only once its last cell is selected, as the real panel does. */
  readonly preview?: TacticalMapPoint[];
  /** A later projection that withholds what this one shows: no token, every cell only explored. */
  readonly concealed?: TacticalMapProjection;
}

/**
 * One character per cell. Upper case is visible, lower case is explored (terrain withheld, as the server does), and a
 * space is absent.
 */
const TERRAIN: Record<string, Tile["terrain"]> = {
  F: "floor",
  W: "wall",
  D: "door",
  A: "water",
  R: "rubble",
  S: "sand",
  G: "grass",
  T: "stone",
};

function tilesFrom(rows: readonly string[]): Tile[] {
  return rows.flatMap((row, y) =>
    Array.from(row).flatMap((code, x): Tile[] => {
      if (code === " ") return [];
      const seen = code === code.toUpperCase();
      return [
        {
          position: { x, y },
          terrain: seen ? TERRAIN[code]! : "unknown",
          visibility: seen ? "visible" : "explored",
        },
      ];
    }),
  );
}

function token(
  tokenId: string,
  label: string,
  x: number,
  y: number,
  disposition: Token["disposition"],
  side = 1,
): Token {
  return { tokenId, label, position: { x, y }, footprint: { width: side, height: side }, disposition };
}

function projection(
  mapId: string,
  rows: readonly string[],
  tokens: Token[],
  reachable: TacticalMapPoint[] = [],
  authoritativePath: TacticalMapPoint[] | null = null,
): TacticalMapProjection {
  return {
    mapId,
    width: Math.max(...rows.map((row) => row.length)),
    height: rows.length,
    grid: { kind: "square", feetPerCell: 5 },
    tiles: tilesFrom(rows),
    tokens,
    reachable,
    authoritativePath,
  };
}

const points = (...pairs: [number, number][]): TacticalMapPoint[] => pairs.map(([x, y]) => ({ x, y }));

const ROOM = ["WWWWWWww", "WFFFFFff", "WFFFFFff", "WFFWWFDf", "WFFFFFff", "WRFFFAAf", "WRRFFAA ", "WWWWWWW "];
/** Every floor cell of ROOM within a short walk of (1, 1). */
const ROOM_REACHABLE = points(
  [1, 1],
  [2, 1],
  [3, 1],
  [4, 1],
  [5, 1],
  [1, 2],
  [2, 2],
  [3, 2],
  [4, 2],
  [5, 2],
  [1, 3],
  [2, 3],
  [5, 3],
  [1, 4],
  [2, 4],
  [3, 4],
  [4, 4],
  [5, 4],
);
/** Eight steps, so the move lasts 880 ms. */
const ROOM_PATH = points([1, 1], [2, 1], [3, 1], [4, 1], [5, 1], [5, 2], [5, 3], [5, 4], [4, 4]);

const hero = (x: number, y: number) => token("hero", "Visible Hero", x, y, "friendly");

const COMBAT_ROWS = ["WWWWWWWW", "WFFFFFFW", "WFFFFFFW", "WFFFFFFD", "WFFFFGGW", "WFFFFGGW", "WSSFFFFW", "WWWWWWWW"];

/**
 * All eight terrains in 2x2 blocks. (3, 4) is an absent hole among visible cells and the lower right is an absent
 * block, both for the pixel check. Lower-case cells are explored.
 */
const TERRAIN_ROWS = ["FFWWDDAA", "FFWWDDAA", "RRSSGGTT", "RRSSGGTT", "FFF FWFF", "fffffff ", "fffff   ", "        "];

function largeScene(): Scene {
  const size = 64;
  const codes = "FFFFFFFFGGSSTTRRAAD";
  const rows = Array.from({ length: size }, (_, y) =>
    Array.from({ length: size }, (_, x) => {
      if (x === 0 || y === 0 || x === size - 1 || y === size - 1) return "W";
      // Every eighth line stays floor, where the tokens stand.
      if (x % 8 === 1 || y % 8 === 1) return "F";
      if (x % 8 === 5 && y % 8 >= 4 && y % 8 <= 6) return "W";
      return codes[(Math.floor(x / 3) * 7 + Math.floor(y / 3) * 5) % codes.length]!;
    }).join(""),
  );
  const tokens = Array.from({ length: 64 }, (_, index) =>
    token(
      `t${index}`,
      index === 0 ? "Visible Hero" : `Goblin ${index}`,
      1 + (index % 8) * 8,
      1 + Math.floor(index / 8) * 8,
      index % 3 === 0 ? "friendly" : index % 3 === 1 ? "hostile" : "neutral",
    ),
  );
  const reachable = Array.from({ length: 81 }, (_, index) => ({ x: 1 + (index % 9), y: 1 + Math.floor(index / 9) }));
  const path = points([1, 1], [2, 1], [3, 1], [4, 1], [5, 1], [6, 1], [7, 1]);
  return {
    name: "large",
    mode: "combat",
    controlledTokenId: "t0",
    projection: projection("fixture-large", rows, tokens, reachable, path),
  };
}

function smallScene(name: string): Scene {
  const base = { name, controlledTokenId: "hero" } as const;
  switch (name) {
    case "path":
    case "move":
      return {
        ...base,
        mode: "exploration",
        projection: projection("fixture-room", ROOM, [hero(1, 1)], ROOM_REACHABLE, ROOM_PATH),
        moved: projection("fixture-room", ROOM, [hero(4, 4)], ROOM_REACHABLE),
      };
    case "preview":
      return {
        ...base,
        mode: "exploration",
        projection: projection("fixture-room", ROOM, [hero(1, 1)], ROOM_REACHABLE),
        preview: ROOM_PATH,
        moved: projection("fixture-room", ROOM, [hero(4, 4)], ROOM_REACHABLE),
      };
    case "conceal":
      return {
        ...base,
        mode: "exploration",
        projection: projection("fixture-terrains", TERRAIN_ROWS, [hero(1, 4)]),
        concealed: projection(
          "fixture-terrains",
          TERRAIN_ROWS.map((row) => row.toLowerCase()),
          [],
        ),
      };
    case "combat":
      return {
        ...base,
        mode: "combat",
        projection: projection(
          "fixture-combat",
          COMBAT_ROWS,
          [
            hero(2, 5),
            token("gob", "Goblin 2", 2, 2, "hostile"),
            token("merchant", "Old Merchant", 5, 1, "neutral"),
            token("wolf", "Wolf", 1, 4, "friendly"),
            token("ogre", "Ogre Brute", 4, 2, "hostile", 2),
          ],
          points([2, 5], [3, 5], [4, 5], [1, 5], [2, 4], [3, 4], [2, 3], [1, 6], [2, 6], [3, 6], [3, 3]),
        ),
      };
    case "terrains":
      return {
        ...base,
        mode: "exploration",
        projection: projection("fixture-terrains", TERRAIN_ROWS, [hero(1, 4)]),
      };
    default:
      return {
        ...base,
        name: "idle",
        mode: "exploration",
        projection: projection("fixture-room", ROOM, [hero(1, 1), token("sage", "Old Sage", 4, 4, "neutral")]),
      };
  }
}

export const buildScene = (name: string | null): Scene =>
  name === "large" ? largeScene() : smallScene(name ?? "idle");
