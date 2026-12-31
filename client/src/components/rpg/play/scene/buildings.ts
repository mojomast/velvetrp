import { EMBER, LAMP, glow, puff, smoke } from "./light";
import { clamp, css, lerp, mix, smooth, type Rgb } from "./math";
import {
  box,
  drum,
  face,
  fillFace,
  line,
  patch,
  seen,
  standing,
  trace,
  type Face,
  type Point,
  type Spot,
} from "./solids";
import { across, down, lit, veil, type Stage } from "./stage";

const DARK_WOOD: Rgb = [84, 62, 50];
const SNOW: Rgb = [228, 235, 248];
export const PLASTER: readonly Rgb[] = [
  [206, 190, 164],
  [190, 170, 146],
  [214, 202, 184],
  [178, 156, 136],
];
export const STONE: readonly Rgb[] = [
  [158, 150, 142],
  [144, 140, 138],
  [172, 160, 146],
];
const ROOFS: readonly Rgb[] = [
  [150, 88, 68],
  [132, 80, 66],
  [116, 90, 82],
  [106, 100, 108],
  [160, 104, 74],
];
const THATCH: Rgb = [166, 138, 92];

const pick = <T>(stage: Stage, list: readonly T[]): T => list[Math.floor(stage.random() * list.length)]!;
/** Pixels of the finished picture one metre takes at this distance. */
const fineness = (stage: Stage, z: number) => (stage.focal / z) * stage.density;

/** The dark a thing throws on the ground, away from the light. */
export function groundShade(stage: Stage, x: number, y: number, z: number, wide: number, strength = 0.5): void {
  const scale = stage.focal / z;
  const side = stage.toLight[0] > 0 ? -1 : 1;
  puff(
    stage.pen,
    across(stage, x + side * wide * 0.3, z),
    down(stage, y, z) + 0.5,
    wide * scale * 0.95,
    mix(stage.hour.cloudDark, [8, 8, 16], 0.5),
    strength * (1 - veil(stage, z)),
    0.13,
  );
}

/** One window: a lamp behind it after dusk, the sky in its panes by day. */
export function window(
  stage: Stage,
  side: Face,
  u: number,
  v: number,
  wide: number,
  tall: number,
  chance = 0.62,
): void {
  const { hour, random, pen } = stage;
  const on = random() < chance * hour.lamps;
  const warmth = random();
  const fine = fineness(stage, side.z);
  if (fine > 2.4)
    patch(
      stage,
      side,
      u - wide * 0.68,
      v - tall * 0.14,
      u + wide * 0.68,
      v + tall * 1.1,
      mix(side.color, [30, 20, 24], 0.55),
    );
  if (!on) {
    patch(
      stage,
      side,
      u - wide / 2,
      v,
      u + wide / 2,
      v + tall,
      mix(mix(side.color, [20, 24, 36], 0.72), hour.middle, 0.16),
    );
    return;
  }
  const color = mix(LAMP, warmth > 0.5 ? [255, 222, 160] : [255, 160, 84], Math.abs(warmth - 0.5) * 1.4);
  patch(stage, side, u - wide / 2, v, u + wide / 2, v + tall, mix(color, side.color, 1 - hour.lamps), 0.97);
  patch(stage, side, u - wide / 2, v, u + wide / 2, v + tall * 0.45, [255, 244, 206], 0.4 * hour.lamps);
  if (fine > 5) {
    line(stage, side.on(u, v), side.on(u, v + tall), DARK_WOOD, 0.4, 0.8);
    line(stage, side.on(u - wide / 2, v + tall * 0.55), side.on(u + wide / 2, v + tall * 0.55), DARK_WOOD, 0.4, 0.8);
  }
  const [x, y] = side.on(u, v + tall / 2);
  glow(pen, x, y, 5 + fine * 1.5, LAMP, 0.42 * hour.lamps * (1 - veil(stage, side.z) * 0.6));
}

/** Rows of tiles, bundles of straw, or snow over both. */
function cover(stage: Stage, roof: Face, thatched: boolean, rows: number): void {
  const { pen, random, details } = stage;
  fillFace(stage, roof, 0.1, 0.06);
  const fine = fineness(stage, roof.z);
  if (details.cold || fine < 2.2) return;
  for (let i = 1; i < rows; i += 1)
    line(stage, roof.on(0, i / rows), roof.on(1, i / rows), [24, 16, 26], 0.35, thatched ? 0.12 : 0.24);
  const spots = Math.min(46, Math.round(fine * 6));
  for (let i = 0; i < spots; i += 1) {
    const u = random() * 0.94;
    const row = Math.floor(random() * rows) / rows;
    patch(
      stage,
      roof,
      u,
      row,
      u + 0.03 + random() * 0.05,
      row + 1 / rows,
      random() < 0.5 ? [255, 214, 170] : [20, 12, 24],
      thatched ? 0.06 : 0.11,
    );
  }
  pen.lineCap = "butt";
}

export interface House {
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** Gable side, along the ridge, up to the eaves, and from there to the ridge. */
  wide: number;
  deep: number;
  tall: number;
  rise: number;
  walls?: Rgb;
  roof?: Rgb;
  timbered?: boolean;
  thatched?: boolean;
  chimney?: boolean;
  /** Chance that a window is lit after dusk. */
  lamps?: number;
  windows?: boolean;
  /** How far it has sunk to one side, in radians. */
  sunk?: number;
}

export function house(stage: Stage, spec: House): void {
  if (!spec.sunk) return upright(stage, spec);
  const { pen } = stage;
  const x = across(stage, spec.x, spec.z);
  const y = down(stage, spec.y, spec.z);
  pen.save();
  pen.translate(x, y);
  pen.rotate(spec.sunk);
  pen.translate(-x, -y);
  upright(stage, spec);
  pen.restore();
}

function upright(stage: Stage, spec: House): void {
  const { random, details, density, toLight, hour } = stage;
  const { wide, deep, tall, rise } = spec;
  const at = standing(spec.x, spec.y - 1.5, spec.z, spec.yaw);
  const foot = 1.5;
  const eaves = foot + tall;
  const ridge = eaves + rise;
  const w = wide / 2;
  const d = deep / 2;
  const wall = spec.walls ?? pick(stage, PLASTER);
  const thatched = spec.thatched ?? false;
  const roofColor = details.cold ? SNOW : (spec.roof ?? (thatched ? THATCH : pick(stage, ROOFS)));
  const timbered = spec.timbered ?? random() < 0.55;
  const fine = fineness(stage, spec.z);
  groundShade(stage, spec.x, spec.y, spec.z, Math.max(wide, deep) * 0.9);

  const long = [
    face(stage, [at(w, 0, -d), at(w, 0, d), at(w, eaves, d), at(w, eaves, -d)], wall),
    face(stage, [at(-w, 0, d), at(-w, 0, -d), at(-w, eaves, -d), at(-w, eaves, d)], wall),
  ].filter((side): side is Face => side !== null);
  const gables = [
    face(stage, [at(-w, 0, -d), at(w, 0, -d), at(w, eaves, -d), at(0, ridge, -d), at(-w, eaves, -d)], wall),
    face(stage, [at(w, 0, d), at(-w, 0, d), at(-w, eaves, d), at(0, ridge, d), at(w, eaves, d)], wall),
  ].filter((side): side is Face => side !== null);

  for (const side of [...long, ...gables]) {
    fillFace(stage, side, 0.3);
    const gable = side.spots.length === 5;
    // The gable is measured by its rectangle below the eaves.
    if (gable) {
      const [a, b, c, , e] = side.spots as [Spot, Spot, Spot, Spot, Spot];
      side.on = (u, v) => [
        lerp(lerp(a[0], b[0], u), lerp(e[0], c[0], u), v),
        lerp(lerp(a[1], b[1], u), lerp(e[1], c[1], u), v),
      ];
    }
    const length = gable ? wide : deep;
    const base = foot / eaves;
    if (fine > 2.2) {
      patch(
        stage,
        side,
        0,
        0,
        1,
        base + 0.1,
        lit(stage, [122, 114, 110], side.normal, side.z, side.spots[0]![0]),
        0.75,
      );
      // The roof's own shade under the eaves.
      if (!gable) patch(stage, side, 0, 0.86, 1, 1, [16, 10, 24], 0.32);
    }
    if (timbered && fine > 2.6) {
      const beam = lit(stage, DARK_WOOD, side.normal, side.z, side.spots[0]![0]);
      const thick = Math.max(0.45, (fine / density) * 0.2);
      const posts = Math.max(2, Math.round(length / 2.4));
      for (let i = 0; i <= posts; i += 1) line(stage, side.on(i / posts, base), side.on(i / posts, 1), beam, thick);
      line(stage, side.on(0, 0.62), side.on(1, 0.62), beam, thick);
      line(stage, side.on(0, 1), side.on(1, 1), beam, thick);
      if (gable) {
        const top = side.spots[3]!;
        line(stage, side.on(0.5, 1), top, beam, thick);
        line(stage, side.on(0.25, 1), side.on(0.5, 1 + (rise / eaves) * 0.5), beam, thick);
        line(stage, side.on(0.75, 1), side.on(0.5, 1 + (rise / eaves) * 0.5), beam, thick);
      } else if (random() < 0.7) {
        line(stage, side.on(0, base), side.on(1 / posts, 0.62), beam, thick);
        line(stage, side.on(1, base), side.on(1 - 1 / posts, 0.62), beam, thick);
      }
    }
    if (spec.windows === false) continue;
    const chance = spec.lamps ?? 0.6;
    const floors = tall > 5.2 ? 2 : 1;
    const bays = Math.max(1, Math.floor(length / 2.7));
    const door = gable ? Math.floor(random() * bays) : -1;
    for (let floor = 0; floor < floors; floor += 1)
      for (let bay = 0; bay < bays; bay += 1) {
        const u = (bay + 0.5) / bays;
        const sill = (foot + (floor * tall) / floors + (tall / floors) * 0.34) / eaves;
        if (floor === 0 && bay === door) {
          patch(
            stage,
            side,
            u - 0.65 / length,
            base * 0.9,
            u + 0.65 / length,
            (foot + 2.3) / eaves,
            mix(side.color, [44, 26, 22], 0.72),
          );
          continue;
        }
        if (random() < 0.22) continue;
        window(stage, side, u, sill, 0.95 / length, 1.25 / eaves, chance);
      }
    if (gable && rise > 2.6 && random() < 0.7)
      window(stage, side, 0.5, 1.02 + (rise / eaves) * 0.12, 0.8 / length, 1 / eaves, chance);
  }

  // Two slopes, standing out over the walls on every side; the far one first.
  const out = thatched ? 0.75 : 0.5;
  const drop = (rise / w) * out;
  const thick = thatched ? 0.55 : 0.22;
  const slopes = ([1, -1] as const).map((s) =>
    face(
      stage,
      s > 0
        ? [
            at(w + out, eaves - drop, -d - out),
            at(w + out, eaves - drop, d + out),
            at(0, ridge, d + out),
            at(0, ridge, -d - out),
          ]
        : [
            at(-w - out, eaves - drop, d + out),
            at(-w - out, eaves - drop, -d - out),
            at(0, ridge, -d - out),
            at(0, ridge, d + out),
          ],
      roofColor,
    ),
  );
  const front = Math.cos(spec.yaw) > 0 ? -d - out : d + out;
  for (const slope of slopes)
    if (slope) cover(stage, slope, thatched, Math.max(4, Math.round(Math.hypot(w, rise) / 0.8)));
  // The thickness of the roof along the gable that faces the viewer.
  const barge = mix(
    lit(
      stage,
      details.cold ? SNOW : thatched ? THATCH : DARK_WOOD,
      [0, 0.1, -0.9],
      spec.z,
      across(stage, spec.x, spec.z),
    ),
    [0, 0, 0],
    0.12,
  );
  const edge = [at(-w - out, eaves - drop, front), at(0, ridge, front), at(w + out, eaves - drop, front)].map((p) =>
    seen(stage, p),
  ) as [Spot, Spot, Spot];
  const wideLine = Math.max(0.5, (fine / density) * thick * 1.6);
  line(stage, edge[0], edge[1], barge, wideLine);
  line(stage, edge[1], edge[2], barge, wideLine);
  // Low light catches the ridge and the edge that faces it.
  const rim = clamp(0.75 - toLight[1] * 0.7) * (1 - veil(stage, spec.z)) * (stage.moon ? 0.5 : 1);
  line(stage, seen(stage, at(0, ridge, -d - out)), seen(stage, at(0, ridge, d + out)), hour.glow, 0.7, rim * 0.75);
  line(stage, edge[1], edge[toLight[0] > 0 ? 2 : 0], hour.glow, 0.6, rim * 0.6);

  if (spec.chimney ?? random() < 0.6) {
    const along = (random() - 0.5) * deep * 0.6;
    const stack = box(
      stage,
      (r, u, a) => at(r + w * 0.24, u, a + along),
      { wide: 0.95, deep: 0.95, tall: rise * 0.75 + 1.3, from: eaves + rise * 0.45 },
      [128, 100, 90],
      details.cold ? SNOW : [70, 58, 60],
    );
    for (const side of stack.walls) fillFace(stage, side, 0.1);
    if (stack.top) fillFace(stage, stack.top, 0);
    if (random() < 0.55) {
      const [sx, sy] = seen(stage, at(w * 0.24, ridge + 1.2 + rise * 0.2, along));
      smoke(stage, sx, sy, 18 + (fine / density) * 9, 1 + (fine / density) * 0.35);
    }
  }
}

/** A square tower with a pointed roof, battlements, or an open belfry with its bell. */
export function tower(
  stage: Stage,
  at: { x: number; y: number; z: number; yaw: number },
  size: { wide: number; tall: number },
  head: "spire" | "battlements" | "belfry",
  walls: Rgb = STONE[0]!,
  roofColor: Rgb = [92, 92, 108],
): void {
  const { details, hour, pen } = stage;
  const spot = standing(at.x, at.y - 2, at.z, at.yaw);
  const { wide, tall } = size;
  const top = tall + 2;
  const fine = fineness(stage, at.z);
  groundShade(stage, at.x, at.y, at.z, wide * 1.2);
  const body = box(stage, spot, { wide, deep: wide, tall: top }, walls);
  for (const side of body.walls) {
    fillFace(stage, side, 0.3);
    stones(stage, side, wide, top, fine);
    const rows = Math.max(1, Math.floor(tall / 6));
    for (let i = 0; i < rows; i += 1)
      window(stage, side, 0.5, (2 + ((i + 0.55) * tall) / rows) / top, 0.85 / wide, 1.9 / top, 0.7);
    for (const v of [0.34, 0.68])
      line(stage, side.on(0, v), side.on(1, v), mix(side.color, [255, 240, 220], 0.12), 0.5, 0.7);
  }
  const cap = details.cold ? SNOW : roofColor;
  if (head === "battlements") {
    const crown = box(stage, spot, { wide: wide * 1.16, deep: wide * 1.16, tall: 1.6, from: top }, walls);
    for (const side of crown.walls) {
      fillFace(stage, side, 0.24);
      const teeth = 5;
      for (let i = 0; i < teeth; i += 1) {
        pen.fillStyle = css(side.color);
        pen.beginPath();
        const u = i / teeth;
        trace(stage, [
          side.on(u, 0.95),
          side.on(u + 0.55 / teeth, 0.95),
          side.on(u + 0.55 / teeth, 1.75),
          side.on(u, 1.75),
        ]);
        pen.fill();
      }
    }
    return;
  }
  let from = top;
  if (head === "belfry") {
    // Open on four sides: the sky shows behind the bell.
    const open = 4.6;
    const back = standing(at.x, at.y - 2, at.z, at.yaw);
    const w = wide / 2;
    const post = lit(stage, walls, [0, 0, -1], at.z, across(stage, at.x, at.z));
    const corners: [number, number][] = [
      [-w, w],
      [w, w],
      [-w, -w],
      [w, -w],
    ];
    for (const [r, a] of corners) {
      const pillar = box(
        stage,
        (x, y, z) => back(r * 0.86 + x, y, a * 0.86 + z),
        { wide: wide * 0.17, deep: wide * 0.17, tall: open, from: top },
        walls,
      );
      for (const side of pillar.walls) fillFace(stage, side, 0.1);
    }
    const [bx, by] = seen(stage, spot(0, top + open * 0.9, 0));
    const scale = stage.focal / at.z;
    const r = wide * 0.26 * scale;
    glow(pen, bx, by + r, r * 4, LAMP, 0.35 * hour.lamps);
    const brass = pen.createLinearGradient(bx - r, 0, bx + r, 0);
    const metal: Rgb = [214, 164, 84];
    const left = lit(stage, metal, [-1, 0.2, -0.2], at.z, bx);
    const right = lit(stage, metal, [1, 0.2, -0.2], at.z, bx);
    brass.addColorStop(0, css(left));
    brass.addColorStop(0.5, css(mix(mix(left, right, 0.5), [255, 220, 150], 0.12)));
    brass.addColorStop(1, css(right));
    pen.fillStyle = brass;
    pen.beginPath();
    pen.moveTo(bx - r * 0.36, by);
    pen.quadraticCurveTo(bx, by - r * 0.4, bx + r * 0.36, by);
    pen.quadraticCurveTo(bx + r * 0.6, by + r * 1.3, bx + r, by + r * 1.8);
    pen.lineTo(bx - r, by + r * 1.8);
    pen.quadraticCurveTo(bx - r * 0.6, by + r * 1.3, bx - r * 0.36, by);
    pen.fill();
    pen.fillStyle = css(mix(post, [0, 0, 0], 0.4));
    pen.beginPath();
    pen.arc(bx, by + r * 1.92, r * 0.2, 0, 7);
    pen.fill();
    from = top + open;
  }
  pyramid(stage, spot, wide * 1.22, from - 0.2, head === "spire" ? wide * 1.75 : wide * 0.95, cap);
}

/** Scattered blocks and joints: enough for the eye to see masonry. */
export function stones(stage: Stage, side: Face, wide: number, tall: number, fine: number): void {
  if (fine < 3) return;
  const { random } = stage;
  const course = 1.1;
  const rows = Math.floor(tall / course);
  const count = Math.min(80, Math.round((wide * tall) / 3.4));
  for (let i = 0; i < count; i += 1) {
    const v = (Math.floor(random() * rows) * course) / tall;
    const u = random() * 0.9;
    patch(
      stage,
      side,
      u,
      v + 0.004,
      Math.min(1, u + (0.9 + random()) / wide),
      v + (course * 0.86) / tall,
      random() < 0.5 ? [255, 236, 210] : [14, 10, 24],
      0.05 + random() * 0.07,
    );
  }
}

export function pyramid(
  stage: Stage,
  spot: (r: number, u: number, a: number) => Point,
  wide: number,
  from: number,
  rise: number,
  color: Rgb,
): void {
  const w = wide / 2;
  const tip = spot(0, from + rise, 0);
  const sides = [
    [spot(w, from, w), spot(-w, from, w), tip],
    [spot(w, from, -w), spot(w, from, w), tip],
    [spot(-w, from, w), spot(-w, from, -w), tip],
    [spot(-w, from, -w), spot(w, from, -w), tip],
  ] as const;
  for (const points of sides) {
    const side = face(stage, points, color);
    if (!side) continue;
    fillFace(stage, side, 0.15, 0.08);
    const [a, b, c] = side.spots as [Spot, Spot, Spot];
    if (fineness(stage, side.z) > 3 && !stage.details.cold)
      for (let i = 1; i < 9; i += 1) {
        const k = i / 9;
        line(
          stage,
          [lerp(a[0], c[0], k), lerp(a[1], c[1], k)],
          [lerp(b[0], c[0], k), lerp(b[1], c[1], k)],
          [16, 12, 28],
          0.35,
          0.22,
        );
      }
    line(stage, stage.toLight[0] > 0 ? b : a, c, stage.hour.glow, 0.6, 0.35 * (1 - veil(stage, side.z)));
  }
}

/** A long wall with battlements, or half of one where it has fallen. */
export function rampart(
  stage: Stage,
  at: { x: number; y: number; z: number; yaw: number },
  size: { long: number; tall: number; deep: number },
  color: Rgb,
  broken = 0,
): void {
  const spot = standing(at.x, at.y - 2, at.z, at.yaw);
  const fine = fineness(stage, at.z);
  const { long, tall, deep } = size;
  const { random, pen, noise } = stage;
  groundShade(stage, at.x, at.y, at.z, long * 0.5, 0.35);
  const edge = (u: number) =>
    tall + 2 - broken * tall * smooth(0.25, 0.8, noise.soft(u * 4 + at.x, at.z, 3) + Math.abs(u - 0.5) * 0.5);
  const parts = 26;
  const crest: Point[] = [];
  for (let i = parts; i >= 0; i -= 1) {
    const u = i / parts;
    const rough = broken ? (random() - 0.5) * 1.1 : 0;
    crest.push(spot((u - 0.5) * long, edge(u) + rough, -deep / 2));
  }
  const top = crest.map(([x, y, z]) => seen(stage, [x, y, z + deep]));
  const nearTop = crest.map((point) => seen(stage, point));
  const crown = lit(stage, stage.details.cold ? SNOW : color, [0, 1, 0], at.z, across(stage, at.x, at.z));
  pen.fillStyle = css(crown);
  for (let i = 0; i < parts; i += 1) {
    pen.beginPath();
    trace(stage, [nearTop[i]!, nearTop[i + 1]!, top[i + 1]!, top[i]!]);
    pen.fill();
  }
  const front = face(stage, [spot(-long / 2, 0, -deep / 2), spot(long / 2, 0, -deep / 2), ...crest], color);
  if (!front) return;
  fillFace(stage, front, 0.3);
  const quad = face(
    stage,
    [
      spot(-long / 2, 0, -deep / 2),
      spot(long / 2, 0, -deep / 2),
      spot(long / 2, tall + 2, -deep / 2),
      spot(-long / 2, tall + 2, -deep / 2),
    ],
    color,
  );
  if (quad) {
    pen.save();
    pen.beginPath();
    trace(stage, front.spots);
    pen.clip();
    stones(stage, quad, long, tall + 2, fine);
    pen.restore();
    if (!broken) {
      const teeth = Math.round(long / 2.6);
      for (let i = 0; i < teeth; i += 1) {
        const tooth = box(
          stage,
          (r, u, a) => spot(-long / 2 + ((i + 0.5) * long) / teeth + r, u, a - deep / 2 + 0.4),
          { wide: 1.4, deep: 0.8, tall: 1.4, from: tall + 1.9 },
          color,
        );
        for (const side of tooth.walls) fillFace(stage, side, 0.1);
      }
    }
  }
}

/** An opening with a round or pointed head in a face: its outline, from the left foot over the top to the right foot. */
export function arch(side: Face, u0: number, u1: number, v0: number, v1: number, pointed = false): Spot[] {
  const spots: Spot[] = [side.on(u0, v0)];
  const middle = (u0 + u1) / 2;
  const half = (u1 - u0) / 2;
  for (let i = 0; i <= 14; i += 1) {
    const k = i / 14;
    if (pointed) {
      const s = k < 0.5 ? k * 2 : (1 - k) * 2;
      const u =
        k < 0.5 ? lerp(u0, middle, 1 - Math.cos((s * Math.PI) / 2)) : lerp(u1, middle, 1 - Math.cos((s * Math.PI) / 2));
      spots.push(side.on(u, lerp(v0 + (v1 - v0) * 0.55, v1, Math.sin((s * Math.PI) / 2) ** 0.9)));
    } else {
      const angle = Math.PI * (1 - k);
      spots.push(side.on(middle + Math.cos(angle) * half, lerp(v0 + (v1 - v0) * 0.5, v1, Math.sin(angle))));
    }
  }
  spots.push(side.on(u1, v0));
  return spots;
}

/** Two towers and a wall between them, with the way going through. */
export function gatehouse(stage: Stage, x: number, y: number, z: number, big = 1): void {
  const color = STONE[2]!;
  rampart(stage, { x: x - 38 * big, y, z: z + 8, yaw: 0.05 }, { long: 52 * big, tall: 8 * big, deep: 3 }, color);
  rampart(stage, { x: x + 40 * big, y, z: z + 8, yaw: -0.05 }, { long: 56 * big, tall: 8 * big, deep: 3 }, color);
  rampart(stage, { x, y, z, yaw: 0 }, { long: 13 * big, tall: 12 * big, deep: 5 }, color);
  const front = face(
    stage,
    [
      [x - 6.5 * big, y, z - 2.6],
      [x + 6.5 * big, y, z - 2.6],
      [x + 6.5 * big, y + 12 * big, z - 2.6],
      [x - 6.5 * big, y + 12 * big, z - 2.6],
    ],
    color,
  );
  if (front) {
    const { pen, hour } = stage;
    pen.fillStyle = css(mix(front.color, [10, 8, 18], 0.8));
    pen.beginPath();
    trace(stage, arch(front, 0.24, 0.76, 0, 0.66));
    pen.fill();
    const [gx, gy] = front.on(0.5, 0.18);
    const scale = stage.focal / z;
    glow(pen, gx, gy, 9 * scale, LAMP, 0.55 * hour.lamps);
    for (let i = 1; i < 6; i += 1)
      line(stage, front.on(0.24 + i * 0.0867, 0.42), front.on(0.24 + i * 0.0867, 0.64), [18, 14, 20], 0.6, 0.8);
    line(stage, front.on(0.26, 0.5), front.on(0.74, 0.5), [18, 14, 20], 0.6, 0.8);
  }
  for (const side of [-1, 1])
    tower(
      stage,
      { x: x + side * 9.5 * big, y, z: z - 1, yaw: 0 },
      { wide: 8 * big, tall: 17 * big },
      "battlements",
      color,
    );
}

/** Halls with saw-tooth roofs and tall stacks; the fire inside lights the yard. */
export function furnaceHall(stage: Stage, x: number, y: number, z: number, fire: number): void {
  const { pen, random, hour, details } = stage;
  const brick: Rgb = [128, 88, 78];
  const scale = stage.focal / z;
  const long = 44;
  const deep = 24;
  const tall = 11;
  const spot = standing(x, y - 1, z, 0.24);
  // Stacks behind the hall.
  const stacks: [number, number, number][] = [
    [-15, 34, 1.9],
    [9, 41, 2.3],
    [15.5, 27, 1.5],
  ];
  for (const [right, high, thick] of stacks) {
    const [sx, , sz] = spot(right, 0, 9);
    const stack = drum(stage, sx, y, sz, { foot: thick * 1.35, head: thick * 0.8, tall: high }, brick);
    const mouth = down(stage, y + high, sz);
    const middle = across(stage, sx, sz);
    const rim = thick * 0.95 * scale;
    pen.fillStyle = css(lit(stage, [96, 70, 66], [0, 0.4, -0.7], sz, middle));
    pen.fillRect(middle - rim, mouth, rim * 2, 1.3 * scale);
    pen.fillRect(middle - rim * 1.06, mouth + 5 * scale, rim * 2.12, 0.6 * scale);
    if (fire > 0) glow(pen, middle, mouth, 8 * scale, EMBER, 0.55 * fire);
    smoke(stage, middle, mouth, stack.scale * high * 1.15, thick * scale * 0.85, fire);
  }
  groundShade(stage, x, y, z, long * 0.62);
  const body = box(stage, spot, { wide: long, deep, tall }, brick);
  for (const side of body.walls) {
    fillFace(stage, side, 0.35);
    stones(stage, side, long, tall, fineness(stage, z));
  }
  const teeth = 4;
  const one = long / teeth;
  const roof: Rgb = details.cold ? SNOW : [92, 80, 86];
  for (let i = 0; i < teeth; i += 1) {
    const from = -long / 2 + i * one;
    const slope = face(
      stage,
      [
        spot(from, tall, -deep / 2 - 0.4),
        spot(from, tall, deep / 2),
        spot(from + one * 0.72, tall + 6, deep / 2),
        spot(from + one * 0.72, tall + 6, -deep / 2 - 0.4),
      ].reverse() as Point[],
      roof,
    );
    const glass = face(
      stage,
      [
        spot(from + one, tall, -deep / 2),
        spot(from + one, tall, deep / 2),
        spot(from + one * 0.72, tall + 6, deep / 2),
        spot(from + one * 0.72, tall + 6, -deep / 2),
      ],
      [88, 96, 110],
    );
    const end = face(
      stage,
      [
        spot(from, tall - 0.2, -deep / 2),
        spot(from + one, tall - 0.2, -deep / 2),
        spot(from + one * 0.72, tall + 6, -deep / 2),
      ],
      brick,
    );
    if (slope) fillFace(stage, slope, 0.05);
    if (glass) {
      fillFace(stage, glass, 0.05);
      patch(stage, glass, 0.06, 0.12, 0.94, 0.88, mix(EMBER, LAMP, 0.4), 0.75 * Math.max(fire * 0.7, hour.lamps * 0.6));
    }
    if (end) {
      fillFace(stage, end, 0.05);
      line(stage, end.spots[0]!, end.spots[2]!, mix(end.color, hour.glow, 0.45), 0.8, 0.85);
      line(stage, end.spots[2]!, end.spots[1]!, mix(end.color, [0, 0, 0], 0.35), 0.8, 0.85);
    }
  }
  const front = body.walls.find((side) => Math.abs(side.normal[2]) > Math.abs(side.normal[0]));
  if (!front) return;
  for (let i = 0; i < 9; i += 1) if (i % 3 !== 1) window(stage, front, (i + 0.5) / 9, 0.72, 0.045, 0.13, 0.9);
  for (let i = 0; i < 3; i += 1) {
    const u = (i * 3 + 1.5) / 9;
    const mouth = arch(front, u - 0.068, u + 0.068, 0.02, 0.62);
    const surround = arch(front, u - 0.09, u + 0.09, 0, 0.7);
    pen.fillStyle = css(mix(front.color, [30, 18, 20], 0.45));
    pen.beginPath();
    trace(stage, surround);
    pen.fill();
    const [mx, my] = front.on(u, 0);
    const [, ty] = front.on(u, 0.62);
    const heat = pen.createLinearGradient(0, ty, 0, my);
    const cool = mix(front.color, [24, 14, 18], 0.75);
    heat.addColorStop(0, css(mix(cool, [255, 214, 140], fire)));
    heat.addColorStop(0.45, css(mix(cool, [255, 164, 74], fire)));
    heat.addColorStop(1, css(mix(cool, [226, 74, 30], fire)));
    pen.fillStyle = heat;
    pen.beginPath();
    trace(stage, mouth);
    pen.fill();
    glow(pen, mx, (my + ty) / 2, 17 * scale, EMBER, 0.5 * fire * (0.45 + hour.lamps * 0.55));
    // Light that lies on the yard.
    glow(pen, mx, my + 3 * scale, 20 * scale, EMBER, 0.45 * fire * (0.25 + hour.lamps * 0.75), 0.2);
  }
  // Heaps of ore and slag beside the hall.
  for (const [right, wide, high] of [
    [-33, 15, 6],
    [31, 12, 4.6],
    [38, 10, 3.4],
  ] as const) {
    const [hx, , hz] = spot(right, 0, -6);
    heap(stage, hx, y, hz, wide, high, [96, 84, 86]);
  }
  for (let i = 0; i < 26 * fire * hour.lamps; i += 1) {
    const [ex, ey] = front.on(random(), random() * 2.4);
    pen.fillStyle = css([255, 190, 110], 0.25 + random() * 0.6);
    pen.fillRect(ex + (random() - 0.3) * 40, ey, 0.9, 0.9);
  }
}

export function heap(stage: Stage, x: number, y: number, z: number, wide: number, high: number, color: Rgb): void {
  const { pen, random, toLight, noise, density } = stage;
  const side = toLight[0] > 0 ? 1 : -1;
  const foot = down(stage, y - 0.5, z);
  const middle = across(stage, x, z);
  const scale = stage.focal / z;
  const half = (wide * scale) / 2;
  const tall = high * scale;
  const body = stage.details.cold ? SNOW : color;
  // Tipped stone slides to a soft cone with a blunt top and a wide, uneven foot.
  const outline: Spot[] = [];
  const parts = 40;
  const start = random() * 40;
  const rise = (k: number) =>
    (1 - Math.abs(k)) ** 1.12 * (1 + 0.32 * Math.abs(k)) * 0.94 * (1 - Math.exp(-(1 - Math.abs(k)) * 9)) +
    (noise.soft(start + k * 7, 4, 4) - 0.5) * 0.16 * (1 - k * k);
  for (let i = 0; i <= parts; i += 1) {
    const k = (i / parts) * 2 - 1;
    outline.push([middle + k * half, foot - Math.max(0, rise(k)) * tall]);
  }
  const light = lit(stage, body, [side * 0.75, 0.62, -0.25], z, middle);
  const dark = lit(stage, color, [-side * 0.65, 0.3, -0.6], z, middle);
  const fill = pen.createLinearGradient(middle - half, 0, middle + half, 0);
  const stops: [number, Rgb][] = [
    [0, mix(dark, light, 0.12)],
    [0.42, mix(dark, light, 0.18)],
    [0.6, mix(dark, light, 0.62)],
    [1, light],
  ];
  for (const [at, tone] of stops) fill.addColorStop(side > 0 ? at : 1 - at, css(tone));
  pen.fillStyle = fill;
  pen.beginPath();
  trace(stage, outline);
  pen.fill();
  // Loose stone, finer towards the top, in streaks that run down the slope.
  const count = Math.min(420, Math.round(half * tall * 0.3 * density));
  for (let i = 0; i < count; i += 1) {
    const k = random() * 2 - 1;
    const up = rise(k) * random();
    const px = middle + k * half;
    const size = (0.4 + random() * 0.8) * Math.min(1.5, scale * 0.35) * (1.2 - up * 0.6);
    pen.fillStyle = css(random() < 0.5 ? mix(light, [255, 240, 220], 0.12) : mix(dark, [8, 6, 14], 0.4), 0.3);
    pen.fillRect(px, foot - up * tall, size * 1.5, size);
  }
}

/** The frame over a shaft, with its winding wheel and the house beside it. */
export function headframe(stage: Stage, x: number, y: number, z: number, high: number): void {
  const { pen, hour } = stage;
  const at = standing(x, y - 1, z, 0.5);
  const wood = (up: number): Rgb =>
    lit(stage, [104, 80, 64], [stage.toLight[0] > 0 ? 0.6 : -0.6, up, -0.5], z, across(stage, x, z));
  const scale = stage.focal / z;
  groundShade(stage, x, y, z, high * 0.6);
  const thick = Math.max(0.8, 0.75 * scale);
  pen.lineCap = "round";
  const spot = (r: number, u: number, a: number) => seen(stage, at(r, u, a));
  for (const a of [2.6, -2.6]) {
    const color = mix(wood(0.2), [0, 0, 0], a > 0 ? 0.3 : 0);
    line(stage, spot(-4.6, 0, a * 1.5), spot(-1.6, high, a * 0.6), color, thick);
    line(stage, spot(4.6, 0, a * 1.5), spot(1.6, high, a * 0.6), color, thick);
    line(stage, spot(14, 0, a * 1.5), spot(1.6, high * 0.96, a * 0.6), color, thick);
    for (let i = 1; i < 5; i += 1) {
      const k = i / 5;
      const w = lerp(4.6, 1.6, k);
      const b = lerp(4.6, 1.6, k - 0.2);
      const d = a * lerp(1.5, 0.6, k);
      line(stage, spot(-w, high * k, d), spot(w, high * k, d), color, thick * 0.6);
      line(
        stage,
        spot(i % 2 ? -b : b, high * (k - 0.2), a * lerp(1.5, 0.6, k - 0.2)),
        spot(i % 2 ? w : -w, high * k, d),
        color,
        thick * 0.45,
      );
    }
  }
  const [wx, wy] = spot(0, high + 1.4, 0);
  const radius = 2.9 * scale;
  pen.strokeStyle = css(mix(wood(0.5), [0, 0, 0], 0.25));
  pen.lineWidth = thick * 0.7;
  pen.beginPath();
  pen.ellipse(wx, wy, radius * 0.86, radius, 0, 0, 7);
  pen.stroke();
  for (let i = 0; i < 5; i += 1) {
    const angle = (i / 5) * Math.PI + 0.2;
    line(
      stage,
      [wx - Math.cos(angle) * radius * 0.84, wy - Math.sin(angle) * radius],
      [wx + Math.cos(angle) * radius * 0.84, wy + Math.sin(angle) * radius],
      wood(0.3),
      thick * 0.28,
    );
  }
  line(stage, [wx + radius * 0.6, wy - radius * 0.7], spot(24, 5, 0), [30, 24, 26], 0.5, 0.8);
  line(stage, spot(0, high, 0), spot(0, 1, 0), [30, 24, 26], 0.5, 0.8);
  const [lx, ly] = spot(-1.4, high * 0.42, -3);
  glow(pen, lx, ly, 10 * scale, LAMP, 0.6 * hour.lamps);
  house(stage, {
    x: x + 25,
    y,
    z: z + 3,
    yaw: -0.5,
    wide: 9,
    deep: 13,
    tall: 5,
    rise: 4,
    walls: [150, 118, 100],
    timbered: false,
    chimney: true,
    lamps: 0.9,
  });
  heap(stage, x - 21, y, z - 5, 20, 8, [104, 94, 92]);
}

/** Stalls under striped cloth. */
export function stall(stage: Stage, x: number, y: number, z: number, cloth: Rgb): void {
  const { pen, random, hour } = stage;
  const at = standing(x, y - 0.4, z, (random() - 0.5) * 0.5);
  const spot = (r: number, u: number, a: number) => seen(stage, at(r, u, a));
  const wood = lit(stage, [110, 84, 64], [0, 0.2, -0.9], z, across(stage, x, z));
  const scale = stage.focal / z;
  groundShade(stage, x, y, z, 4.4, 0.5);
  for (const [r, a] of [
    [-2.2, 1.4],
    [2.2, 1.4],
    [-2.2, -1.4],
    [2.2, -1.4],
  ] as const)
    line(stage, spot(r, 0, a), spot(r, 3, a), wood, Math.max(0.5, 0.2 * scale));
  const table = box(stage, at, { wide: 4.4, deep: 2.6, tall: 0.5, from: 0.9 }, [128, 98, 74]);
  for (const side of table.walls) fillFace(stage, side, 0.3);
  for (let i = 0; i < 9; i += 1) {
    const [gx, gy] = spot(-1.9 + i * 0.47, 1.6, -1);
    pen.fillStyle = css(
      lit(
        stage,
        [
          [176, 84, 60],
          [196, 160, 80],
          [104, 128, 72],
        ][i % 3] as unknown as Rgb,
        [0, 0.6, -0.6],
        z,
        gx,
      ),
    );
    pen.beginPath();
    pen.arc(gx, gy, 0.26 * scale, 0, 7);
    pen.fill();
  }
  glow(pen, ...spot(0, 2.4, -1), 4.5 * scale, LAMP, 0.55 * hour.lamps);
  const roof = face(stage, [at(-2.6, 2.7, -2), at(2.6, 2.7, -2), at(2.6, 4, 1.4), at(-2.6, 4, 1.4)], cloth);
  if (!roof) return;
  for (let i = 0; i < 7; i += 1)
    patch(
      stage,
      roof,
      i / 7,
      0,
      (i + 1) / 7 + 0.004,
      1,
      i % 2 ? lit(stage, [226, 212, 186], roof.normal, z, roof.spots[0]![0]) : roof.color,
    );
}

/** A round well under a small roof. */
export function wellHead(stage: Stage, x: number, y: number, z: number): void {
  const { pen, hour } = stage;
  const scale = stage.focal / z;
  groundShade(stage, x, y, z, 3.6);
  const middle = across(stage, x, z);
  const wood = lit(stage, [104, 78, 60], [0.3, 0.2, -0.8], z, middle);
  const ring = drum(stage, x, y, z, { foot: 1.9, head: 1.9, tall: 1.5 }, STONE[0]!);
  pen.fillStyle = css(lit(stage, STONE[2]!, [0, 1, 0], z, middle));
  pen.beginPath();
  pen.ellipse(middle, ring.top, 1.95 * scale, 0.42 * scale, 0, 0, 7);
  pen.fill();
  pen.fillStyle = css([12, 12, 22]);
  pen.beginPath();
  pen.ellipse(middle, ring.top, 1.45 * scale, 0.28 * scale, 0, 0, 7);
  pen.fill();
  for (const side of [-1, 1])
    line(
      stage,
      [middle + side * 1.6 * scale, ring.top],
      [middle + side * 1.6 * scale, ring.top - 3 * scale],
      wood,
      0.28 * scale,
    );
  line(
    stage,
    [middle - 1.7 * scale, ring.top - 2.2 * scale],
    [middle + 1.7 * scale, ring.top - 2.2 * scale],
    wood,
    0.34 * scale,
  );
  line(stage, [middle, ring.top - 2.2 * scale], [middle, ring.top - 0.9 * scale], [40, 30, 28], 0.5);
  pen.fillStyle = css(wood);
  pen.fillRect(middle - 0.36 * scale, ring.top - 0.95 * scale, 0.72 * scale, 0.7 * scale);
  pyramid(stage, standing(x, y, z, 0.4), 4.6, 4.3, 2.2, stage.details.cold ? SNOW : ROOFS[1]!);
  glow(pen, middle + 1.5 * scale, ring.top - 2 * scale, 5 * scale, LAMP, 0.6 * hour.lamps);
}

/** Stone arches carrying a way from one bank to the other. */
export function bridge(stage: Stage, from: Point, to: Point, arches: number, thick: number): void {
  const { pen, hour, random } = stage;
  const color = STONE[2]!;
  const parts = arches * 12;
  const spring = 1;
  const at = (u: number, up: number, side = 0): Point => {
    const dx = to[0] - from[0];
    const dz = to[2] - from[2];
    const long = Math.hypot(dx, dz);
    const rise = Math.sin(u * Math.PI) * 7;
    return [
      from[0] + dx * u + (dz / long) * side,
      up + lerp(from[1], to[1], u) + rise,
      from[2] + dz * u - (dx / long) * side,
    ];
  };
  const dx = to[0] - from[0];
  const dz = to[2] - from[2];
  const long = Math.hypot(dx, dz);
  let normal: Point = [dz / long, 0, -dx / long];
  let near = thick / 2;
  if (normal[2] > 0) {
    normal = [-normal[0], 0, -normal[2]];
    near = -near;
  }
  const outline = (side: number): Spot[] => {
    const under: Spot[] = [];
    for (let i = 0; i <= parts; i += 1) {
      const u = i / parts;
      const k = (u * arches) % 1;
      const pier = k < 0.09 || k > 0.91 || i === 0 || i === parts;
      const open = Math.sqrt(Math.max(0, 1 - ((k - 0.5) / 0.41) ** 2));
      const deck = Math.sin(u * Math.PI) * 7 + lerp(from[1], to[1], u);
      const point = at(u, 0, side);
      const y = pier ? -3 : lerp(spring - 2, deck - 1.6, open);
      under.push(seen(stage, [point[0], y, point[2]]));
    }
    return under;
  };
  const deck = (up: number, side: number): Spot[] => {
    const spots: Spot[] = [];
    for (let i = parts; i >= 0; i -= 1) spots.push(seen(stage, at(i / parts, up, side)));
    return spots;
  };
  const middle = across(stage, (from[0] + to[0]) / 2, (from[2] + to[2]) / 2);
  const z = (from[2] + to[2]) / 2;
  const tone = mix(lit(stage, color, normal, z, middle), lit(stage, color, [0, 1, 0], z, middle), 0.3);
  // The far side shows through the arches as their dark inner face.
  pen.fillStyle = css(mix(tone, [12, 10, 24], 0.5));
  pen.beginPath();
  trace(stage, [...outline(-near), ...deck(0, -near)]);
  pen.fill();
  pen.fillStyle = css(lit(stage, stage.details.cold ? SNOW : [168, 154, 134], [0, 1, 0], z, middle));
  pen.beginPath();
  trace(stage, [...deck(0, near), ...deck(0, -near).reverse()]);
  pen.fill();
  const [, top] = seen(stage, at(0.5, 3, near));
  const [, base] = seen(stage, at(0.5, -8, near));
  const fill = pen.createLinearGradient(0, top, 0, base);
  fill.addColorStop(0, css(mix(tone, [255, 240, 214], 0.1)));
  fill.addColorStop(1, css(mix(tone, hour.cloudDark, 0.3)));
  pen.fillStyle = fill;
  pen.beginPath();
  trace(stage, [...outline(near), ...deck(1.3, near)]);
  pen.fill();
  // Stones around each arch, the parapet's lit edge, and lamps on the piers.
  for (let i = 0; i < parts * 3; i += 1) {
    const u = random();
    const [x, y] = seen(stage, at(u, -0.4 - random() * 2, near));
    const s = stage.focal / at(u, 0, near)[2];
    pen.fillStyle = css(random() < 0.5 ? [255, 238, 214] : [12, 10, 24], 0.1);
    pen.fillRect(x, y, 1.5 * s, 0.6 * s);
  }
  const crest = deck(1.3, near);
  for (let i = 0; i < crest.length - 1; i += 1)
    line(stage, crest[i]!, crest[i + 1]!, mix(tone, hour.glow, 0.5), 0.9, 0.85);
  for (let i = 1; i < arches; i += 1) {
    const u = i / arches;
    const [x, y] = seen(stage, at(u, 1.3, near));
    const s = stage.focal / at(u, 0, near)[2];
    line(stage, [x, y], [x, y - 2.6 * s], mix(tone, [0, 0, 0], 0.5), Math.max(0.6, 0.22 * s));
    if (hour.lamps > 0.05) {
      pen.fillStyle = css([255, 226, 164], hour.lamps);
      pen.fillRect(x - 0.3 * s, y - 3.3 * s, 0.6 * s, 0.8 * s);
      glow(pen, x, y - 2.8 * s, 8 * s, LAMP, 0.6 * hour.lamps);
    }
  }
}

/** Small boats with their sail furled, up to a ship with three masts. */
export function boat(stage: Stage, x: number, z: number, long: number, masts: number, way: 1 | -1 = 1): void {
  const { pen, hour, random } = stage;
  const scale = stage.focal / z;
  const cx = across(stage, x, z);
  const water = down(stage, 0, z);
  const s = long * scale;
  const side = stage.toLight[0] > 0 ? 1 : -1;
  const hull = lit(stage, [98, 66, 50], [side * 0.3, 0, -0.9], z, cx);
  const rail = lit(stage, [186, 144, 98], [side * 0.5, 0.5, -0.5], z, cx);
  const X = (u: number) => cx + way * u * s;
  const free = s * (masts > 1 ? 0.115 : 0.12);
  const spars = lit(stage, [120, 90, 66], [side * 0.6, 0.1, -0.7], z, cx);
  const cloth = lit(stage, [224, 208, 178], [side * 0.6, 0.3, -0.6], z, cx);
  for (let i = 0; i < masts; i += 1) {
    const u = masts === 1 ? -0.02 : lerp(-0.28, 0.3, i / (masts - 1));
    const high = s * (masts === 1 ? 0.95 : i === 1 ? 0.92 : 0.76);
    const foot = water - free * 0.6;
    line(stage, [X(u), foot], [X(u), foot - high], spars, Math.max(0.7, s * 0.012));
    for (const end of [-0.18, 0.2])
      line(stage, [X(u), foot - high * 0.95], [X(u + end), foot - free * 0.4], [22, 18, 26], 0.35, 0.5);
    if (masts === 1) {
      // One sail, half taken in.
      pen.fillStyle = css(cloth, 0.95);
      pen.beginPath();
      pen.moveTo(X(u + 0.02), foot - high * 0.93);
      pen.quadraticCurveTo(X(u + 0.27), foot - high * 0.5, X(u + 0.34), foot - high * 0.2);
      pen.quadraticCurveTo(X(u + 0.18), foot - high * 0.13, X(u + 0.02), foot - high * 0.16);
      pen.fill();
      pen.fillStyle = css(mix(cloth, hour.cloudDark, 0.4), 0.6);
      pen.beginPath();
      pen.moveTo(X(u + 0.02), foot - high * 0.93);
      pen.quadraticCurveTo(X(u + 0.13), foot - high * 0.5, X(u + 0.12), foot - high * 0.15);
      pen.lineTo(X(u + 0.02), foot - high * 0.16);
      pen.fill();
    } else
      for (const level of [0.4, 0.64, 0.84]) {
        const half = 0.15 * (1.25 - level);
        const y = foot - high * level;
        line(stage, [X(u - half), y], [X(u + half), y], spars, Math.max(0.5, s * 0.007));
        pen.strokeStyle = css(cloth);
        pen.lineWidth = Math.max(0.8, s * 0.017);
        pen.lineCap = "round";
        pen.beginPath();
        pen.moveTo(X(u - half * 0.94), y + s * 0.011);
        pen.quadraticCurveTo(X(u), y + s * 0.024, X(u + half * 0.94), y + s * 0.011);
        pen.stroke();
      }
  }
  if (masts > 1)
    line(stage, [X(0.44), water - free * 1.4], [X(0.64), water - free * 2.4], spars, Math.max(0.6, s * 0.01));
  const paint = pen.createLinearGradient(0, water - free * 1.6, 0, water + 1);
  paint.addColorStop(0, css(mix(hull, rail, 0.25)));
  paint.addColorStop(1, css(mix(hull, [6, 6, 16], 0.45)));
  pen.fillStyle = paint;
  pen.beginPath();
  pen.moveTo(X(-0.46), water - free * (masts > 1 ? 1.9 : 1.05));
  pen.quadraticCurveTo(X(0), water - free * 0.55, X(0.5), water - free * 1.5);
  pen.quadraticCurveTo(X(0.42), water - free * 0.2, X(0.32), water + 0.8);
  pen.lineTo(X(-0.36), water + 0.8);
  pen.quadraticCurveTo(X(-0.45), water - free * 0.4, X(-0.46), water - free * (masts > 1 ? 1.9 : 1.05));
  pen.fill();
  pen.strokeStyle = css(rail);
  pen.lineWidth = Math.max(0.6, s * 0.012);
  pen.beginPath();
  pen.moveTo(X(-0.46), water - free * (masts > 1 ? 1.9 : 1.05));
  pen.quadraticCurveTo(X(0), water - free * 0.55, X(0.5), water - free * 1.5);
  pen.stroke();
  if (random() < 0.85 && hour.lamps > 0.05) {
    pen.fillStyle = css([255, 224, 160], hour.lamps);
    pen.fillRect(X(-0.4) - 0.6, water - free * 2.5, 1.4, 1.6);
    glow(pen, X(-0.4), water - free * 2.3, 11 + s * 0.05, LAMP, 0.55 * hour.lamps);
  }
}

/** Posts and rails along a way. */
export function fence(stage: Stage, points: readonly Point[]): void {
  const spots = points.map((point) => ({ foot: seen(stage, point), scale: stage.focal / point[2], z: point[2] }));
  spots.forEach(({ foot, scale, z }, i) => {
    const color = lit(
      stage,
      stage.details.cold ? [150, 140, 140] : [118, 96, 76],
      [stage.toLight[0] > 0 ? 0.7 : -0.7, 0.2, -0.5],
      z,
      foot[0],
    );
    const next = spots[i + 1];
    if (next)
      for (const up of [0.55, 1.05])
        line(
          stage,
          [foot[0], foot[1] - up * scale],
          [next.foot[0], next.foot[1] - up * next.scale],
          color,
          Math.max(0.4, 0.13 * scale),
          0.9,
        );
    line(stage, foot, [foot[0], foot[1] - 1.35 * scale], color, Math.max(0.5, 0.2 * scale));
  });
}

/** A post with boards that point both ways; nothing is written on them. */
export function signpost(stage: Stage, x: number, y: number, z: number): void {
  const { pen } = stage;
  const scale = (stage.focal / z) * 2.5;
  const cx = across(stage, x, z);
  const base = down(stage, y, z);
  const wood = lit(stage, [112, 82, 62], [stage.toLight[0] > 0 ? 0.6 : -0.6, 0.2, -0.6], z, cx);
  groundShade(stage, x, y, z, 2.4, 0.4);
  line(stage, [cx, base], [cx + 0.1 * scale, base - 4.4 * scale], mix(wood, [0, 0, 0], 0.3), 0.36 * scale);
  for (const [up, way, long] of [
    [4, 1, 2.6],
    [3.2, -1, 2.3],
    [2.5, 1, 1.9],
  ] as const) {
    const y0 = base - up * scale;
    const tip = cx + way * long * scale;
    pen.fillStyle = css(mix(wood, [0, 0, 0], up === 3.2 ? 0.14 : 0));
    pen.beginPath();
    trace(stage, [
      [cx - way * 0.4 * scale, y0 - 0.3 * scale],
      [tip - way * 0.4 * scale, y0 - 0.34 * scale],
      [tip, y0],
      [tip - way * 0.4 * scale, y0 + 0.3 * scale],
      [cx - way * 0.4 * scale, y0 + 0.26 * scale],
    ]);
    pen.fill();
  }
}

/** An old upright stone at the roadside, worn round, with grass at its foot and nothing written on it. */
export function waystone(stage: Stage, x: number, y: number, z: number, tall: number): void {
  const { pen, random, toLight, hour, noise } = stage;
  const scale = stage.focal / z;
  const cx = across(stage, x, z);
  const foot = down(stage, y, z) + 2;
  const high = tall * scale;
  const half = high * 0.21;
  const side = toLight[0] > 0 ? 1 : -1;
  groundShade(stage, x, y, z, tall * 0.55, 0.6);
  const outline: Spot[] = [];
  for (let i = 0; i <= 28; i += 1) {
    const angle = Math.PI * (1 + i / 28);
    const rough = 1 + (noise.soft(i * 0.4, 5, 3) - 0.5) * 0.14;
    const up = Math.abs(Math.sin(angle)) ** 0.42;
    outline.push([
      cx +
        Math.sign(Math.cos(angle)) * Math.abs(Math.cos(angle)) ** 0.62 * half * rough * (1.1 - up * 0.18) +
        up * high * 0.04,
      foot - up * high * (0.97 + (rough - 1) * 0.3),
    ]);
  }
  const stone: Rgb = [138, 132, 124];
  const dark = lit(stage, stone, [-side * 0.8, 0, -0.6], z, cx);
  const light = lit(stage, stone, [side * 0.9, 0.3, -0.3], z, cx);
  const fill = pen.createLinearGradient(cx - half, 0, cx + half, 0);
  fill.addColorStop(side > 0 ? 0 : 1, css(dark));
  fill.addColorStop(side > 0 ? 0.66 : 0.34, css(mix(dark, light, 0.35)));
  fill.addColorStop(side > 0 ? 0.74 : 0.26, css(light));
  fill.addColorStop(side > 0 ? 1 : 0, css(mix(light, hour.glow, 0.2)));
  pen.save();
  pen.fillStyle = fill;
  pen.beginPath();
  trace(stage, outline);
  pen.fill();
  pen.clip();
  for (let i = 0; i < 90; i += 1) {
    const moss = random() < 0.25;
    puff(
      pen,
      cx + (random() - 0.5) * half * 2.2,
      foot - random() * high,
      high * (0.02 + random() * 0.05),
      moss ? lit(stage, [112, 122, 66], [0, 0.6, -0.4], z, cx) : random() < 0.5 ? mix(dark, [8, 6, 14], 0.4) : light,
      0.35,
      moss ? 0.7 : 0.4,
    );
  }
  if (stage.details.cold) puff(pen, cx, foot - high, half * 1.3, lit(stage, SNOW, [0, 1, 0], z, cx), 0.95, 0.3);
  pen.restore();
  const grass = lit(stage, [100, 108, 66], [0, 0.6, -0.5], z, cx);
  pen.lineCap = "round";
  for (let i = 0; i < 34; i += 1) {
    const gx = cx + (random() - 0.5) * half * 3.4;
    const long = high * (0.08 + random() * 0.17);
    line(
      stage,
      [gx, foot + 2],
      [gx + (random() - 0.4) * long * 0.6, foot - long],
      mix(grass, dark, random() * 0.6),
      0.9,
    );
  }
}
