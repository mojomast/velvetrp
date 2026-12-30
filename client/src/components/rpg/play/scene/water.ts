import { clamp, lerp, smooth } from "./math";
import { airColor, down, type Stage } from "./stage";

/**
 * Turns everything below the far shore into water: what stands above it is mirrored, broken by ripples that lie
 * flat with the distance, and the sun or the moon leaves its path. `more` draws upside down what stands in the water.
 */
export function* flood(stage: Stage, shore: number, more: () => void): Generator<void, void, void> {
  const { pen, width, height, density, noise, hour, horizon, focal, eye, middle, sunX } = stage;
  const edge = Math.round(down(stage, 0, shore) * density);
  const columns = Math.ceil(width * density);
  const rows = Math.ceil(height * density) - edge;
  const stretch = 1.45;
  pen.save();
  pen.beginPath();
  pen.rect(0, edge / density, width, height);
  pen.clip();
  pen.save();
  pen.translate(0, (edge / density) * (1 + 1 / stretch));
  pen.scale(1, -1 / stretch);
  pen.drawImage(pen.canvas, 0, 0, columns, edge, 0, 0, width, edge / density);
  pen.restore();
  more();
  pen.restore();
  yield;
  const from = pen.getImageData(0, edge, columns, rows);
  const to = pen.createImageData(columns, rows);
  const source = from.data;
  const target = to.data;
  const deep = [hour.zenith[0] * 0.42 + 6, hour.zenith[1] * 0.46 + 12, hour.zenith[2] * 0.5 + 14] as const;
  const path = width * 0.05 + 26;
  for (let row = 0; row < rows; row += 1) {
    const y = (row + edge) / density;
    const z = (focal * eye) / Math.max(1, y - horizon);
    const near = clamp(row / rows);
    const rough = lerp(1.2, 9, near) * density;
    for (let column = 0; column < columns; column += 1) {
      const x = column / density;
      const wx = ((x - middle) / focal) * z;
      const ripple = noise.at(wx * 0.16 + 40, z * 0.42) * 0.6 + noise.at(wx * 0.5, z * 1.3 + 9) * 0.4 - 0.5;
      const breath = noise.soft(wx * 0.008 + 7, z * 0.03, 3);
      const calm = smooth(0.35, 0.65, breath);
      const swing = ripple * rough * (0.35 + calm);
      const sx = clamp(Math.round(column + swing * 0.7), 0, columns - 1);
      const sy = clamp(Math.round(row + Math.abs(swing) * 0.9 * near), 0, rows - 1);
      const at = (sy * columns + sx) * 4;
      const mirror = clamp(lerp(0.8, 0.42, near) + ripple * 0.42 - calm * 0.1);
      const i = (row * columns + column) * 4;
      let r = lerp(deep[0], source[at]!, mirror);
      let g = lerp(deep[1], source[at + 1]!, mirror);
      let b = lerp(deep[2], source[at + 2]!, mirror);
      const line = Math.exp(-(((x - sunX) / (path * (0.5 + near))) ** 2));
      const spark = smooth(0.12, 0.34, ripple) * line * (stage.moon ? 0.55 : clamp(1.1 - hour.sunHeight));
      const sheen = smooth(0.2, 0.42, ripple) * 0.16;
      r = lerp(lerp(r, hour.low[0], sheen), hour.glow[0], spark);
      g = lerp(lerp(g, hour.low[1], sheen), hour.glow[1], spark);
      b = lerp(lerp(b, hour.low[2], sheen), hour.glow[2], spark);
      const haze = (1 - smooth(0, 0.22, near)) * 0.22;
      if (haze > 0.01) {
        const air = hour.haze;
        r = lerp(r, air[0], haze);
        g = lerp(g, air[1], haze);
        b = lerp(b, air[2], haze);
      }
      target[i] = r;
      target[i + 1] = g;
      target[i + 2] = b;
      target[i + 3] = 255;
    }
    if (row % 24 === 23) yield;
  }
  pen.putImageData(to, 0, edge);
  // A thin bright line where the water meets the shore.
  const y = edge / density;
  for (let x = 0; x < width; x += 24) {
    const tone = airColor(stage, x);
    pen.fillStyle = `rgba(${tone.map(Math.round).join(",")},0.35)`;
    pen.fillRect(x, y - 0.4, 24, 0.8);
  }
}
