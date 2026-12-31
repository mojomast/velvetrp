import { css, lerp, mix, type Rgb } from "./math";
import { airColor, penOf, type Canvas, type MakeCanvas, type Pen, type Stage } from "./stage";

export const LAMP: Rgb = [255, 184, 104];
export const EMBER: Rgb = [255, 122, 52];

const SPOT = 96;
type Falloff = readonly (readonly [at: number, part: number])[];
const GLOW: Falloff = [
  [0, 1],
  [0.18, 0.58],
  [0.45, 0.18],
  [1, 0],
];
const PUFF: Falloff = [
  [0, 1],
  [0.5, 0.55],
  [1, 0],
];
let spots = new Map<string, Canvas>();
let makeSpot: MakeCanvas | null = null;

/** Lays out the paints for one picture. */
export function mixPaints(makeCanvas: MakeCanvas): void {
  spots = new Map();
  makeSpot = makeCanvas;
}

/**
 * A soft round spot in one colour, made once and stamped at any size. Gradients would do, but browsers roughen each
 * one with the same dots, and dozens over each other show them as a mesh.
 */
function spot(color: Rgb, falloff: Falloff): Canvas {
  const [r, g, b] = color.map((part) => Math.min(255, Math.round(Math.max(0, part) / 6) * 6)) as [
    number,
    number,
    number,
  ];
  const key = `${falloff === GLOW}${r},${g},${b}`;
  const known = spots.get(key);
  if (known) return known;
  const canvas = makeSpot!(SPOT, SPOT);
  const pen = penOf(canvas);
  const image = pen.createImageData(SPOT, SPOT);
  for (let row = 0; row < SPOT; row += 1)
    for (let column = 0; column < SPOT; column += 1) {
      const far = Math.hypot(column + 0.5 - SPOT / 2, row + 0.5 - SPOT / 2) / (SPOT / 2);
      const next = falloff.findIndex(([at]) => at > far);
      if (next < 1) continue;
      const [from, high] = falloff[next - 1]!;
      const [to, low] = falloff[next]!;
      const i = (row * SPOT + column) * 4;
      image.data[i] = r;
      image.data[i + 1] = g;
      image.data[i + 2] = b;
      image.data[i + 3] = 255 * lerp(high, low, (far - from) / (to - from));
    }
  pen.putImageData(image, 0, 0);
  spots.set(key, canvas);
  return canvas;
}

function stamp(pen: Pen, image: Canvas, x: number, y: number, radius: number, alpha: number, flat: number): void {
  const before = pen.globalAlpha;
  pen.globalAlpha = before * Math.min(1, alpha);
  pen.drawImage(image, x - radius, y - radius * flat, radius * 2, radius * 2 * flat);
  pen.globalAlpha = before;
}

/** Light spilling into the air around a lamp, a fire, the sun. */
export function glow(pen: Pen, x: number, y: number, radius: number, color: Rgb, alpha: number, flat = 1): void {
  if (alpha <= 0.003) return;
  pen.globalCompositeOperation = "lighter";
  stamp(pen, spot(color, GLOW), x, y, radius, alpha, flat);
  pen.globalCompositeOperation = "source-over";
}

/** One soft patch of mist, shade or smoke. */
export function puff(pen: Pen, x: number, y: number, radius: number, color: Rgb, alpha: number, flat = 1): void {
  if (alpha > 0.003) stamp(pen, spot(color, PUFF), x, y, radius, alpha, flat);
}

/** The wind blows the same way over the whole picture, and away from the place name. */
export function smoke(stage: Stage, x: number, y: number, length: number, thick: number, fire = 0): void {
  const { pen, hour, noise } = stage;
  const steps = Math.ceil(10 + length / 5);
  const base = mix(hour.cloudDark, hour.haze, 0.45);
  const side = stage.sunX > x ? 1 : -1;
  for (let i = 0; i < steps; i += 1) {
    const k = i / steps;
    const sway = (noise.soft(i * 0.21 + x, y * 0.1, 3) - 0.5) * thick * 5 * k;
    const px = x + k ** 1.6 * length * 1.15 + sway;
    const py = y - k ** 0.8 * length * 0.62 + sway * 0.4;
    const radius = thick * (0.8 + k * 3.4);
    const alpha = 0.3 * (1 - k) ** 1.2;
    puff(pen, px, py, radius, mix(base, EMBER, fire * (1 - k) ** 3 * 0.8), alpha);
    puff(pen, px + side * radius * 0.35, py - radius * 0.3, radius * 0.6, mix(hour.cloudLit, base, 0.25), alpha * 0.5);
  }
}

/** Mist lying in the hollows between two ranges. */
export function mist(stage: Stage, y: number, strength: number, count: number, spread = 1): void {
  const { pen, width, random } = stage;
  for (let i = 0; i < count; i += 1) {
    const x = random() * width;
    const radius = (70 + random() * 170) * spread;
    puff(
      pen,
      x,
      y + (random() - 0.5) * 9,
      radius,
      airColor(stage, x),
      strength * (0.5 + random() * 0.5),
      0.1 + random() * 0.05,
    );
  }
}

/** Slanting light through leaves, a window or a hole in the roof. */
export function beam(
  pen: Pen,
  top: readonly [number, number],
  bottom: readonly [number, number],
  topWidth: number,
  bottomWidth: number,
  color: Rgb,
  alpha: number,
  /** Comes out of open air rather than through a gap. */
  soft = false,
): void {
  pen.save();
  pen.globalCompositeOperation = "lighter";
  // Several widths over each other give the beam a soft edge.
  for (let i = 0; i < 6; i += 1) {
    const part = lerp(0.35, 1.25, i / 5);
    const fill = pen.createLinearGradient(top[0], top[1], bottom[0], bottom[1]);
    fill.addColorStop(0, css(color, soft ? 0 : alpha / 5));
    fill.addColorStop(0.35, css(color, alpha / 6));
    fill.addColorStop(0.7, css(color, alpha / 11));
    fill.addColorStop(1, css(color, 0));
    pen.fillStyle = fill;
    pen.beginPath();
    pen.moveTo(top[0] - (topWidth * part) / 2, top[1]);
    pen.lineTo(top[0] + (topWidth * part) / 2, top[1]);
    pen.lineTo(bottom[0] + (bottomWidth * part) / 2, bottom[1]);
    pen.lineTo(bottom[0] - (bottomWidth * part) / 2, bottom[1]);
    pen.fill();
  }
  pen.restore();
}

/** A breath of grain over everything, so that no soft edge shows bands. */
export function grain(stage: Stage, strength = 0.022): void {
  const { pen, width, height, density, random, makeCanvas } = stage;
  const size = 160;
  const tile = makeCanvas(size, size);
  const own = tile.getContext("2d") as Pen;
  const image = own.createImageData(size, size);
  for (let i = 0; i < image.data.length; i += 4) {
    const value = random() < 0.5 ? 0 : 255;
    image.data[i] = image.data[i + 1] = image.data[i + 2] = value;
    image.data[i + 3] = random() * 255 * strength;
  }
  own.putImageData(image, 0, 0);
  pen.save();
  pen.scale(1 / density, 1 / density);
  for (let y = 0; y < height * density; y += size)
    for (let x = 0; x < width * density; x += size) pen.drawImage(tile, x, y);
  pen.restore();
}
