import { describe, expect, it } from "vitest";
import type { TacticalMapProjection } from "../models";
import { buildMapFrame, cellVariant, monogramFor } from "./frame";

type Tile = TacticalMapProjection["tiles"][number];
type Token = TacticalMapProjection["tokens"][number];

const tile = (
  x: number,
  y: number,
  terrain: Tile["terrain"] = "floor",
  visibility: Tile["visibility"] = "visible",
) => ({
  position: { x, y },
  terrain,
  visibility,
});
const token = (tokenId: string, x: number, y: number, extra: Partial<Token> = {}): Token => ({
  tokenId,
  label: tokenId,
  position: { x, y },
  footprint: { width: 1, height: 1 },
  disposition: "neutral",
  ...extra,
});
const projection = (extra: Partial<TacticalMapProjection> = {}): TacticalMapProjection => ({
  mapId: "map-1",
  width: 8,
  height: 8,
  grid: { kind: "square", feetPerCell: 5 },
  tiles: [],
  tokens: [],
  authoritativePath: null,
  reachable: [],
  ...extra,
});
const cellAt = (frame: ReturnType<typeof buildMapFrame>, x: number, y: number) =>
  frame.cells.find((cell) => cell.x === x && cell.y === y);
const bitCount = (mask: number) => [1, 2, 4, 8].filter((bit) => mask & bit).length;

describe("information boundary", () => {
  it("R-MAP-01 E1 keeps nothing of the old terrain once a cell is only explored", () => {
    buildMapFrame(projection({ tiles: [tile(3, 2, "water")] }), null);
    const next = buildMapFrame(projection({ tiles: [tile(3, 2, "unknown", "explored")] }), null);

    expect(cellAt(next, 3, 2)).toMatchObject({ terrain: "unknown", fogEdges: 0, wallEdges: 0 });
    expect(JSON.stringify(next)).not.toContain("water");
  });

  it("R-MAP-01 E2 drops a token that left the projection", () => {
    buildMapFrame(projection({ tokens: [token("gob", 1, 1)] }), null);
    const next = buildMapFrame(projection(), null);

    expect(next.tokens).toEqual([]);
    expect(JSON.stringify(next)).not.toContain("gob");
  });

  it("R-MAP-01 lists only projected cells and builds an unchanged projection identically", () => {
    const input = projection({ tiles: [tile(0, 0), tile(5, 5, "wall")], tokens: [token("a", 0, 0)] });
    const frame = buildMapFrame(input, "a");

    expect(frame.cells.map(({ x, y }) => [x, y])).toEqual([
      [0, 0],
      [5, 5],
    ]);
    expect(buildMapFrame(input, "a")).toEqual(frame);
  });
});

describe("terrain", () => {
  it("R-MAP-05 E1 gives the same cell the same variant across two builds", () => {
    const input = projection({ tiles: [tile(0, 0), tile(3, 2), tile(7, 7)] });
    const variants = () => buildMapFrame(input, null).cells.map((cell) => cell.variant);

    expect(variants()).toEqual(variants());
  });

  it("R-MAP-05 E1 derives the variant from FNV-1a of the map ID and cell", () => {
    // An independent BigInt implementation, so the Math.imul arithmetic is checked rather than repeated.
    const reference = (text: string) => {
      let hash = 2166136261n;
      for (const byte of new TextEncoder().encode(text)) hash = ((hash ^ BigInt(byte)) * 16777619n) % 2n ** 32n;
      return Number(hash % 4n);
    };
    for (const mapId of ["map-1", "crypt-é"]) {
      for (let x = 0; x < 8; x++) {
        for (let y = 0; y < 8; y++) expect(cellVariant(mapId, x, y)).toBe(reference(`${mapId}:${x}:${y}`));
      }
    }
  });

  it("R-MAP-05 E2 gives a wall an east shadow only when visible floor is to its east", () => {
    const east = (...neighbours: Tile[]) =>
      cellAt(buildMapFrame(projection({ tiles: [tile(2, 2, "wall"), ...neighbours] }), null), 2, 2)!.wallEdges & 2;

    expect(east()).toBe(0);
    expect(east(tile(3, 2, "floor"))).toBe(2);
    expect(east(tile(3, 2, "floor", "explored"))).toBe(0);
    expect(east(tile(3, 2, "wall"))).toBe(0);
  });

  it("R-MAP-05 marks wall sides only on visible walls and never beyond the map border", () => {
    const frame = buildMapFrame(
      projection({
        width: 3,
        height: 3,
        // (0,1) sits one row key after (2,0); it must not count as that wall's east neighbour.
        tiles: [tile(2, 0, "wall"), tile(0, 1), tile(1, 1, "wall", "explored"), tile(1, 2)],
      }),
      null,
    );

    expect(cellAt(frame, 2, 0)!.wallEdges).toBe(0);
    expect(cellAt(frame, 1, 1)!.wallEdges).toBe(0);
    expect(cellAt(frame, 0, 1)!.wallEdges).toBe(0);
  });
});

describe("fog", () => {
  it("R-MAP-06 E1 fogs only the north side when only the north neighbour is absent", () => {
    const frame = buildMapFrame(
      projection({ tiles: [tile(2, 2), tile(3, 2), tile(2, 3), tile(1, 2, "unknown", "visible")] }),
      null,
    );

    expect(cellAt(frame, 2, 2)!.fogEdges).toBe(1);
  });

  it("R-MAP-06 E2 fogs every side of an isolated visible cell and treats map borders as absent", () => {
    const isolated = buildMapFrame(projection({ tiles: [tile(3, 3)] }), null);
    const onlyCell = buildMapFrame(projection({ width: 1, height: 1, tiles: [tile(0, 0)] }), null);

    expect(cellAt(isolated, 3, 3)!.fogEdges).toBe(15);
    expect(cellAt(onlyCell, 0, 0)!.fogEdges).toBe(15);
  });

  it("R-MAP-06 fogs toward an explored neighbour and leaves explored cells unmasked", () => {
    const frame = buildMapFrame(projection({ tiles: [tile(2, 2), tile(3, 2, "floor", "explored")] }), null);

    expect(cellAt(frame, 2, 2)!.fogEdges).toBe(15);
    expect(cellAt(frame, 3, 2)!.fogEdges).toBe(0);
  });

  it("R-MAP-06 marks no token as the glow source without a controlled token", () => {
    const input = projection({ tokens: [token("a", 0, 0)] });

    expect(buildMapFrame(input, null).tokens[0]!.controlled).toBe(false);
    expect(buildMapFrame(input, "gone").tokens[0]!.controlled).toBe(false);
  });
});

describe("tokens", () => {
  it("R-MAP-07 E1 builds monograms", () => {
    expect(["Visible Hero", "Goblin 2", "Goblin 123", "Wolf"].map(monogramFor)).toEqual(["VH", "G2", "G12", "WO"]);
  });

  it("R-MAP-07 takes the first two words, ignores extra spacing and survives blank labels", () => {
    expect(monogramFor("  old  stone golem ")).toBe("OS");
    expect(monogramFor("Cave Goblin 7")).toBe("C7");
    expect(monogramFor("42")).toBe("42");
    expect(monogramFor("x")).toBe("X");
    expect(monogramFor("🐺 pack")).toBe("🐺P");
    expect(monogramFor("")).toBe("?");
    expect(monogramFor("   \t")).toBe("?");
  });

  it("R-MAP-07 carries label, footprint and disposition onto the frame token", () => {
    const input = projection({
      tokens: [token("o", 2, 3, { label: "Ogre Brute", footprint: { width: 2, height: 2 }, disposition: "hostile" })],
    });

    expect(buildMapFrame(input, null).tokens).toEqual([
      {
        tokenId: "o",
        label: "Ogre Brute",
        monogram: "OB",
        x: 2,
        y: 3,
        width: 2,
        height: 2,
        disposition: "hostile",
        controlled: false,
      },
    ]);
  });

  it("R-MAP-07 draws by y, then x, then token ID, with the controlled token last", () => {
    const input = projection({
      tokens: [
        token("me", 0, 0),
        token("low", 0, 5),
        token("b", 4, 1),
        token("right", 6, 1),
        token("a", 4, 1),
        token("top", 7, 0),
      ],
    });
    const order = buildMapFrame(input, "me").tokens.map((entry) => entry.tokenId);

    expect(order).toEqual(["top", "a", "b", "right", "low", "me"]);
    expect(input.tokens[0]!.tokenId).toBe("me");
  });
});

describe("overlays", () => {
  it("R-MAP-08 E1 outlines two adjacent reachable cells with 6 sides", () => {
    const { reachable } = buildMapFrame(
      projection({
        reachable: [
          { x: 1, y: 1 },
          { x: 2, y: 1 },
        ],
      }),
      null,
    );

    expect(reachable.map((cell) => cell.outline)).toEqual([13, 7]);
    expect(reachable.reduce((sum, cell) => sum + bitCount(cell.outline), 0)).toBe(6);
  });

  it("R-MAP-08 does not join reachable cells across a row end or repeat a point", () => {
    const { reachable } = buildMapFrame(
      projection({
        width: 3,
        height: 3,
        reachable: [
          { x: 2, y: 0 },
          { x: 0, y: 1 },
          { x: 0, y: 1 },
        ],
      }),
      null,
    );

    expect(reachable.map((cell) => cell.outline)).toEqual([15, 15]);
  });

  it("R-MAP-08 E2 gives a path of 1 point nothing to draw", () => {
    expect(buildMapFrame(projection({ authoritativePath: [{ x: 1, y: 1 }] }), null).path).toEqual([]);
    expect(buildMapFrame(projection(), null).path).toEqual([]);
  });

  it("R-MAP-08 keeps the steps of a longer path as top-left cells", () => {
    const steps = [
      { x: 1, y: 1 },
      { x: 2, y: 1 },
    ];
    const input = projection({
      tokens: [token("big", 1, 1, { footprint: { width: 2, height: 2 } })],
      authoritativePath: steps,
    });

    expect(buildMapFrame(input, "big").path).toEqual(steps);
  });
});
