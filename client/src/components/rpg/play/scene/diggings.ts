import { STONE, groundShade, heap } from "./buildings";
import { LAMP, glow, puff } from "./light";
import { css, lerp, mix, type Rgb } from "./math";
import { line, seen, trace, type Point, type Spot } from "./solids";
import { across, down, lit, type Stage } from "./stage";

/** A round hollow where old workings gave way: a stone apron, broken ledges going down, and a shored-up opening. */
export function sunkenDish(
  stage: Stage,
  at: { x: number; z: number; wide: number; deep: number },
  ground: (x: number, z: number) => number,
): void {
  const { pen, noise, random, hour, toLight } = stage;
  const parts = 72;
  const ring = (size: number, below: number, rough: number): Spot[] =>
    Array.from({ length: parts }, (_, i) => {
      const angle = (i / parts) * Math.PI * 2;
      const wobble = size * (1 + (noise.soft(Math.cos(angle) * 2 + 9, Math.sin(angle) * 2 + below, 3) - 0.5) * rough);
      const x = at.x + Math.cos(angle) * at.wide * wobble;
      const z = at.z + Math.sin(angle) * at.deep * wobble;
      return seen(stage, [x, ground(x, z) - below, z] as Point);
    });
  const middle = across(stage, at.x, at.z);
  const scale = stage.focal / at.z;
  const reach = at.wide * scale;
  const side = toLight[0] > 0 ? 1 : -1;
  const fill = (spots: Spot[], left: Rgb, right: Rgb) => {
    const paint = pen.createLinearGradient(middle - reach, 0, middle + reach, 0);
    paint.addColorStop(0, css(left));
    paint.addColorStop(1, css(right));
    pen.fillStyle = paint;
    pen.beginPath();
    trace(stage, spots);
    pen.fill();
  };
  const stone = lit(stage, [178, 164, 146], [0, 1, -0.1], at.z, middle);
  fill(ring(1.18, 0, 0.1), mix(stone, hour.cloudDark, 0.18), mix(stone, hour.cloudDark, 0.18));
  const outer = ring(1.14, -0.25, 0.1);
  fill(outer, stone, stone);
  const lip = ring(1, 0, 0.16);
  // Joints between the slabs run towards the middle.
  for (let i = 0; i < parts; i += 2)
    line(stage, outer[i]!, lip[i]!, mix(stone, [20, 14, 24], 0.6), 0.6, 0.35 + random() * 0.3);
  pen.save();
  pen.beginPath();
  trace(stage, lip);
  pen.clip();
  const earth: Rgb = stage.details.cold ? [190, 196, 208] : [134, 108, 88];
  const depth = at.deep * 0.44;
  for (let i = 0; i < 6; i += 1) {
    const k = i / 5;
    const below = 0.6 + depth * k;
    const near = lit(stage, earth, [side * 0.8, 0.5, -0.3], at.z, middle, 0.15 + k * 0.5);
    const far = lit(stage, earth, [-side * 0.8, 0.3, -0.5], at.z, middle, 0.6);
    const sunk = mix(near, [14, 10, 20], 0.12 + k * 0.6);
    const shaded = mix(far, [14, 10, 20], 0.25 + k * 0.55);
    // The wall that faces the light lies on the side away from it.
    fill(ring(1.02 - k * 0.6, below, 0.2), side > 0 ? sunk : shaded, side > 0 ? shaded : sunk);
    const edge = ring(1.02 - k * 0.6, below, 0.2);
    pen.strokeStyle = css(mix(sunk, hour.glow, 0.3), 0.55 * (1 - k * 0.6));
    pen.lineWidth = 0.8;
    pen.beginPath();
    edge.slice(0, parts / 2).forEach(([x, y], n) => (n ? pen.lineTo(x, y) : pen.moveTo(x, y)));
    pen.stroke();
  }
  pen.restore();
  // The opening of the old workings in the far wall, held by timber, with a lamp.
  const mouthZ = at.z + at.deep * 0.72;
  const foot = down(stage, ground(at.x, at.z + at.deep) - 1, mouthZ);
  const wood = lit(stage, [150, 112, 82], [side * 0.5, 0.3, -0.8], mouthZ, middle);
  const mx = middle + reach * 0.18;
  const tall = 5.4 * scale;
  const wide = 4.2 * scale;
  pen.fillStyle = css([12, 8, 14]);
  pen.fillRect(mx - wide, foot - tall * 0.2, wide * 2, tall);
  for (const [a, b] of [
    [
      [mx - wide, foot + tall * 0.8],
      [mx - wide * 0.9, foot - tall * 0.3],
    ],
    [
      [mx + wide, foot + tall * 0.8],
      [mx + wide * 0.9, foot - tall * 0.3],
    ],
    [
      [mx - wide * 1.25, foot - tall * 0.25],
      [mx + wide * 1.25, foot - tall * 0.33],
    ],
  ] as const)
    line(stage, a, b, wood, 0.9 * scale);
  glow(pen, mx, foot + tall * 0.25, 8 * scale, LAMP, 0.25 + 0.55 * hour.lamps);
  heap(stage, at.x - at.wide * 1.24, ground(at.x - at.wide, at.z), at.z + 4, 15, 4.6, [128, 112, 102]);
}

/** A tall post in the open with a bell under its own little roof; when it leans, a new timber holds it. */
export function bellPost(stage: Stage, x: number, y: number, z: number, high: number, leans: boolean, size = 1): void {
  const { pen, hour, toLight } = stage;
  const scale = (stage.focal / z) * size;
  const side = toLight[0] > 0 ? 1 : -1;
  const foot: Spot = [across(stage, x, z), down(stage, y, z)];
  const tone = (color: Rgb, up = 0.2) => lit(stage, color, [side * 0.6, up, -0.7], z, foot[0]);
  const wood = tone([122, 94, 74]);
  const shade = mix(wood, [10, 8, 18], 0.45);
  groundShade(stage, x, y, z, 6, 0.6);
  if (leans) {
    // The brace stands on the ground and does not lean.
    const head: Spot = [foot[0] + high * 0.115 * scale, foot[1] - high * 0.66 * scale];
    const heel: Spot = [foot[0] + high * 0.42 * scale, foot[1] + 0.4 * scale];
    line(stage, heel, head, tone([204, 164, 112]), 1.05 * scale);
    line(
      stage,
      [heel[0] - 0.3 * scale, heel[1]],
      [head[0] - 0.3 * scale, head[1]],
      tone([236, 200, 146], 0.8),
      0.35 * scale,
    );
    line(stage, [heel[0] - 1.6 * scale, heel[1]], [heel[0] + 1.6 * scale, heel[1]], shade, 1.1 * scale);
  }
  pen.save();
  pen.translate(foot[0], foot[1]);
  pen.rotate(leans ? 0.15 : 0);
  pen.scale(scale, scale);
  const bar = (left: number, top: number, wide: number, tall: number, color: Rgb) => {
    const fill = pen.createLinearGradient(left, 0, left + wide, 0);
    fill.addColorStop(side > 0 ? 1 : 0, css(mix(color, hour.glow, 0.22)));
    fill.addColorStop(0.45, css(color));
    fill.addColorStop(side > 0 ? 0 : 1, css(mix(color, [10, 8, 18], 0.4)));
    pen.fillStyle = fill;
    pen.fillRect(left, -top, wide, tall);
  };
  bar(-1.9, 2.2, 3.8, 2.4, lit(stage, STONE[0]!, [0, 0.4, -0.8], z, foot[0]));
  bar(-0.75, high, 1.5, high, wood);
  for (const rung of [0.3, 0.62]) bar(-0.95, high * rung, 1.9, 0.5, shade);
  bar(-4.6, high - 1.2, 9.2, 0.8, wood);
  pen.strokeStyle = css(shade);
  pen.lineWidth = 0.5;
  for (const way of [-1, 1]) {
    pen.beginPath();
    pen.moveTo(way * 0.6, -high + 4.8);
    pen.lineTo(way * 3.9, -high + 1);
    pen.stroke();
  }
  // Two bells of different size under the arm.
  for (const [bx, big] of [
    [-3, 1.55],
    [3, 1.1],
  ] as const) {
    const top = -high + 0.9;
    const metal = pen.createLinearGradient(bx - big, 0, bx + big, 0);
    metal.addColorStop(side > 0 ? 1 : 0, css(mix(tone([240, 192, 104], 0.4), hour.glow, 0.25)));
    metal.addColorStop(side > 0 ? 0 : 1, css(tone([140, 98, 54])));
    pen.fillStyle = metal;
    pen.beginPath();
    pen.moveTo(bx - big * 0.36, top);
    pen.quadraticCurveTo(bx, top - big * 0.4, bx + big * 0.36, top);
    pen.quadraticCurveTo(bx + big * 0.55, top + big * 1.4, bx + big, top + big * 1.9);
    pen.lineTo(bx - big, top + big * 1.9);
    pen.quadraticCurveTo(bx - big * 0.55, top + big * 1.4, bx - big * 0.36, top);
    pen.fill();
  }
  pen.fillStyle = css(tone(stage.details.cold ? [226, 234, 248] : [140, 84, 68], 0.8));
  pen.beginPath();
  pen.moveTo(-6, -high - 0.2);
  pen.lineTo(0, -high - 3.6);
  pen.lineTo(6, -high - 0.2);
  pen.closePath();
  pen.fill();
  pen.fillStyle = css(shade);
  pen.fillRect(-6, -high - 0.4, 12, 0.7);
  pen.restore();
  const lamp: Spot = [foot[0] + 1.6 * scale + (leans ? high * 0.05 * scale : 0), foot[1] - high * 0.36 * scale];
  pen.fillStyle = css(mix(wood, [255, 226, 166], lerp(0.2, 1, hour.lamps)));
  pen.fillRect(lamp[0] - 0.5 * scale, lamp[1], 1 * scale, 1.4 * scale);
  glow(pen, lamp[0], lamp[1] + 0.7 * scale, 13 * scale, LAMP, 0.7 * hour.lamps);
  puff(pen, foot[0], foot[1], 3 * scale, [10, 8, 18], 0.4, 0.2);
}
