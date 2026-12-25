import { Container, Graphics, Rectangle, Sprite, Texture } from "pixi.js";
import { CELL_SIZE } from "../camera";
import { MAP_PALETTES, type HexColor, type MapPalette } from "../theme";
import type { FrameCell, MapFrame, Terrain } from "../types";
import type { PixiLayer, PixiLayerContext } from "./layer";

/*
 * Every texture a layer needs lives in one atlas: one source keeps thousands of sprites in one batch, and lets the
 * GPU build mipmaps so the patterns stay tidy when zoomed out.
 */

/** Margin around each tile so filtering and mipmaps never sample a neighbouring tile. */
export const ATLAS_GUTTER = 4;
const SLOT = CELL_SIZE + ATLAS_GUTTER * 2;
const ATLAS_COLUMNS = 8;

export interface AtlasTile {
  /** Sampled size in world units; defaults to a whole cell. */
  readonly width?: number;
  readonly height?: number;
  /** Draws in tile coordinates, and must fill the gutter too (-ATLAS_GUTTER .. size + ATLAS_GUTTER). */
  draw(g: Graphics): void;
}

export interface Atlas {
  readonly textures: readonly Texture[];
  destroy(): void;
}

export function createAtlas({ renderer }: PixiLayerContext, tiles: readonly AtlasTile[]): Atlas {
  const scene = new Container();
  const slots = tiles.map((tile, index) => {
    const x = (index % ATLAS_COLUMNS) * SLOT + ATLAS_GUTTER;
    const y = Math.floor(index / ATLAS_COLUMNS) * SLOT + ATLAS_GUTTER;
    const g = new Graphics();
    g.position.set(x, y);
    tile.draw(g);
    scene.addChild(g);
    return new Rectangle(x, y, tile.width ?? CELL_SIZE, tile.height ?? CELL_SIZE);
  });
  const sheet = renderer.generateTexture({
    target: scene,
    frame: new Rectangle(0, 0, ATLAS_COLUMNS * SLOT, Math.ceil(tiles.length / ATLAS_COLUMNS) * SLOT),
    resolution: 2,
    antialias: true,
    textureSourceOptions: { autoGenerateMipmaps: true, scaleMode: "linear" },
  });
  scene.destroy({ children: true, context: true });
  const textures = slots.map((frame) => new Texture({ source: sheet.source, frame }));
  return {
    textures,
    destroy() {
      for (const texture of textures) texture.destroy(false);
      sheet.destroy(true);
    },
  };
}

export interface Placement {
  readonly texture: Texture;
  readonly x: number;
  readonly y: number;
  /** When set, (x, y) is the sprite's centre and it is turned by this many radians. */
  readonly rotation?: number;
}

/** Makes `layer` hold exactly these sprites. Surplus ones are destroyed, so nothing of an old frame can linger. */
export function placeSprites(layer: Container, placements: readonly Placement[]): void {
  placements.forEach(({ texture, x, y, rotation }, index) => {
    let sprite = layer.children[index] as Sprite | undefined;
    if (!sprite) sprite = layer.addChild(new Sprite());
    sprite.texture = texture;
    sprite.anchor.set(rotation === undefined ? 0 : 0.5);
    sprite.rotation = rotation ?? 0;
    sprite.position.set(x, y);
  });
  // removeChildren throws on an empty range, hence the guard.
  if (layer.children.length > placements.length) {
    for (const extra of layer.removeChildren(placements.length)) extra.destroy();
  }
}

/** Small seeded PRNG (mulberry32): details must be identical every time a theme is generated. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Ink {
  readonly g: Graphics;
  readonly base: HexColor;
  readonly shade: HexColor;
  readonly highlight: HexColor;
  readonly variant: number;
  readonly random: () => number;
}

const BLACK = "#000000";

function box(g: Graphics, x: number, y: number, w: number, h: number, color: HexColor, alpha = 1): void {
  g.rect(x, y, w, h).fill({ color, alpha });
}

function line(g: Graphics, points: readonly number[], color: HexColor, width: number, alpha = 1): void {
  g.moveTo(points[0]!, points[1]!);
  for (let i = 2; i < points.length; i += 2) g.lineTo(points[i]!, points[i + 1]!);
  g.stroke({ color, width, alpha, cap: "round", join: "round" });
}

/** Slab layouts as [x, y, width, height]; all of them meet the tile edges, so neighbours tile into one pavement. */
const SLABS: readonly (readonly (readonly [number, number, number, number])[])[] = [
  [
    [0, 0, 24, 20],
    [24, 0, 16, 20],
    [0, 20, 14, 20],
    [14, 20, 26, 20],
  ],
  [
    [0, 0, 19, 25],
    [0, 25, 19, 15],
    [19, 0, 21, 13],
    [19, 13, 21, 27],
  ],
  [
    [0, 0, 40, 18],
    [0, 18, 27, 22],
    [27, 18, 13, 22],
  ],
  [
    [0, 0, 15, 17],
    [15, 0, 25, 23],
    [0, 17, 15, 23],
    [15, 23, 25, 17],
  ],
];

const PATTERNS: Readonly<Record<Terrain, (ink: Ink) => void>> = {
  unknown({ g, highlight }) {
    g.poly([20, 16, 24, 20, 20, 24, 16, 20]).fill({ color: highlight });
  },
  floor({ g, base, shade, highlight, variant, random }) {
    // Mortar fills the whole slot; the slabs sit inside it.
    box(g, -4, -4, 48, 48, shade);
    for (const [x, y, w, h] of SLABS[variant]!) {
      g.roundRect(x + 1, y + 1, w - 2, h - 2, 2).fill({ color: base });
      g.roundRect(x + 1, y + 1, w - 2, h - 2, 2).fill({
        color: random() < 0.5 ? highlight : shade,
        alpha: random() * 0.3,
      });
      line(g, [x + 2.5, y + h - 3, x + 2.5, y + 2.5, x + w - 3, y + 2.5], highlight, 1);
    }
    for (let i = 0; i < 3; i++) g.circle(5 + random() * 30, 5 + random() * 30, 0.8).fill({ color: shade });
  },
  wall({ g, base, shade, highlight, variant, random }) {
    box(g, -4, -4, 48, 48, shade);
    // A chamfered block lit from the top left. Its face is hand cut, so the corners wander a little.
    const corner = (x: number, y: number) => [x + random() * 2.4 - 1.2, y + random() * 2.4 - 1.2] as const;
    const [nw, ne, se, sw] = [corner(7, 7), corner(33, 7), corner(33, 33), corner(7, 33)];
    g.poly([1, 1, 39, 1, ...ne, ...nw]).fill({ color: highlight });
    g.poly([1, 1, ...nw, ...sw, 1, 39]).fill({ color: highlight, alpha: 0.55 });
    g.poly([39, 1, 39, 39, ...se, ...ne]).fill({ color: BLACK, alpha: 0.18 });
    g.poly([1, 39, ...sw, ...se, 39, 39]).fill({ color: BLACK, alpha: 0.3 });
    g.poly([...nw, ...ne, ...se, ...sw]).fill({ color: base });
    line(g, [...sw, ...se, ...ne], BLACK, 1, 0.3);
    if (variant === 1) line(g, [8, 20, 32, 20], shade, 2);
    if (variant === 2) line(g, [24, 8, 21, 15, 24, 19], shade, 1.3);
    if (variant === 3) line(g, [8, 22, 14, 25, 17, 32], shade, 1.3);
    for (let i = 0; i < 4; i++) box(g, 9 + random() * 20, 9 + random() * 20, 2, 1.2, i % 2 ? shade : highlight, 0.8);
  },
  door({ g, base, shade, highlight, random }) {
    box(g, -4, -4, 48, 48, shade);
    for (let plank = 0; plank < 4; plank++) {
      const x = 5 + plank * 7.75;
      box(g, x, 2, 6.5, 36, base);
      box(g, x, 2, 1.4, 36, highlight);
      const grain = x + 3 + random() * 2;
      const top = 4 + random() * 16;
      line(g, [grain, top, grain, top + 8 + random() * 8], shade, 0.8);
    }
    // Posts, two pointed strap hinges and a ring pull: a door, not a crate.
    for (const x of [0, 36]) {
      box(g, x, 0, 4, 40, BLACK, 0.4);
      box(g, x === 0 ? 3 : 36, 0, 1, 40, highlight);
    }
    for (const y of [7, 29]) {
      g.poly([4, y, 25, y + 0.5, 30, y + 2, 25, y + 3.5, 4, y + 4]).fill({ color: BLACK, alpha: 0.65 });
      for (const x of [8, 15, 22]) g.circle(x, y + 2, 0.9).fill({ color: highlight });
    }
    g.circle(29, 20, 3.4).stroke({ color: BLACK, alpha: 0.7, width: 2 });
    g.circle(29, 16.6, 1.4).fill({ color: highlight });
  },
  water({ g, base, shade, highlight, variant, random }) {
    box(g, -4, -4, 48, 48, base);
    for (let row = 0; row < 3; row++) {
      const y = 8 + row * 12 + random() * 2 - 1;
      const x = 3 + ((row * 7 + variant * 5) % 11) + random() * 2;
      for (const [dy, color, alpha] of [
        [2.2, shade, 1],
        [0, highlight, 1],
      ] as const) {
        g.moveTo(x, y + dy)
          .quadraticCurveTo(x + 6, y - 4 + dy, x + 12, y + dy)
          .quadraticCurveTo(x + 18, y + 4 + dy, x + 24, y + dy)
          .stroke({ color, alpha, width: 2.2, cap: "round" });
      }
    }
  },
  rubble({ g, base, shade, highlight, random }) {
    box(g, -4, -4, 48, 48, base);
    const spots = [
      [11, 10, 7],
      [29, 9, 5],
      [21, 22, 5.5],
      [9, 30, 5],
      [30, 29, 7.5],
      [35, 18, 3],
      [20, 34, 3],
    ] as const;
    for (const [sx, sy, radius] of spots) {
      const cx = sx + random() * 3 - 1.5;
      const cy = sy + random() * 3 - 1.5;
      const points: number[] = [];
      for (let i = 0; i < 6; i++) {
        const angle = ((i + random() * 0.6) / 6) * Math.PI * 2;
        const r = radius * (0.7 + random() * 0.35);
        points.push(cx + Math.cos(angle) * r, cy + Math.sin(angle) * r * 0.85);
      }
      g.poly(points.map((value, i) => value + (i % 2 ? 2 : 1.2))).fill({ color: BLACK, alpha: 0.35 });
      g.poly(points).fill({ color: highlight });
      // The lower face stays dark so each stone reads as a solid lump.
      g.poly([cx, cy, ...points.slice(0, 8)]).fill({ color: shade, alpha: 0.75 });
      g.poly(points).stroke({ color: shade, width: 1 });
    }
  },
  sand({ g, base, shade, highlight, random }) {
    box(g, -4, -4, 48, 48, base);
    // One dot per jittered grid square: even stipple with no clumps.
    for (let row = 0; row < 7; row++) {
      for (let column = 0; column < 7; column++) {
        const x = 2.5 + column * 5.4 + (row % 2) * 2 + random() * 2.4 - 1.2;
        const y = 2.8 + row * 5.6 + random() * 2.4 - 1.2;
        const dark = (row + column) % 3 !== 0;
        g.circle(x, y, dark ? 1 : 1.2).fill({ color: dark ? shade : highlight });
      }
    }
  },
  grass({ g, base, shade, highlight, random }) {
    box(g, -4, -4, 48, 48, base);
    const spots = [
      [10, 13],
      [29, 10],
      [20, 25],
      [9, 34],
      [31, 33],
    ] as const;
    for (const [sx, sy] of spots) {
      const x = sx + random() * 4 - 2;
      const y = sy + random() * 4 - 2;
      line(g, [x - 4, y + 1, x + 4, y + 1], shade, 2);
      line(g, [x - 2, y, x - 5, y - 5.5], shade, 1.6);
      line(g, [x + 2, y, x + 5, y - 5], shade, 1.6);
      line(g, [x, y, x + random() * 2 - 1, y - 8.5], highlight, 2);
    }
  },
  stone({ g, base, shade, highlight, variant, random }) {
    box(g, -4, -4, 48, 48, base);
    for (let i = 0; i < 4; i++) {
      g.ellipse(8 + random() * 24, 8 + random() * 24, 4 + random() * 3, 3 + random() * 2).fill({
        color: i % 2 ? highlight : shade,
        alpha: 0.25,
      });
    }
    // One forked crack per tile, turned by quarter so variants differ clearly.
    const trunk = [5, 11, 13, 15, 17, 22, 26, 23, 29, 31, 36, 34];
    const branch = [17, 22, 13, 28, 15, 33];
    const turn = (points: readonly number[]): number[] => {
      const out: number[] = [];
      for (let i = 0; i < points.length; i += 2) {
        let x = points[i]! + random() * 2 - 1;
        let y = points[i + 1]! + random() * 2 - 1;
        for (let quarter = 0; quarter < variant; quarter++) [x, y] = [CELL_SIZE - y, x];
        out.push(x, y);
      }
      return out;
    };
    for (const crack of [turn(trunk), turn(branch)]) {
      line(
        g,
        crack.map((value, i) => value + (i % 2 ? 1.3 : 0.4)),
        highlight,
        1.2,
      );
      line(g, crack, BLACK, 1.5, 0.45);
      line(g, crack, shade, 1.2);
    }
  },
};

export const TERRAINS = Object.keys(PATTERNS) as Terrain[];
const VARIANTS = 4;
const SHADOW_DEPTH = 6;
const LIT_DEPTH = 3;

function terrainTiles(palette: MapPalette): AtlasTile[] {
  const tiles: AtlasTile[] = TERRAINS.flatMap((terrain, t) =>
    Array.from({ length: VARIANTS }, (_, variant) => ({
      draw(g: Graphics) {
        const paint = palette.terrain[terrain];
        box(g, -4, -4, 48, 48, paint.base);
        PATTERNS[terrain]({ g, ...paint, variant, random: seeded(t * VARIANTS + variant + 1) });
      },
    })),
  );
  const { wallShadow, wallLitEdge } = palette;
  // Drop shadow, darkest along its top (the wall side), extruded into the gutter.
  tiles.push({
    height: SHADOW_DEPTH,
    draw(g) {
      for (let y = -ATLAS_GUTTER; y < SHADOW_DEPTH; y++) {
        const fade = 1 - Math.max(0, y) / SHADOW_DEPTH;
        box(g, -4, y, 48, 1, wallShadow.color, wallShadow.alpha * fade);
      }
    },
  });
  tiles.push({
    height: LIT_DEPTH,
    draw: (g) => box(g, -4, -4, 48, LIT_DEPTH + 8, wallLitEdge.color, wallLitEdge.alpha),
  });
  return tiles;
}

/** Outward direction of each side, in mask bit order N, E, S, W. */
const SIDES = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
] as const;

function wallOverlays(cells: readonly FrameCell[], shadow: Texture, lit: Texture): Placement[] {
  const shadows: Placement[] = [];
  const edges: Placement[] = [];
  const half = CELL_SIZE / 2;
  for (const cell of cells) {
    if (cell.visibility !== "visible" || !cell.wallEdges) continue;
    SIDES.forEach(([dx, dy], side) => {
      if (!(cell.wallEdges & (1 << side))) return;
      const at = (texture: Texture, distance: number, quarters: number): Placement => ({
        texture,
        x: cell.x * CELL_SIZE + half + dx * distance,
        y: cell.y * CELL_SIZE + half + dy * distance,
        rotation: (quarters % 4) * (Math.PI / 2),
      });
      // The shadow falls on the neighbour, its dark edge turned back towards the wall.
      shadows.push(at(shadow, half + SHADOW_DEPTH / 2, side + 2));
      edges.push(at(lit, half - LIT_DEPTH / 2, side));
    });
  }
  // All lit edges after all shadows, so no shadow dulls a neighbouring edge.
  return shadows.concat(edges);
}

/**
 * Visible cells only: textures, lit wall edges and wall shadows. Explored cells draw nothing here (the fog layer
 * paints them), and a shadow stays inside the visible cell that its `wallEdges` side faces.
 */
export function createTerrainLayer(context: PixiLayerContext): PixiLayer {
  const root = new Container({ label: "terrain" });
  const tileSprites = root.addChild(new Container({ label: "terrain-tiles" }));
  const wallSprites = root.addChild(new Container({ label: "terrain-walls" }));
  let atlas = createAtlas(context, terrainTiles(MAP_PALETTES[context.theme]));
  let built: MapFrame | null = null;

  const clear = () => {
    placeSprites(tileSprites, []);
    placeSprites(wallSprites, []);
    built = null;
  };

  return {
    root,
    update({ frame }) {
      if (frame === built) return;
      built = frame;
      const visible = frame.cells.filter((cell) => cell.visibility === "visible");
      placeSprites(
        tileSprites,
        visible.map((cell) => ({
          texture: atlas.textures[TERRAINS.indexOf(cell.terrain) * VARIANTS + cell.variant]!,
          x: cell.x * CELL_SIZE,
          y: cell.y * CELL_SIZE,
        })),
      );
      const [shadow, lit] = atlas.textures.slice(TERRAINS.length * VARIANTS);
      placeSprites(wallSprites, wallOverlays(visible, shadow!, lit!));
    },
    setTheme(theme) {
      clear();
      atlas.destroy();
      atlas = createAtlas(context, terrainTiles(MAP_PALETTES[theme]));
    },
    destroy() {
      root.destroy({ children: true });
      atlas.destroy();
    },
  };
}
