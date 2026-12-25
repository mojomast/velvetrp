import { Container, Rectangle, type Renderer, type Sprite, Texture, TextureSource } from "pixi.js";
import { describe, expect, it, vi } from "vitest";
import { MAP_PALETTES } from "../theme";
import type { FrameCell, MapFrame, MapTheme } from "../types";
import type { LayerUpdate } from "./layer";
import { ATLAS_GUTTER, createTerrainLayer, placeSprites, TERRAINS } from "./terrain";

/** jsdom cannot rasterise, so textures are empty sources of the requested size. */
function setup(theme: MapTheme = "default") {
  const sheets: Texture[] = [];
  const generateTexture = vi.fn(({ frame }: { frame: Rectangle }) => {
    const sheet = new Texture({ source: new TextureSource({ width: frame.width, height: frame.height }) });
    sheets.push(sheet);
    return sheet;
  });
  const layer = createTerrainLayer({ renderer: { generateTexture } as unknown as Renderer, theme });
  return { layer, sheets, generateTexture };
}

const cell = (x: number, y: number, extra: Partial<FrameCell> = {}): FrameCell => ({
  x,
  y,
  terrain: "floor",
  visibility: "visible",
  variant: 0,
  fogEdges: 0,
  wallEdges: 0,
  ...extra,
});
const frameOf = (cells: FrameCell[]): MapFrame => ({
  mapId: "m",
  width: 20,
  height: 20,
  cells,
  tokens: [],
  reachable: [],
  path: [],
});
const update = (frame: MapFrame): LayerUpdate => ({
  frame,
  zoom: 1,
  pixelRatio: 1,
  cursor: null,
  poses: new Map(),
});
const sprites = (root: Container, label: string) => root.getChildByLabel(label)!.children as Sprite[];

describe("terrain layer", () => {
  it("R-MAP-05 gives each terrain value and variant its own texture", () => {
    expect([...TERRAINS].sort()).toEqual(Object.keys(MAP_PALETTES.default.terrain).sort());
    const { layer, generateTexture } = setup();
    const cells = TERRAINS.flatMap((terrain, y) =>
      ([0, 1, 2, 3] as const).map((variant) => cell(variant, y, { terrain, variant })),
    );
    layer.update(update(frameOf(cells)));
    const drawn = sprites(layer.root, "terrain-tiles");
    expect(drawn).toHaveLength(cells.length);
    expect(new Set(drawn.map((sprite) => sprite.texture)).size).toBe(cells.length);
    expect(drawn.every((sprite) => sprite.width === 40 && sprite.height === 40)).toBe(true);
    expect(generateTexture).toHaveBeenCalledTimes(1);
  });

  it("R-MAP-05 E2 shades only the sides in wallEdges, inside the cell each side faces", () => {
    const { layer } = setup();
    layer.update(update(frameOf([cell(1, 1, { terrain: "wall" })])));
    expect(sprites(layer.root, "terrain-walls")).toHaveLength(0);

    layer.update(update(frameOf([cell(1, 1, { terrain: "wall", wallEdges: 2 }), cell(2, 1)])));
    const [shadow, lit, ...rest] = sprites(layer.root, "terrain-walls");
    expect(rest).toHaveLength(0);
    const shadowBounds = shadow!.getBounds();
    expect([shadowBounds.minX, shadowBounds.maxX]).toEqual([80, 86]);
    expect([shadowBounds.minY, shadowBounds.maxY]).toEqual([40, 80]);
    const litBounds = lit!.getBounds();
    expect([litBounds.minX, litBounds.maxX]).toEqual([77, 80]);
  });

  it("R-MAP-05 places every side's strips against that side", () => {
    const { layer } = setup();
    layer.update(update(frameOf([cell(1, 1, { terrain: "wall", wallEdges: 15 })])));
    const boxes = sprites(layer.root, "terrain-walls").map((sprite) => {
      const b = sprite.getBounds();
      return [b.minX, b.minY, b.maxX, b.maxY].map(Math.round);
    });
    expect(boxes).toEqual([
      [40, 34, 80, 40],
      [80, 40, 86, 80],
      [40, 80, 80, 86],
      [34, 40, 40, 80],
      [40, 40, 80, 43],
      [77, 40, 80, 80],
      [40, 77, 80, 80],
      [40, 40, 43, 80],
    ]);
  });

  it("R-MAP-01 keeps nothing from an earlier frame, and draws nothing for explored cells", () => {
    const { layer } = setup();
    layer.update(update(frameOf([cell(0, 0, { terrain: "water" }), cell(1, 0, { terrain: "wall", wallEdges: 15 })])));
    layer.update(update(frameOf([cell(0, 0, { terrain: "unknown", visibility: "explored" })])));
    expect(sprites(layer.root, "terrain-tiles")).toHaveLength(0);
    expect(sprites(layer.root, "terrain-walls")).toHaveLength(0);
  });

  it("R-MAP-10 does no work for the same frame", () => {
    const { layer } = setup();
    const input = update(frameOf([cell(0, 0)]));
    layer.update(input);
    const tiles = layer.root.getChildByLabel("terrain-tiles")!;
    const added = vi.spyOn(tiles, "addChild");
    const sprite = tiles.children[0] as Sprite;
    const moved = vi.spyOn(sprite.position, "set");
    layer.update({ ...input, zoom: 2 });
    expect(added).not.toHaveBeenCalled();
    expect(moved).not.toHaveBeenCalled();
  });

  it("replaces and releases textures on setTheme and destroy", () => {
    const { layer, sheets } = setup();
    const input = update(frameOf([cell(0, 0)]));
    layer.update(input);
    const before = sprites(layer.root, "terrain-tiles")[0]!.texture;

    layer.setTheme("default");
    expect(before.destroyed).toBe(true);
    expect(sheets[0]!.destroyed).toBe(true);
    layer.update(input);
    const after = sprites(layer.root, "terrain-tiles")[0]!.texture;
    expect(after.source).toBe(sheets[1]!.source);

    layer.destroy();
    expect(after.destroyed).toBe(true);
    expect(sheets[1]!.destroyed).toBe(true);
    expect(layer.root.destroyed).toBe(true);
  });

  it("keeps a gutter around atlas frames", () => {
    const { layer } = setup();
    layer.update(update(frameOf([cell(0, 0), cell(1, 0, { variant: 1 })])));
    const [a, b] = sprites(layer.root, "terrain-tiles");
    expect(b!.texture.frame.x - a!.texture.frame.right).toBe(ATLAS_GUTTER * 2);
  });
});

describe("placeSprites", () => {
  it("can repeat, grow and shrink, destroying the surplus", () => {
    const layer = new Container();
    const at = { texture: Texture.EMPTY, x: 0, y: 0 };
    placeSprites(layer, []);
    placeSprites(layer, [at, at]);
    const second = layer.children[1]!;
    placeSprites(layer, [at, at]);
    placeSprites(layer, [at]);
    expect(layer.children).toHaveLength(1);
    expect(second.destroyed).toBe(true);
  });
});
