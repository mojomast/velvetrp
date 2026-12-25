import {
  type Container,
  type Mesh,
  type MeshGeometry,
  type Rectangle,
  type Renderer,
  type Sprite,
  Texture,
  TextureSource,
} from "pixi.js";
import { describe, expect, it, vi } from "vitest";
import type { FrameCell, FrameToken, MapFrame, MapTheme, TokenPose } from "../types";
import { createFogLayer, FOG_EDGE_DEPTH, fogEdgeAlpha, GLOW_RADIUS } from "./fog";
import type { LayerUpdate } from "./layer";

function setup(theme: MapTheme = "default") {
  const sheets: Texture[] = [];
  const generateTexture = vi.fn(({ frame }: { frame: Rectangle }) => {
    const sheet = new Texture({ source: new TextureSource({ width: frame.width, height: frame.height }) });
    sheets.push(sheet);
    return sheet;
  });
  const layer = createFogLayer({ renderer: { generateTexture } as unknown as Renderer, theme });
  return { layer, sheets };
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
const explored = (x: number, y: number) => cell(x, y, { terrain: "unknown", visibility: "explored" });
const hero: FrameToken = {
  tokenId: "hero",
  label: "Hero",
  monogram: "H",
  x: 2,
  y: 3,
  width: 1,
  height: 1,
  disposition: "friendly",
  controlled: true,
};
const frameOf = (cells: FrameCell[], tokens: FrameToken[] = []): MapFrame => ({
  mapId: "m",
  width: 20,
  height: 20,
  cells,
  tokens,
  reachable: [],
  path: [],
});
const update = (frame: MapFrame, poses = new Map<string, TokenPose>()): LayerUpdate => ({
  frame,
  zoom: 1,
  pixelRatio: 1,
  cursor: null,
  poses,
});
const sprites = (root: Container, label: string) => root.getChildByLabel(label)!.children as Sprite[];
const glows = (root: Container) => root.getChildByLabel("fog-glow")!.children as Mesh<MeshGeometry>[];

describe("fog layer", () => {
  it("R-MAP-06 E1 E2 has a distinct soft edge for every mask from 1 to 15, and none for 0", () => {
    const { layer } = setup();
    const cells = Array.from({ length: 16 }, (_, mask) => cell(mask, 0, { fogEdges: mask }));
    layer.update(update(frameOf(cells)));
    const edges = sprites(layer.root, "fog-edges");
    expect(edges.map((sprite) => sprite.x)).toEqual(cells.slice(1).map((c) => c.x * 40));
    expect(new Set(edges.map((sprite) => sprite.texture)).size).toBe(15);
  });

  it("R-MAP-06 darkens at most 15%, only within the outer 25% of a flagged side", () => {
    expect(FOG_EDGE_DEPTH).toBe(10);
    for (let mask = 0; mask < 16; mask++) {
      for (let y = 0.5; y < 40; y++) {
        for (let x = 0.5; x < 40; x++) {
          const alpha = fogEdgeAlpha(mask, x, y, 0.15);
          expect(alpha).toBeGreaterThanOrEqual(0);
          expect(alpha).toBeLessThanOrEqual(0.15);
          const near = [y, 40 - x, 40 - y, x].some((d, side) => mask & (1 << side) && d < 10);
          expect(alpha > 0).toBe(Boolean(near));
        }
      }
    }
    expect(fogEdgeAlpha(1, 20, 0, 0.15)).toBe(0.15);
  });

  it("R-MAP-06 gives every explored cell the same single look, and absent cells nothing", () => {
    const { layer } = setup();
    layer.update(update(frameOf([explored(0, 0), explored(5, 5), cell(1, 1)])));
    const drawn = sprites(layer.root, "fog-explored");
    expect(drawn.map((sprite) => [sprite.x, sprite.y, sprite.rotation])).toEqual([
      [0, 0, 0],
      [200, 200, 0],
    ]);
    expect(drawn[0]!.texture).toBe(drawn[1]!.texture);
  });

  it("R-MAP-06 clips the glow to visible cells and follows the controlled token's pose", () => {
    const { layer } = setup();
    const frame = frameOf([cell(2, 3), explored(3, 3)], [hero]);
    layer.update(update(frame));
    const [glow] = glows(layer.root);
    expect([...glow!.geometry.positions]).toEqual([80, 120, 120, 120, 120, 160, 80, 160]);
    // The token's centre is the centre of the texture.
    const uv = (x: number, centre: number) => (x - centre) / (GLOW_RADIUS * 2) + 0.5;
    expect(glow!.geometry.uvs[0]).toBeCloseTo(uv(80, 100));

    layer.update(update(frame, new Map([["hero", { x: 4, y: 3, alpha: 1, done: false }]])));
    expect(glows(layer.root)[0]).toBe(glow);
    expect(glow!.geometry.uvs[0]).toBeCloseTo(uv(80, 180));
    layer.update(update(frame));
    expect(glow!.geometry.uvs[0]).toBeCloseTo(uv(80, 100));
  });

  it("R-MAP-06 has no glow without a controlled token", () => {
    const { layer } = setup();
    layer.update(update(frameOf([cell(0, 0)], [hero])));
    const [glow] = glows(layer.root);
    layer.update(update(frameOf([cell(0, 0)], [{ ...hero, controlled: false }])));
    expect(glows(layer.root)).toHaveLength(0);
    expect(glow!.destroyed).toBe(true);
  });

  it("R-MAP-06 has no glow and no soft edge in the contrast theme", () => {
    const { layer } = setup("contrast");
    const input = update(frameOf([cell(0, 0, { fogEdges: 15 }), explored(1, 0)], [hero]));
    layer.update(input);
    expect(glows(layer.root)).toHaveLength(0);
    expect(sprites(layer.root, "fog-edges")).toHaveLength(0);
    expect(sprites(layer.root, "fog-explored")).toHaveLength(1);

    layer.setTheme("default");
    layer.update(input);
    expect(glows(layer.root)).toHaveLength(1);
    expect(sprites(layer.root, "fog-edges")).toHaveLength(1);
  });

  it("R-MAP-01 keeps nothing from an earlier frame", () => {
    const { layer } = setup();
    layer.update(update(frameOf([cell(0, 0, { fogEdges: 15 }), explored(1, 0)], [hero])));
    layer.update(update(frameOf([])));
    expect(sprites(layer.root, "fog-edges")).toHaveLength(0);
    expect(sprites(layer.root, "fog-explored")).toHaveLength(0);
    expect(glows(layer.root)).toHaveLength(0);
  });

  it("releases every generated texture on setTheme and destroy", () => {
    const { layer, sheets } = setup();
    layer.update(update(frameOf([cell(0, 0)], [hero])));
    const first = [...sheets];
    expect(first).toHaveLength(2);
    layer.setTheme("default");
    expect(first.every((sheet) => sheet.destroyed)).toBe(true);
    layer.destroy();
    expect(sheets).toHaveLength(4);
    expect(sheets.every((sheet) => sheet.destroyed)).toBe(true);
    expect(layer.root.destroyed).toBe(true);
  });
});
