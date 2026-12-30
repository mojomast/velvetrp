import { css, type Rgb } from "./math";
import { penOf, type Canvas, type Pen, type Stage } from "./stage";

/** A lamp, a fire, a window: where it is, how far it reaches, how flat its pool of light lies. */
export interface Lamp {
  x: number;
  y: number;
  reach: number;
  color: Rgb;
  strength: number;
  flat?: number;
}

/**
 * Enclosed places are painted in plain colours first. Then everything is dimmed to what the lamps leave of it, so
 * that walls, furniture and floor all take the same light.
 */
export function throwLight(stage: Stage, rest: Rgb, lamps: readonly Lamp[]): void {
  const { pen, width, height } = stage;
  const cell = 4;
  const columns = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const map: Canvas = stage.makeCanvas(columns, rows);
  const own = penOf(map);
  const image = own.createImageData(columns, rows);
  for (let row = 0; row < rows; row += 1)
    for (let column = 0; column < columns; column += 1) {
      const x = (column + 0.5) * cell;
      const y = (row + 0.5) * cell;
      let [r, g, b] = rest;
      for (const lamp of lamps) {
        const far = Math.hypot(x - lamp.x, (y - lamp.y) / (lamp.flat ?? 1)) / lamp.reach;
        if (far >= 1) continue;
        const force = ((1 - far) ** 2 / (1 + far * far * 7)) * lamp.strength;
        r += lamp.color[0] * force;
        g += lamp.color[1] * force;
        b += lamp.color[2] * force;
      }
      // Where many lamps meet it grows no brighter than white, and keeps its warmth.
      const most = Math.max(r, g, b);
      const soft = most > 170 ? (170 + 82 * (1 - Math.exp((170 - most) / 82))) / most : 1;
      const i = (row * columns + column) * 4;
      image.data[i] = r * soft;
      image.data[i + 1] = g * soft;
      image.data[i + 2] = b * soft;
      image.data[i + 3] = 255;
    }
  own.putImageData(image, 0, 0);
  pen.save();
  pen.globalCompositeOperation = "multiply";
  pen.drawImage(map, 0, 0, columns * cell, rows * cell);
  pen.restore();
}

/** A lantern on a chain, with its glass alight. */
export function lantern(pen: Pen, x: number, y: number, size: number, from: number): void {
  pen.strokeStyle = "rgba(20,14,18,0.9)";
  pen.lineWidth = 0.8;
  pen.beginPath();
  pen.moveTo(x, from);
  pen.lineTo(x, y - size);
  pen.stroke();
  pen.fillStyle = "#1d1518";
  pen.beginPath();
  pen.moveTo(x - size * 0.62, y - size * 0.55);
  pen.lineTo(x, y - size * 1.1);
  pen.lineTo(x + size * 0.62, y - size * 0.55);
  pen.fill();
  pen.fillRect(x - size * 0.55, y + size * 0.5, size * 1.1, size * 0.2);
  const glass = pen.createLinearGradient(0, y - size * 0.55, 0, y + size * 0.5);
  glass.addColorStop(0, "#ffd58a");
  glass.addColorStop(0.55, "#fff3cf");
  glass.addColorStop(1, "#ffb65c");
  pen.fillStyle = glass;
  pen.fillRect(x - size * 0.42, y - size * 0.55, size * 0.84, size * 1.05);
  pen.fillStyle = "#1d1518";
  pen.fillRect(x - size * 0.5, y - size * 0.55, size * 0.1, size * 1.05);
  pen.fillRect(x + size * 0.4, y - size * 0.55, size * 0.1, size * 1.05);
}
