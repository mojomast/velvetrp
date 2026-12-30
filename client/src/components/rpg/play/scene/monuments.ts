import { STONE, arch, groundShade, house, pyramid, stones, tower, window } from "./buildings";
import { LAMP, glow } from "./light";
import { css, mix, type Rgb } from "./math";
import { box, drum, face, fillFace, line, patch, seen, standing, trace } from "./solids";
import { across, lit, type Stage } from "./stage";

/** A great house of prayer of no particular faith: a steep nave, tall lit windows and one spire. */
export function sanctuary(stage: Stage, x: number, y: number, z: number): void {
  const { pen, hour, details } = stage;
  const pale: Rgb = [196, 184, 168];
  const slate: Rgb = details.cold ? [228, 235, 248] : [96, 102, 122];
  const scale = stage.focal / z;
  const turned = -0.5;
  const spot = standing(x, y - 1, z, turned);
  const [sx, , sz] = spot(-13, 0, -17);
  // The nave.
  const wide = 15;
  const deep = 40;
  house(stage, {
    x,
    y,
    z,
    yaw: turned,
    wide,
    deep,
    tall: 13,
    rise: 12,
    walls: pale,
    roof: slate,
    timbered: false,
    chimney: false,
    windows: false,
  });
  const w = wide / 2;
  const long =
    face(
      stage,
      [spot(-w, 0, deep / 2), spot(-w, 0, -deep / 2), spot(-w, 14, -deep / 2), spot(-w, 14, deep / 2)],
      pale,
    ) ??
    face(stage, [spot(w, 0, -deep / 2), spot(w, 0, deep / 2), spot(w, 14, deep / 2), spot(w, 14, -deep / 2)], pale);
  if (long) {
    for (let i = 0; i < 6; i += 1) {
      const u = (i + 0.5) / 6;
      const pane = arch(long, u - 0.042, u + 0.042, 0.24, 0.84, true);
      stained(stage, pane, i);
      const [gx, gy] = long.on(u, 0.5);
      glow(pen, gx, gy, 7 * scale, LAMP, 0.36 * hour.lamps);
      if (i) {
        // Buttresses between the windows.
        const u2 = i / 6;
        patch(
          stage,
          long,
          u2 - 0.014,
          0,
          u2 + 0.014,
          0.9,
          mix(long.color, stage.toLight[0] < 0 ? [255, 236, 210] : [16, 12, 30], 0.2),
        );
      }
    }
  }
  const front = face(
    stage,
    [
      spot(-w, 0, -deep / 2 - 0.1),
      spot(w, 0, -deep / 2 - 0.1),
      spot(w, 14, -deep / 2 - 0.1),
      spot(-w, 14, -deep / 2 - 0.1),
    ],
    pale,
  );
  if (front) {
    pen.fillStyle = css(mix(front.color, [34, 20, 22], 0.75));
    pen.beginPath();
    trace(stage, arch(front, 0.36, 0.64, 0.05, 0.52, true));
    pen.fill();
    glow(pen, ...front.on(0.5, 0.2), 8 * scale, LAMP, 0.6 * hour.lamps);
    // The round window over the door.
    const [rx, ry] = front.on(0.5, 0.98);
    const r = 2.7 * scale;
    pen.fillStyle = css(mix(mix(front.color, [22, 24, 44], 0.7), [255, 196, 120], hour.lamps * 0.9));
    pen.beginPath();
    pen.ellipse(rx, ry, r * 0.9, r, 0, 0, 7);
    pen.fill();
    for (let i = 0; i < 6; i += 1) {
      const a = (i / 6) * Math.PI;
      line(
        stage,
        [rx - Math.cos(a) * r * 0.9, ry - Math.sin(a) * r],
        [rx + Math.cos(a) * r * 0.9, ry + Math.sin(a) * r],
        mix(front.color, [40, 30, 34], 0.5),
        0.6,
      );
    }
    glow(pen, rx, ry, r * 3, LAMP, 0.42 * hour.lamps);
  }
  tower(stage, { x: sx, y, z: sz, yaw: turned }, { wide: 9, tall: 30 }, details.bell ? "belfry" : "spire", pale, slate);
  // Steps before the door.
  for (let i = 0; i < 4; i += 1) {
    const step = box(
      stage,
      (r, u, a) => spot(r, u, a - deep / 2 - 1.2 - i * 1.1),
      { wide: 9 + i * 1.6, deep: 1.3, tall: 1.7 - i * 0.42 },
      STONE[2]!,
      [206, 196, 182],
    );
    for (const side of step.walls) fillFace(stage, side, 0.1);
    if (step.top) fillFace(stage, step.top, 0);
  }
}

/** Coloured glass: dim jewels by day, alight after dusk. */
function stained(stage: Stage, pane: [number, number][] | readonly (readonly [number, number])[], seed: number): void {
  const { pen, hour } = stage;
  const spots = pane as [number, number][];
  const ys = spots.map((spot) => spot[1]);
  const fill = pen.createLinearGradient(0, Math.min(...ys), 0, Math.max(...ys));
  const jewels: Rgb[] = [
    [92, 120, 190],
    [198, 96, 80],
    [226, 176, 92],
    [96, 160, 132],
  ];
  [0, 0.35, 0.7, 1].forEach((at, i) => {
    const jewel = jewels[(i + seed) % 4]!;
    fill.addColorStop(
      at,
      css(mix(mix(jewel, [24, 26, 48], 0.62), mix(jewel, [255, 214, 150], 0.55), 0.12 + hour.lamps * 0.88)),
    );
  });
  pen.fillStyle = fill;
  pen.beginPath();
  trace(stage, spots);
  pen.fill();
}

/** A standing stone or the stump of a column. */
export function column(stage: Stage, x: number, y: number, z: number, tall: number, whole: boolean): void {
  const { pen, random } = stage;
  const color: Rgb = [186, 176, 160];
  const scale = stage.focal / z;
  groundShade(stage, x, y, z, 2.6);
  const base = box(stage, standing(x, y - 0.5, z, 0.3), { wide: 3.4, deep: 3.4, tall: 1.2 }, color);
  for (const side of base.walls) fillFace(stage, side);
  if (base.top) fillFace(stage, base.top, 0);
  const shaft = drum(stage, x, y + 0.6, z, { foot: 1.15, head: 0.98, tall }, color);
  const middle = across(stage, x, z);
  for (const k of [-0.5, -0.1, 0.3, 0.65])
    line(stage, [middle + k * scale, shaft.base], [middle + k * scale * 0.86, shaft.top], [20, 14, 34], 0.45, 0.28);
  if (whole) {
    const cap = box(stage, standing(x, y, z, 0.3), { wide: 3.2, deep: 3.2, tall: 0.9, from: tall + 0.5 }, color);
    for (const side of cap.walls) fillFace(stage, side, 0);
    return;
  }
  // A broken head.
  pen.fillStyle = css(lit(stage, [206, 196, 180], [0, 1, -0.2], z, middle));
  pen.beginPath();
  pen.moveTo(shaft.left, shaft.top + 0.4);
  pen.lineTo(shaft.left + scale * 0.5, shaft.top - scale * (0.4 + random() * 0.7));
  pen.lineTo(middle + scale * 0.3, shaft.top - scale * random() * 0.5);
  pen.lineTo(shaft.right, shaft.top + 0.4);
  pen.fill();
}

/** A row of tall arches that lost its roof and part of its wall; the sky stands in the openings. */
export function arcade(stage: Stage, x: number, y: number, z: number, yaw: number, bays: number, tall: number): void {
  const { pen, noise, hour, random } = stage;
  const color: Rgb = [178, 166, 152];
  const one = 9;
  const long = bays * one;
  const spot = standing(x, y - 1, z, yaw);
  const thick = 1.8;
  const total = tall + 1;
  groundShade(stage, x, y, z, long * 0.5, 0.4);
  const side = (away: number) =>
    face(
      stage,
      [spot(-long / 2, 0, away), spot(long / 2, 0, away), spot(long / 2, total, away), spot(-long / 2, total, away)],
      color,
    );
  const front = side(-thick / 2);
  const back = side(thick / 2);
  if (!front || !back) return;
  const crest = (u: number) =>
    1 - 0.62 * Math.max(0, noise.soft(u * 5 + x, 3, 3) - 0.42) * 3 * (0.35 + Math.abs(u - 0.42) * 1.5);
  const parts = 70;
  const whole = (at: typeof front) => {
    const top: [number, number][] = [];
    for (let i = parts; i >= 0; i -= 1) {
      const u = i / parts;
      top.push(at.on(u, Math.max(0.16, crest(u) + noise.at(i * 1.7, 9) * 0.05)) as [number, number]);
    }
    return [at.on(0, 0), at.on(1, 0), ...top];
  };
  const openings = (at: typeof front) =>
    Array.from({ length: bays }, (_, i) => arch(at, (i + 0.17) / bays, (i + 0.83) / bays, 0, 0.8, true));
  const draw = (at: typeof front, tone: Rgb, foot: number) => {
    const ys = at.spots.map((p) => p[1]);
    const fill = pen.createLinearGradient(0, Math.min(...ys), 0, Math.max(...ys));
    fill.addColorStop(0, css(mix(tone, [255, 240, 214], 0.06)));
    fill.addColorStop(1, css(mix(tone, hour.cloudDark, foot)));
    pen.fillStyle = fill;
    pen.beginPath();
    trace(stage, whole(at));
    for (const opening of openings(at)) trace(stage, opening);
    pen.fill("evenodd");
  };
  draw(back, mix(back.color, [12, 10, 26], 0.42), 0.2);
  draw(front, front.color, 0.25);
  pen.save();
  pen.beginPath();
  trace(stage, whole(front));
  for (const opening of openings(front)) trace(stage, opening);
  pen.clip("evenodd");
  stones(stage, front, long, total, (stage.focal / z) * stage.density);
  // Ivy where the wall is lowest and dampest.
  for (let i = 0; i < 90; i += 1) {
    const u = noise.soft(i * 0.13 + 4, x, 2) + (random() - 0.5) * 0.2;
    const v = random() ** 1.6 * 0.8;
    const [ix, iy] = front.on(u, v);
    pen.fillStyle = css(
      lit(stage, stage.details.cold ? [120, 128, 124] : [84, 104, 62], [stage.toLight[0] * 0.6, 0.5, -0.5], z, ix),
      0.75,
    );
    pen.beginPath();
    pen.arc(ix, iy, (0.4 + random() * 0.7) * (stage.focal / z), 0, 7);
    pen.fill();
  }
  pen.restore();
  const top = whole(front).slice(2);
  for (let i = 0; i < top.length - 1; i += 1)
    line(
      stage,
      top[i]!,
      top[i + 1]!,
      stage.details.cold ? mix([232, 238, 250], front.color, 0.3) : mix(front.color, hour.glow, 0.55),
      stage.details.cold ? 1.2 : 0.8,
      0.8,
    );
}

/** What is left of a round tower. */
export function brokenTower(stage: Stage, x: number, y: number, z: number, tall: number): void {
  const { pen, random, hour } = stage;
  const color: Rgb = [164, 152, 142];
  const scale = stage.focal / z;
  groundShade(stage, x, y, z, 9);
  const shaft = drum(stage, x, y - 1, z, { foot: 6.6, head: 5.8, tall }, color);
  const middle = across(stage, x, z);
  const wide = shaft.right - shaft.left;
  // The inside of the far wall shows over the broken rim.
  const crest: [number, number][] = [];
  for (let i = 0; i <= 14; i += 1) {
    const k = i / 14;
    const lift = (0.1 + 0.9 * (1 - k) ** 1.3) * 9 * scale * (0.72 + random() * 0.4);
    crest.push([shaft.left + wide * k, shaft.top - lift]);
  }
  const wall = pen.createLinearGradient(shaft.left, 0, shaft.right, 0);
  for (const k of [0, 0.25, 0.5, 0.75, 1]) {
    const nx = (k * 2 - 1) * 0.96;
    wall.addColorStop(k, css(lit(stage, color, [nx, 0.05, -Math.sqrt(1 - nx * nx)], z, middle)));
  }
  pen.fillStyle = wall;
  pen.beginPath();
  trace(stage, [[shaft.left, shaft.top + 2], ...crest, [shaft.right, shaft.top + 2]]);
  pen.fill();
  for (let i = 0; i < crest.length - 1; i += 1)
    line(stage, crest[i]!, crest[i + 1]!, mix(lit(stage, color, [0, 1, 0], z, middle), hour.glow, 0.35), 0.8, 0.85);
  for (let i = 0; i < 60; i += 1) {
    const k = random();
    const w = 1.1 * scale * Math.sin(Math.PI * clampEdge(k));
    pen.fillStyle = css(random() < 0.5 ? [255, 236, 210] : [12, 10, 26], 0.08);
    pen.fillRect(shaft.left + wide * k, shaft.top + random() * (shaft.base - shaft.top) * 0.94, w, 0.5 * scale);
  }
  for (const [k, v] of [
    [0.42, 0.16],
    [0.6, 0.5],
    [0.34, 0.68],
  ] as const) {
    pen.fillStyle = css(mix(lit(stage, color, [0, 0, -1], z, middle), [8, 8, 22], 0.78));
    pen.beginPath();
    pen.ellipse(shaft.left + wide * k, shaft.top + (shaft.base - shaft.top) * v, 0.55 * scale, 1.4 * scale, 0, 0, 7);
    pen.fill();
  }
}

const clampEdge = (k: number) => Math.min(0.92, Math.max(0.08, k));

/** Dressed blocks lying in the grass. */
export function rubble(stage: Stage, x: number, y: number, z: number, count: number, spread: number): void {
  const { random } = stage;
  for (let i = 0; i < count; i += 1) {
    const size = 0.9 + random() * 1.7;
    const block = box(
      stage,
      standing(x + (random() - 0.5) * spread, y - 0.4, z + (random() - 0.5) * 8, random() * 3),
      { wide: size * 1.5, deep: size, tall: size * 0.8 + 0.4 },
      [172, 162, 148],
      stage.details.cold ? [230, 236, 248] : [186, 178, 160],
    );
    for (const side of block.walls) fillFace(stage, side, 0.25);
    if (block.top) fillFace(stage, block.top, 0);
  }
}

/** The square's one big roof: stone below, timber above, a lantern on the ridge. */
export function townHall(stage: Stage, x: number, y: number, z: number, yaw = 0.42): void {
  const spot = standing(x, y - 1, z, yaw);
  house(stage, {
    x,
    y,
    z,
    yaw,
    wide: 14,
    deep: 24,
    tall: 9.5,
    rise: 9,
    walls: [206, 186, 158],
    roof: [128, 74, 62],
    timbered: true,
    chimney: true,
    lamps: 0.85,
  });
  const ridge = 19.4;
  const lantern = box(
    stage,
    (r, u, a) => spot(r, u, a),
    { wide: 3.4, deep: 3.4, tall: 4.6, from: ridge - 1.6 },
    [186, 160, 130],
  );
  for (const side of lantern.walls) {
    fillFace(stage, side, 0.1);
    window(stage, side, 0.5, 0.42, 0.42, 0.34, 1);
  }
  pyramid(stage, spot, 4.4, ridge + 3, 4.4, stage.details.cold ? [228, 235, 248] : [92, 104, 108]);
  const [tx, ty] = seen(stage, spot(0, ridge + 7.2, 0));
  line(stage, [tx, ty], [tx, ty - 2.4 * (stage.focal / z)], [60, 46, 46], 0.7);
}
