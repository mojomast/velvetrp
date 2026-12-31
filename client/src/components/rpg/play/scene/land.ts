import { clamp, lerp, smooth, type Rgb } from "./math";
import { airColor, penOf, type Canvas, type Stage } from "./stage";

/** The shape and cover of the country around a place. Lengths are metres, z is the distance from the viewer. */
export interface Country {
  /** Metres of the biggest rolling hills, and how near they begin. */
  hills: number;
  hillsFrom: number;
  /** Mountain ranges behind each other: how far, how high, how wide one mountain is. Air lies between them. */
  ranges: readonly { at: number; high: number; wide: number }[];
  /** Anything else: the hill under a castle, a cutting, a quay. Added to the height. */
  shape?: (x: number, z: number) => number;
  /** Metres the shape may add far away. */
  crest?: number;
  /** Where nothing uneven may lie, 0 to 1. */
  level?: (x: number, z: number) => number;
  /** Middle of the way through the picture at this distance, and its half width. */
  path?: { at: (z: number) => number; half: number; from?: number; to: number; paved?: boolean };
  ground: Rgb;
  ground2: Rgb;
  rock: Rgb;
  way: Rgb;
  /** 0 bare, 1 snow lies on all but the steep. */
  snow: number;
  /** Ploughed and mown fields around a settled place. */
  fields: number;
  /** Woods that cover the far slopes, 0 to 1. */
  woods: number;
}

/** Height of the land at a point, with less detail far away. */
export function heightAt(stage: Stage, land: Country, x: number, z: number): number {
  const { noise } = stage;
  const level = land.level ? land.level(x, z) : 0;
  let height = land.shape ? land.shape(x, z) : 0;
  const near = 1 - smooth(500, 1600, z);
  if (near > 0) height += (noise.soft(x * 0.017, z * 0.017, 4) - 0.5) * 5 * near * (1 - level);
  const rolling = smooth(land.hillsFrom, land.hillsFrom * 2.6, z);
  if (rolling > 0 && land.hills > 0)
    height +=
      (noise.soft(x * 0.00125 + 70, z * 0.00125, z < 3000 ? 6 : 5) - 0.36) * land.hills * 2 * rolling * (1 - level);
  if (z > 2400)
    for (let i = 0; i < land.ranges.length; i += 1) {
      const range = land.ranges[i]!;
      const off = (z - range.at) / (range.at * 0.26);
      if (off < -1 || off > 1) continue;
      const size = 1 / range.wide;
      const mass = 0.5 + 0.8 * noise.at(x * size * 0.55 + 31 + i * 9, i * 5 + 0.5);
      height +=
        (0.12 + noise.ridged(x * size + 11 + i * 37, z * size + 3, 5)) * range.high * mass * (1 - off * off) ** 2;
    }
  return height;
}

/** One slice of the country between two distances, on its own see-through canvas. */
export interface Slice {
  canvas: Canvas;
  /** Things that stand nearer than this are drawn after it. */
  from: number;
}

/** Each step goes this much further than the last; finer among the mountains, whose flanks are steep. */
const NEAR_STEP = 1.012;
const FAR_STEP = 1.0085;
const FAR = 2700;
const END = 15500;

/**
 * Walks from the near ground to the far peaks, one column of the picture at a time, and paints what each step rises
 * above the one before. Light grazes the slopes and throws their shade across the valleys.
 */
export function* paintLand(stage: Stage, land: Country, cuts: readonly number[]): Generator<void, Slice[], void> {
  const { width, height, noise, horizon, focal, middle, eye, toLight, hour, reach } = stage;
  const fine = Math.min(stage.density, 1.25);
  const columns = Math.ceil(width * fine);
  const rows = Math.ceil(height * fine);
  const nearest = (focal * eye) / (height - horizon + 14);
  const steps: number[] = [];
  for (let z = nearest * 0.85; z < END; z *= z < FAR ? NEAR_STEP : FAR_STEP) steps.push(z);
  const count = steps.length;
  // Once a column has risen above everything that could still come behind it, the walk can stop.
  const highest = Math.max(...land.ranges.map((range) => range.high * 1.25)) + land.hills + (land.crest ?? 0);
  const ceiling = steps.map((z) => (horizon + (focal * (eye - (z < 900 ? 400 : highest))) / z) * fine);
  for (let i = count - 2; i >= 0; i -= 1) ceiling[i] = Math.min(ceiling[i]!, ceiling[i + 1]!);
  const edges = [0, ...cuts, Infinity];
  const layers = edges.slice(0, -1).map(() => new Float32Array(columns * rows * 4));
  const layerOf = steps.map((z) => edges.findIndex((edge, i) => z >= edge && z < edges[i + 1]!));

  const heights = new Float32Array(count);
  const before = new Float32Array(count);
  const shade = new Float32Array(count);
  const fromRight = toLight[0] > 0;
  const steep = clamp(toLight[1] / Math.abs(toLight[0]), 0.08, 3) * 0.55;
  const mistHeight = 26;
  const fogs = steps.map((z) => 0.95 * (1 - Math.exp(-z / reach)));
  const lows = steps.map((z) => hour.mist * 0.62 * smooth(260, 1500, z));
  const cold = land.snow;

  for (let c = 0; c < columns; c += 1) {
    const column = fromRight ? columns - 1 - c : c;
    const screenX = column / fine;
    const slope = (screenX - middle) / focal;
    const air = airColor(stage, screenX);
    let top = rows;
    let lastR = 0;
    let lastG = 0;
    let lastB = 0;
    let layerNow = -1;
    let first = true;
    let hidden = false;
    for (let i = 0; i < count; i += 1) {
      if (ceiling[i]! >= top) {
        // Nothing here is seen; what the next column reads must still be there.
        heights.fill(NaN, i);
        shade.fill(-1e6, i);
        break;
      }
      const z = steps[i]!;
      const x = slope * z;
      const h = heightAt(stage, land, x, z);
      heights[i] = h;
      const stride = z / focal / fine;
      const cast = c === 0 ? h : Math.max(h, shade[i]! - stride * steep);
      shade[i] = cast;
      const y = (horizon + (focal * (eye - h)) / z) * fine;
      const seen = y < top;
      if (!seen && !first) {
        hidden = true;
        continue;
      }
      // Slope of the ground here, from the column before and the step before.
      const alongX = c === 0 || Number.isNaN(before[i]!) ? 0 : ((h - before[i]!) / stride) * (fromRight ? -1 : 1);
      const alongZ = i === 0 ? 0 : (h - heights[i - 1]!) / (z - steps[i - 1]!);
      const long = 1 / Math.sqrt(1 + alongX * alongX + alongZ * alongZ);
      const nx = -alongX * long;
      const nz = -alongZ * long;
      const shadow = smooth(0.4, 2 + z * 0.006, cast - h);
      // Grass and stubble catch low light that a smooth floor would not.
      const facing =
        (Math.max(0, nx * toLight[0] + long * toLight[1] + nz * toLight[2]) * 0.92 + 0.16) * (1 - shadow * 0.85);

      // What grows or lies here.
      const patch = noise.soft(x * 0.006 + 5, z * 0.0035 + 8, z < 1200 ? 3 : 1);
      const speck = z < 900 ? noise.at(x * 0.5, z * 0.16) * 0.6 + noise.at(x * 1.9, z * 0.5) * 0.4 : 0.5;
      let m = clamp((patch - 0.35) * 2.6);
      let r = lerp(land.ground[0], land.ground2[0], m);
      let g = lerp(land.ground[1], land.ground2[1], m);
      let b = lerp(land.ground[2], land.ground2[2], m);
      if (land.fields > 0 && z > 210 && z < 2600) {
        // Fields: a patchwork of strips, each with a tone of its own.
        const fx = x * 0.0085 + z * 0.0035 + 0.4;
        const fz = z * 0.0062 - x * 0.0011;
        const strip = Math.floor(fx) * 37 + Math.floor(fz) * 113;
        const tone = noise.at(strip * 0.73 + 0.5, strip * 0.31 + 0.5);
        const rut = Math.sin((tone > 0.5 ? fx : fz) * 62) * 0.05 * (1 - smooth(300, 900, z));
        const hedge = Math.min(fx - Math.floor(fx), fz - Math.floor(fz)) < 0.03 && z > 380 ? 0.62 : 1;
        m = land.fields * (1 - (land.level ? land.level(x, z) * 0.6 : 0));
        r = lerp(r, (tone > 0.6 ? 186 : 118) * (0.86 + tone * 0.3 + rut) * hedge, m * 0.9);
        g = lerp(g, (tone > 0.6 ? 160 : 132) * (0.86 + tone * 0.3 + rut) * hedge, m * 0.9);
        b = lerp(b, (tone > 0.6 ? 104 : 82) * (0.86 + tone * 0.3 + rut) * hedge, m * 0.9);
      }
      if (land.woods > 0 && z > 900) {
        const wood =
          smooth(0.62 - land.woods * 0.32, 0.7 - land.woods * 0.32, noise.soft(x * 0.0021 + 50, z * 0.0021, 4)) *
          (1 - smooth(260, 520, h));
        r = lerp(r, 46, wood * 0.85);
        g = lerp(g, 66, wood * 0.85);
        b = lerp(b, 54, wood * 0.85);
      }
      const bare = smooth(
        0.42,
        0.8,
        Math.sqrt(alongX * alongX + alongZ * alongZ) + (patch - 0.5) * 0.35 + smooth(300, 900, h) * 0.3,
      );
      if (bare > 0) {
        const grit = 0.8 + noise.at(x * 0.009, h * 0.045 + z * 0.002) * 0.4;
        r = lerp(r, land.rock[0] * grit, bare);
        g = lerp(g, land.rock[1] * grit, bare);
        b = lerp(b, land.rock[2] * grit, bare);
      }
      if (cold > 0) {
        const lies = cold * smooth(0.34, 0.6, long + (patch - 0.5) * 0.3);
        r = lerp(r, 214, lies);
        g = lerp(g, 220, lies);
        b = lerp(b, 228, lies);
      }
      if (land.path && z < land.path.to) {
        const off = Math.abs(x - land.path.at(z)) + (speck - 0.5) * 1.6;
        const on = 1 - smooth(land.path.half * 0.72, land.path.half * 1.12, off);
        if (on > 0) {
          const rut = 1 - (land.path.paved ? 0.3 : 0.18) * Math.exp(-(((off / land.path.half - 0.45) * 6) ** 2));
          r = lerp(r, land.way[0] * rut, on * (1 - cold * 0.45));
          g = lerp(g, land.way[1] * rut, on * (1 - cold * 0.45));
          b = lerp(b, land.way[2] * rut, on * (1 - cold * 0.45));
        }
      }
      const tuft = 0.84 + speck * 0.32;
      const fill = 0.86 + long * 0.32;
      r = (r / 255) * tuft * (hour.shade[0] * fill + hour.light[0] * 1.2 * facing);
      g = (g / 255) * tuft * (hour.shade[1] * fill + hour.light[1] * 1.2 * facing);
      b = (b / 255) * tuft * (hour.shade[2] * fill + hour.light[2] * 1.2 * facing);
      // Bright ground eases towards white instead of losing its shape there.
      const most = Math.max(r, g, b);
      if (most > 150) {
        const soft = (150 + 95 * (1 - Math.exp((150 - most) / 95))) / most;
        r *= soft;
        g *= soft;
        b *= soft;
      }
      const low = lows[i]! * Math.exp(-Math.max(0, h) / mistHeight);
      const fog = 1 - (1 - fogs[i]!) * (1 - low);
      r = lerp(r, air[0], fog);
      g = lerp(g, air[1], fog);
      b = lerp(b, air[2], fog);
      if (first) {
        lastR = r;
        lastG = g;
        lastB = b;
        first = false;
        if (!seen) continue;
      }
      // What comes out from behind a crest keeps its own colour; the crest does not bleed into it.
      if (hidden) [lastR, lastG, lastB] = [r, g, b];
      hidden = false;
      const layer = layerOf[i]!;
      const pixels = layers[layer]!;
      // A new slice begins a little lower than the last one ends, so that no seam shows between them.
      const start = layer === layerNow ? top : Math.min(rows, top + 2);
      layerNow = layer;
      const end = Math.max(0, y);
      const span = Math.max(1, top - end);
      for (let row = Math.floor(end); row < start; row += 1) {
        const part = Math.min(row + 1, start) - Math.max(row, end);
        if (part <= 0) continue;
        const t = clamp((top - row - 0.5) / span);
        const at = (row * columns + column) * 4;
        pixels[at] = pixels[at]! + lerp(lastR, r, t) * part;
        pixels[at + 1] = pixels[at + 1]! + lerp(lastG, g, t) * part;
        pixels[at + 2] = pixels[at + 2]! + lerp(lastB, b, t) * part;
        pixels[at + 3] = pixels[at + 3]! + part;
      }
      top = end;
      lastR = r;
      lastG = g;
      lastB = b;
      if (top <= 0) break;
    }
    before.set(heights);
    if (c % 8 === 7) yield;
  }

  const slices: Slice[] = [];
  for (const [i, pixels] of layers.entries()) {
    const canvas = stage.makeCanvas(columns, rows);
    const pen = penOf(canvas);
    const image = pen.createImageData(columns, rows);
    const data = image.data;
    for (let at = 0; at < pixels.length; at += 4) {
      const alpha = pixels[at + 3]!;
      if (alpha <= 0) continue;
      data[at] = pixels[at]! / alpha;
      data[at + 1] = pixels[at + 1]! / alpha;
      data[at + 2] = pixels[at + 2]! / alpha;
      data[at + 3] = Math.min(1, alpha) * 255;
    }
    pen.putImageData(image, 0, 0);
    slices.push({ canvas, from: edges[i]! });
    yield;
  }
  return slices.reverse();
}
