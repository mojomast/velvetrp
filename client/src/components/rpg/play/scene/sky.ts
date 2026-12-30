import { clamp, css, lerp, mix, smooth, type Rgb } from "./math";
import { penOf, type Canvas, type Pen, type Stage } from "./stage";
import { glow } from "./light";

/** One cloud pixel for this many pixels of the page: clouds are soft, and this is where the time goes. */
const GRAIN = 1.5;

/** The whole sky with clouds, stars and the sun or the moon, from the top down to a little below the horizon. */
export function* skyCanvas(stage: Stage): Generator<void, Canvas, void> {
  stage.reseed("sky");
  const { width, density, hour, noise, sunX, sunY, moon, horizon } = stage;
  const height = horizon + 6;
  const columns = Math.ceil(width / GRAIN);
  const rows = Math.ceil(height / GRAIN);
  const small = stage.makeCanvas(columns, rows);
  const smallPen = penOf(small);
  const image = smallPen.createImageData(columns, rows);
  const data = image.data;
  const lowSun = clamp(1 - hour.sunHeight * 1.4);
  const cover = 0.62 - stage.random() * 0.12 + (moon ? 0.03 : 0);
  const strength = moon ? 0.62 : 0.86;
  const glowing = moon ? 0.3 : lerp(0.42, 0.85, lowSun);
  // The band of far stars crosses the sky at a slant.
  const band = stage.random() * 0.5 + 0.25;
  for (let row = 0; row < rows; row += 1) {
    const y = row * GRAIN;
    const t = clamp(y / (horizon * 0.9));
    const base =
      t < 0.5
        ? mix(hour.zenith, hour.middle, smooth(0, 1, t / 0.5))
        : mix(hour.middle, hour.low, ((t - 0.5) / 0.5) ** 1.25);
    // Clouds shrink and crowd towards the horizon.
    const depth = 0.62 / (1.16 - t);
    for (let column = 0; column < columns; column += 1) {
      const x = column * GRAIN;
      const dx = (x - sunX) / (width * 0.45 + 380);
      const dy = (y - sunY) / 360;
      const far = Math.sqrt(dx * dx * 1.1 + dy * dy * 2.2);
      const warm = Math.exp(-far * 6.2) * glowing;
      let r = lerp(base[0], hour.glow[0], warm);
      let g = lerp(base[1], hour.glow[1], warm);
      let b = lerp(base[2], hour.glow[2], warm);
      if (hour.stars > 0.2) {
        const milky = Math.exp(-(((y / horizon - 0.1 - (x / width - band) * 0.9) * 3.4) ** 2));
        const dust = milky * noise.soft(x * 0.012, y * 0.02, 4) * 0.22 * hour.stars;
        r += dust * 120;
        g += dust * 130;
        b += dust * 190;
      }
      const u = (x - width / 2) * 0.0042 * (0.5 + depth * 0.62);
      const v = y * 0.019 * (0.55 + depth * 0.7) + 40;
      const bend = noise.soft(u * 0.55 + 3, v * 0.5, 2) * 2.1;
      const body = noise.soft(u + bend, v + bend * 0.7, 6);
      const cloud = smooth(cover - 0.08, cover + 0.17, body + (1 - Math.abs(t - 0.45) * 2) * 0.05);
      if (cloud > 0.002) {
        const lift = noise.soft(u + bend + clamp(dx, -1, 1) * -0.2, v + bend * 0.7 + (lowSun > 0.5 ? 0.13 : -0.13), 3);
        const light = clamp(0.42 + (body - lift) * 3.6 + Math.exp(-far * 2.6) * lerp(0.25, 0.6, lowSun));
        // The title stands over the top of the sky: clouds thin out there.
        const alpha = cloud * strength * (0.72 + 0.28 * light) * lerp(0.4, 1, smooth(0.1, 0.32, y / stage.height));
        r = lerp(r, lerp(hour.cloudDark[0], hour.cloudLit[0], light), alpha);
        g = lerp(g, lerp(hour.cloudDark[1], hour.cloudLit[1], light), alpha);
        b = lerp(b, lerp(hour.cloudDark[2], hour.cloudLit[2], light), alpha);
      }
      const i = (row * columns + column) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
    if (row % 8 === 7) yield;
  }
  yield;
  smallPen.putImageData(image, 0, 0);
  const canvas = stage.makeCanvas(Math.ceil(width * density), Math.ceil(height * density));
  const pen = penOf(canvas);
  pen.scale(density, density);
  if (hour.stars > 0.02) {
    pen.drawImage(small, 0, 0, columns * GRAIN, rows * GRAIN);
    stars(stage, pen);
  } else pen.drawImage(small, 0, 0, columns * GRAIN, rows * GRAIN);
  if (moon) drawMoon(stage, pen);
  else if (hour.sunHeight < 0.75) drawSun(stage, pen);
  return canvas;
}

function stars(stage: Stage, pen: Pen): void {
  const { width, horizon, hour, random } = stage;
  const count = Math.round(width * 0.17);
  for (let i = 0; i < count; i += 1) {
    const x = random() * width;
    const y = random() ** 1.3 * horizon * 0.92;
    const size = random();
    const alpha =
      (0.2 + size * size * 0.8) *
      hour.stars *
      (1 - (y / horizon) ** 2) *
      clamp(Math.hypot(x - stage.sunX, y - stage.sunY) / 60 - 0.35);
    const tone: Rgb = random() < 0.2 ? [255, 226, 200] : [218, 228, 255];
    pen.fillStyle = css(tone, alpha);
    pen.beginPath();
    pen.arc(x, y, 0.45 + size ** 6 * 0.75, 0, 7);
    pen.fill();
    if (size > 0.985) glow(pen, x, y, 6, tone, alpha * 0.4);
  }
}

function drawSun(stage: Stage, pen: Pen): void {
  const { hour, sunX, sunY } = stage;
  const low = clamp(1 - hour.sunHeight * 1.6);
  glow(pen, sunX, sunY, 190, hour.glow, 0.26);
  glow(pen, sunX, sunY, 44, hour.glow, 0.3);
  pen.fillStyle = css(mix(hour.glow, [255, 255, 252], 0.95 - low * 0.15));
  pen.beginPath();
  pen.arc(sunX, sunY, 10 + low * 2, 0, 7);
  pen.fill();
}

const MONTH = 28;

/** How far through its month the moon is on this day: 0 is new, 0.5 is full. Day 1 is a few days short of full. */
export const moonAge = (day: number): number => ((((day + 9) % MONTH) + MONTH) % MONTH) / MONTH;

/** A ball lit from one side, with faint seas, so that every phase has its true edge. */
function drawMoon(stage: Stage, pen: Pen): void {
  const { hour, sunX, sunY, density, noise, spec } = stage;
  const radius = 11.5;
  const size = Math.ceil((radius + 2) * 2 * density);
  const canvas = stage.makeCanvas(size, size);
  const own = penOf(canvas);
  const image = own.createImageData(size, size);
  const angle = moonAge(spec.day) * Math.PI * 2;
  const share = (1 - Math.cos(angle)) / 2;
  const light = [Math.sin(angle), 0.18, -Math.cos(angle)] as const;
  for (let row = 0; row < size; row += 1)
    for (let column = 0; column < size; column += 1) {
      const x = ((column + 0.5) / density - radius - 2) / radius;
      const y = ((row + 0.5) / density - radius - 2) / radius;
      const out = Math.hypot(x, y);
      const edge = clamp((1 - out) * radius * density + 0.5);
      if (edge === 0) continue;
      const z = Math.sqrt(Math.max(0, 1 - x * x - y * y));
      const day = smooth(-0.05, 0.34, x * light[0] - y * light[1] * 0.4 + z * light[2]);
      const seas = smooth(0.47, 0.62, noise.soft(x * 1.5 + 30, y * 1.5 + 60, 3)) * 0.24;
      const rough = (noise.soft(x * 6 + 9, y * 6 + 5, 2) - 0.5) * 0.14;
      const bright = day * (0.98 - seas + rough) * (0.86 + 0.14 * z);
      const i = (row * size + column) * 4;
      image.data[i] = lerp(38, 247, bright);
      image.data[i + 1] = lerp(48, 243, bright);
      image.data[i + 2] = lerp(84, 228, bright);
      image.data[i + 3] = 255 * edge * lerp(0.55, 1, day);
    }
  own.putImageData(image, 0, 0);
  glow(pen, sunX, sunY, 130, hour.glow, 0.05 + share * 0.27);
  glow(pen, sunX, sunY, 34, hour.glow, share * 0.3);
  pen.drawImage(canvas, sunX - size / density / 2, sunY - size / density / 2, size / density, size / density);
}
