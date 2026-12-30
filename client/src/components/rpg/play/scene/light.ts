import { css, lerp, mix, type Rgb } from "./math";
import { airColor, type Pen, type Stage } from "./stage";

export const LAMP: Rgb = [255, 184, 104];
export const EMBER: Rgb = [255, 122, 52];

/** Light spilling into the air around a lamp, a fire, the sun. */
export function glow(pen: Pen, x: number, y: number, radius: number, color: Rgb, alpha: number, flat = 1): void {
  if (alpha <= 0.003) return;
  pen.save();
  pen.translate(x, y);
  pen.scale(1, flat);
  pen.globalCompositeOperation = "lighter";
  const fill = pen.createRadialGradient(0, 0, 0, 0, 0, radius);
  fill.addColorStop(0, css(color, alpha));
  fill.addColorStop(0.18, css(color, alpha * 0.58));
  fill.addColorStop(0.45, css(color, alpha * 0.18));
  fill.addColorStop(1, css(color, 0));
  pen.fillStyle = fill;
  pen.fillRect(-radius, -radius, radius * 2, radius * 2);
  pen.restore();
}

/** One soft patch of mist, shade or smoke. */
export function puff(pen: Pen, x: number, y: number, radius: number, color: Rgb, alpha: number, flat = 1): void {
  if (alpha <= 0.003) return;
  pen.save();
  pen.translate(x, y);
  pen.scale(1, flat);
  const fill = pen.createRadialGradient(0, 0, 0, 0, 0, radius);
  fill.addColorStop(0, css(color, alpha));
  fill.addColorStop(0.5, css(color, alpha * 0.55));
  fill.addColorStop(1, css(color, 0));
  pen.fillStyle = fill;
  pen.fillRect(-radius, -radius, radius * 2, radius * 2);
  pen.restore();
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
