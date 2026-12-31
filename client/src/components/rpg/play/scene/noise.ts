export type Random = () => number;

/** The same words always give the same row of numbers from 0 up to 1. */
export function seeded(words: string): Random {
  let state = 2166136261;
  for (const char of words) state = Math.imul(state ^ char.codePointAt(0)!, 16777619);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const FADE = new Float32Array(1025).map((_, i) => (i / 1024) ** 2 * (3 - (2 * i) / 1024));

/** Smooth noise over a plane, and the two ways of piling it up that clouds and mountains need. */
export class Noise {
  private readonly values = new Float32Array(65536);

  constructor(random: Random) {
    for (let i = 0; i < 65536; i += 1) this.values[i] = random();
  }

  at(x: number, y: number): number {
    const left = Math.floor(x);
    const top = Math.floor(y);
    const u = FADE[((x - left) * 1024) | 0]!;
    const v = FADE[((y - top) * 1024) | 0]!;
    const row = (top & 255) << 8;
    const below = ((top + 1) & 255) << 8;
    const a = left & 255;
    const b = (left + 1) & 255;
    const values = this.values;
    const high = values[row + a]!;
    const low = values[below + a]!;
    const upper = high + (values[row + b]! - high) * u;
    return upper + (low + (values[below + b]! - low) * u - upper) * v;
  }

  /** Clouds, mist, patches of ground: 0 to 1, mostly near the middle. */
  soft(x: number, y: number, octaves: number): number {
    let sum = 0;
    let size = 0.5;
    let total = 0;
    for (let i = 0; i < octaves; i += 1) {
      sum += size * this.at(x, y);
      total += size;
      size *= 0.5;
      const turned = x * 1.62 - y * 1.21 + 17.3;
      y = x * 1.21 + y * 1.62 + 9.1;
      x = turned;
    }
    return sum / total;
  }

  /** Sharp crests with rough flanks and smooth valleys. */
  ridged(x: number, y: number, octaves: number): number {
    let sum = 0;
    let size = 0.5;
    let total = 0;
    let weight = 1;
    for (let i = 0; i < octaves; i += 1) {
      let crest = 1 - Math.abs(2 * this.at(x, y) - 1);
      crest *= crest;
      sum += size * crest * weight;
      total += size;
      weight = crest * 1.7 > 1 ? 1 : crest * 1.7;
      size *= 0.5;
      const turned = x * 1.62 - y * 1.21 + 5.7;
      y = x * 1.21 + y * 1.62 + 11.9;
      x = turned;
    }
    return sum / total;
  }
}
