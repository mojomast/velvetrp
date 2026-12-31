import { css, lerp, mix, type Rgb } from "./math";
import { across, down, lit, type Stage } from "./stage";

export type Point = readonly [number, number, number];
export type Spot = readonly [number, number];

/** A thing's own corner of the world: right, up and away from the viewer, turned by its yaw. */
export function standing(
  x: number,
  y: number,
  z: number,
  yaw: number,
): (right: number, up: number, away: number) => Point {
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  return (right, up, away) => [x + right * cos + away * sin, y + up, z - right * sin + away * cos];
}

export const seen = (stage: Stage, [x, y, z]: Point): Spot => [across(stage, x, z), down(stage, y, z)];

export function trace(stage: Stage, spots: readonly Spot[]): void {
  const { pen } = stage;
  spots.forEach(([x, y], i) => (i ? pen.lineTo(x, y) : pen.moveTo(x, y)));
  pen.closePath();
}

/** A flat face with its corners in order as seen from outside. Null when it is turned away from the viewer. */
export interface Face {
  spots: Spot[];
  color: Rgb;
  normal: Point;
  z: number;
  /** A spot on a four-cornered face: u from its left to its right edge, v from its foot to its top. */
  on: (u: number, v: number) => Spot;
}

export function face(stage: Stage, points: readonly Point[], color: Rgb, shadow = 0): Face | null {
  const spots = points.map((point) => seen(stage, point));
  let area = 0;
  for (let i = 0; i < spots.length; i += 1) {
    const [ax, ay] = spots[i]!;
    const [bx, by] = spots[(i + 1) % spots.length]!;
    area += ax * by - bx * ay;
  }
  if (area >= -0.05) return null;
  const [a, b, c] = points as [Point, Point, Point];
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
  const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const;
  let nx = u[1] * v[2] - u[2] * v[1];
  let ny = u[2] * v[0] - u[0] * v[2];
  let nz = u[0] * v[1] - u[1] * v[0];
  const eye = [a[0], a[1] - stage.eye, a[2]] as const;
  const away = nx * eye[0] + ny * eye[1] + nz * eye[2] > 0 ? -1 : 1;
  const long = Math.hypot(nx, ny, nz) * away || 1;
  nx /= long;
  ny /= long;
  nz /= long;
  const z = points.reduce((sum, point) => sum + point[2], 0) / points.length;
  const tone = lit(stage, color, [nx, ny, nz], z, spots[0]![0], shadow);
  const [p0, p1, p2, p3] = spots as [Spot, Spot, Spot, Spot];
  return {
    spots,
    color: tone,
    normal: [nx, ny, nz],
    z,
    on: (s, t) => [
      lerp(lerp(p0[0], p1[0], s), lerp(p3[0], p2[0], s), t),
      lerp(lerp(p0[1], p1[1], s), lerp(p3[1], p2[1], s), t),
    ],
  };
}

/** Fills a face, a little darker at its foot, where the ground takes the light away. */
export function fillFace(stage: Stage, side: Face, foot = 0.2, top = 0.04): void {
  const { pen } = stage;
  const ys = side.spots.map((spot) => spot[1]);
  const high = Math.min(...ys);
  const low = Math.max(...ys);
  const fill = pen.createLinearGradient(0, high, 0, low);
  fill.addColorStop(0, css(mix(side.color, [255, 240, 220], top)));
  fill.addColorStop(0.55, css(side.color));
  fill.addColorStop(1, css(mix(side.color, stage.hour.cloudDark, foot)));
  pen.fillStyle = fill;
  pen.strokeStyle = css(side.color);
  pen.lineWidth = 0.4;
  pen.beginPath();
  trace(stage, side.spots);
  pen.fill();
  pen.stroke();
}

/** A patch of a four-cornered face, such as a door. */
export function patch(
  stage: Stage,
  side: Face,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  color: Rgb,
  alpha = 1,
): void {
  stage.pen.fillStyle = css(color, alpha);
  stage.pen.beginPath();
  trace(stage, [side.on(u0, v0), side.on(u1, v0), side.on(u1, v1), side.on(u0, v1)]);
  stage.pen.fill();
}

export function line(stage: Stage, from: Spot, to: Spot, color: Rgb, width: number, alpha = 1): void {
  const { pen } = stage;
  pen.strokeStyle = css(color, alpha);
  pen.lineWidth = width;
  pen.beginPath();
  pen.moveTo(from[0], from[1]);
  pen.lineTo(to[0], to[1]);
  pen.stroke();
}

/** The four walls and the top of a box, as faces, hidden ones left out; far faces first. */
export function box(
  stage: Stage,
  at: (right: number, up: number, away: number) => Point,
  size: { wide: number; deep: number; tall: number; from?: number },
  color: Rgb,
  topColor: Rgb = color,
): { walls: Face[]; top: Face | null } {
  const w = size.wide / 2;
  const d = size.deep / 2;
  const f = size.from ?? 0;
  const t = f + size.tall;
  const walls = [
    face(stage, [at(-w, f, -d), at(w, f, -d), at(w, t, -d), at(-w, t, -d)], color),
    face(stage, [at(w, f, -d), at(w, f, d), at(w, t, d), at(w, t, -d)], color),
    face(stage, [at(w, f, d), at(-w, f, d), at(-w, t, d), at(w, t, d)], color),
    face(stage, [at(-w, f, d), at(-w, f, -d), at(-w, t, -d), at(-w, t, d)], color),
  ].filter((side): side is Face => side !== null);
  return { walls, top: face(stage, [at(-w, t, -d), at(w, t, -d), at(w, t, d), at(-w, t, d)], topColor) };
}

/** Something round and upright, shaded across: a chimney, a tower, a column. Returns its scale in the picture. */
export function drum(
  stage: Stage,
  x: number,
  y: number,
  z: number,
  size: { foot: number; head: number; tall: number },
  color: Rgb,
): { left: number; right: number; top: number; base: number; scale: number } {
  const { pen, focal } = stage;
  const scale = focal / z;
  const middle = across(stage, x, z);
  const base = down(stage, y, z);
  const top = down(stage, y + size.tall, z);
  const foot = size.foot * scale;
  const head = size.head * scale;
  const fill = pen.createLinearGradient(middle - Math.max(foot, head), 0, middle + Math.max(foot, head), 0);
  for (const k of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
    const nx = (k * 2 - 1) * 0.96;
    fill.addColorStop(k, css(lit(stage, color, [nx, 0.05, -Math.sqrt(1 - nx * nx)], z, middle)));
  }
  pen.fillStyle = fill;
  pen.beginPath();
  pen.moveTo(middle - foot, base);
  pen.lineTo(middle - head, top);
  pen.lineTo(middle + head, top);
  pen.lineTo(middle + foot, base);
  pen.quadraticCurveTo(middle, base + foot * 0.16, middle - foot, base);
  pen.fill();
  return { left: middle - head, right: middle + head, top, base, scale };
}
