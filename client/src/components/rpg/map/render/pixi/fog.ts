import { Container, Graphics, Mesh, MeshGeometry, Rectangle, type Texture } from "pixi.js";
import { CELL_SIZE } from "../camera";
import { MAP_PALETTES, type MapPalette } from "../theme";
import type { FrameCell, FrameToken, MapFrame, SideMask } from "../types";
import type { PixiLayer, PixiLayerContext } from "./layer";
import { ATLAS_GUTTER, createAtlas, placeSprites, type Atlas, type AtlasTile } from "./terrain";

/** The soft edge reaches this far into a visible cell: the outer 25% (R-MAP-06). */
export const FOG_EDGE_DEPTH = CELL_SIZE / 4;
export const GLOW_RADIUS = CELL_SIZE * 6;
const HATCH_PERIOD = 10;
const HATCH_WIDTH = 1.5;
const GLOW_TEXELS = 96;

/**
 * Alpha of the soft edge at a point of a cell. Sides combine by maximum, not by sum, so corners never pass the
 * 15% limit.
 */
export function fogEdgeAlpha(mask: SideMask, x: number, y: number, peak: number): number {
  const distances = [y, CELL_SIZE - x, CELL_SIZE - y, x];
  let nearest = FOG_EDGE_DEPTH;
  distances.forEach((distance, side) => {
    if (mask & (1 << side)) nearest = Math.min(nearest, distance);
  });
  return peak * Math.max(0, 1 - nearest / FOG_EDGE_DEPTH);
}

/** Fills a square with 1-unit pixels, merging equal runs. */
function paintPixels(g: Graphics, from: number, to: number, paint: (x: number, y: number) => [string, number]): void {
  for (let y = from; y < to; y++) {
    let start = from;
    let current = paint(from + 0.5, y + 0.5);
    for (let x = from + 1; x <= to; x++) {
      const next = x < to ? paint(x + 0.5, y + 0.5) : null;
      if (next && next[0] === current[0] && next[1] === current[1]) continue;
      if (current[1] > 0) g.rect(start, y, x - start, 1).fill({ color: current[0], alpha: current[1] });
      if (next) current = next;
      start = x;
    }
  }
}

/** The part of the band c <= x + y <= c + width that lies inside the square [min, max]. */
function hatchBand(c: number, min: number, max: number): number[] {
  let polygon: [number, number][] = [
    [min, min],
    [max, min],
    [max, max],
    [min, max],
  ];
  for (const [sign, limit] of [
    [1, c],
    [-1, -(c + HATCH_WIDTH)],
  ] as const) {
    const inside = ([x, y]: [number, number]) => sign * (x + y) - limit;
    polygon = polygon.flatMap((a, i): [number, number][] => {
      const b = polygon[(i + 1) % polygon.length]!;
      const da = inside(a);
      const db = inside(b);
      const kept: [number, number][] = da >= 0 ? [a] : [];
      if (da >= 0 !== db >= 0) {
        const t = da / (da - db);
        kept.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
      return kept;
    });
  }
  return polygon.flat();
}

/** Tile 0 is the explored look; tile 1 + mask is the soft edge for that mask. */
function fogTiles(palette: MapPalette): AtlasTile[] {
  const min = -ATLAS_GUTTER;
  const max = CELL_SIZE + ATLAS_GUTTER;
  const explored: AtlasTile = {
    draw(g) {
      g.rect(min, min, max - min, max - min).fill({ color: palette.explored });
      // The period divides the cell, so the hatching runs unbroken from cell to cell.
      for (let c = -HATCH_PERIOD; c < max * 2; c += HATCH_PERIOD) {
        const band = hatchBand(c, min, max);
        if (band.length >= 6) g.poly(band).fill(palette.exploredHatch);
      }
    },
  };
  const clamp = (value: number) => Math.min(CELL_SIZE - 0.5, Math.max(0.5, value));
  const edges = Array.from({ length: 16 }, (_, mask): AtlasTile => ({
    draw(g) {
      const edge = palette.fogEdge;
      if (!edge) return;
      paintPixels(g, min, max, (x, y) => [edge.color, fogEdgeAlpha(mask, clamp(x), clamp(y), edge.alpha)]);
    },
  }));
  return [explored, ...edges];
}

/**
 * Warm in the middle, dimming smoothly to `edgeDim` at the radius. The corners hold the edge value, so clamped
 * sampling carries it on to visible cells beyond the radius without a step.
 */
function glowTile(glow: NonNullable<MapPalette["glow"]>): AtlasTile {
  const channels = [1, 3, 5].map((at) => parseInt(glow.color.slice(at, at + 2), 16));
  return {
    width: GLOW_TEXELS,
    height: GLOW_TEXELS,
    draw(g) {
      paintPixels(g, 0, GLOW_TEXELS, (x, y) => {
        const half = GLOW_TEXELS / 2;
        const r = Math.min(1, Math.hypot(x - half, y - half) / (half - 1));
        const t = Math.round(r * r * (3 - 2 * r) * 64) / 64;
        const warm = glow.alpha * (1 - t);
        // One source-over colour standing for "dim by edgeDim * t, then add warmth".
        const alpha = 1 - (1 - warm) * (1 - glow.edgeDim * t);
        const mix = warm / alpha;
        const hex = channels.map((channel) =>
          Math.round(channel * mix)
            .toString(16)
            .padStart(2, "0"),
        );
        return [`#${hex.join("")}`, alpha];
      });
    },
  };
}

/** The glow has its own texture: it is larger than a cell and sampled beyond its frame by clamping. */
function createGlowTexture(context: PixiLayerContext, palette: MapPalette): Atlas | null {
  if (!palette.glow) return null;
  const tile = glowTile(palette.glow);
  const scene = new Graphics();
  tile.draw(scene);
  const texture = context.renderer.generateTexture({
    target: scene,
    frame: new Rectangle(0, 0, GLOW_TEXELS, GLOW_TEXELS),
    resolution: 1,
    textureSourceOptions: { scaleMode: "linear", addressMode: "clamp-to-edge" },
  });
  scene.destroy({ context: true });
  return { textures: [texture], destroy: () => texture.destroy(true) };
}

/** One quad per visible cell: the glow's shape, so it can never spill onto explored or absent cells. */
function visibleGeometry(cells: readonly FrameCell[]): MeshGeometry {
  const positions = new Float32Array(cells.length * 8);
  const indices = new Uint32Array(cells.length * 6);
  cells.forEach((cell, i) => {
    const left = cell.x * CELL_SIZE;
    const top = cell.y * CELL_SIZE;
    const right = left + CELL_SIZE;
    const bottom = top + CELL_SIZE;
    positions.set([left, top, right, top, right, bottom, left, bottom], i * 8);
    const v = i * 4;
    indices.set([v, v + 1, v + 2, v, v + 2, v + 3], i * 6);
  });
  const geometry = new MeshGeometry({ positions, uvs: new Float32Array(positions.length), indices });
  geometry.batchMode = "batch";
  return geometry;
}

function centreGlow(geometry: MeshGeometry, x: number, y: number): void {
  const { positions } = geometry;
  const size = GLOW_RADIUS * 2;
  geometry.uvs = positions.map((value, i) => (value - (i % 2 ? y : x)) / size + 0.5);
}

/**
 * Explored cells (opaque tone and hatching), the soft edge inside visible cells, and the controlled token's glow.
 * Draws nothing on absent cells, so they stay plain background.
 */
export function createFogLayer(context: PixiLayerContext): PixiLayer {
  const root = new Container({ label: "fog" });
  const exploredSprites = root.addChild(new Container({ label: "fog-explored" }));
  const glowRoot = root.addChild(new Container({ label: "fog-glow" }));
  const edgeSprites = root.addChild(new Container({ label: "fog-edges" }));

  let palette = MAP_PALETTES[context.theme];
  let atlas = createAtlas(context, fogTiles(palette));
  let glowTexture = createGlowTexture(context, palette);
  let built: MapFrame | null = null;
  let glow: Mesh<MeshGeometry> | null = null;
  let controlled: FrameToken | undefined;
  let glowAt = "";

  const removeGlow = () => {
    if (!glow) return;
    const { geometry } = glow;
    glow.destroy();
    geometry.destroy(true);
    glow = null;
  };
  const clear = () => {
    placeSprites(exploredSprites, []);
    placeSprites(edgeSprites, []);
    removeGlow();
    built = null;
  };

  const rebuild = (frame: MapFrame) => {
    const at = (cell: FrameCell, texture: Texture) => ({ texture, x: cell.x * CELL_SIZE, y: cell.y * CELL_SIZE });
    const visible = frame.cells.filter((cell) => cell.visibility === "visible");
    placeSprites(
      exploredSprites,
      frame.cells.filter((cell) => cell.visibility === "explored").map((cell) => at(cell, atlas.textures[0]!)),
    );
    placeSprites(
      edgeSprites,
      palette.fogEdge
        ? visible.filter((cell) => cell.fogEdges).map((cell) => at(cell, atlas.textures[1 + cell.fogEdges]!))
        : [],
    );
    removeGlow();
    controlled = frame.tokens.find((token) => token.controlled);
    if (glowTexture && controlled && visible.length) {
      glow = glowRoot.addChild(new Mesh({ geometry: visibleGeometry(visible), texture: glowTexture.textures[0]! }));
      glowAt = "";
    }
  };

  return {
    root,
    update({ frame, poses }) {
      if (frame !== built) {
        built = frame;
        rebuild(frame);
      }
      if (!glow || !controlled) return;
      const pose = poses.get(controlled.tokenId);
      const x = ((pose?.x ?? controlled.x) + controlled.width / 2) * CELL_SIZE;
      const y = ((pose?.y ?? controlled.y) + controlled.height / 2) * CELL_SIZE;
      const key = `${x},${y}`;
      if (key === glowAt) return;
      glowAt = key;
      centreGlow(glow.geometry, x, y);
    },
    setTheme(theme) {
      clear();
      atlas.destroy();
      glowTexture?.destroy();
      palette = MAP_PALETTES[theme];
      atlas = createAtlas(context, fogTiles(palette));
      glowTexture = createGlowTexture(context, palette);
    },
    destroy() {
      removeGlow();
      root.destroy({ children: true });
      atlas.destroy();
      glowTexture?.destroy();
    },
  };
}
