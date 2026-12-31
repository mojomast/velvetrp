import { clamp, css, mix, scale, type Rgb } from "./math";
import { lit, type Stage } from "./stage";

/** Fir and pine: ragged tiers, brighter on the side of the light. */
export function conifer(
  stage: Stage,
  x: number,
  y: number,
  size: number,
  z: number,
  color: Rgb = [58, 84, 70],
  dusk = 0,
): void {
  const { pen, random, toLight, details, density, hour } = stage;
  const side = toLight[0] > 0 ? 1 : -1;
  const gloom = mix(scale(hour.shade, 0.16), scale(hour.cloudDark, 0.3), 0.4);
  const dark = mix(lit(stage, color, [-side * 0.7, 0.2, -0.5], z, x), gloom, dusk);
  const light = mix(lit(stage, mix(color, [130, 146, 96], 0.35), [side * 0.8, 0.6, 0], z, x), gloom, dusk * 0.85);
  const tiers = Math.max(5, Math.min(13, Math.round(4 + (size * density) / 11)));
  const wide = size * (0.17 + random() * 0.05);
  const lean = (random() - 0.5) * size * 0.03;
  const reach: number[] = [];
  for (let i = 0; i < tiers * 2; i += 1) reach.push(0.72 + random() * 0.42);
  pen.fillStyle = css(mix(dark, [0, 0, 0], 0.25));
  pen.fillRect(x - size * 0.014, y - size * 0.16, size * 0.028, size * 0.16);
  const outline = (from: 1 | -1, part: number, color: Rgb, alpha: number) => {
    pen.fillStyle = css(color, alpha);
    pen.beginPath();
    pen.moveTo(x + lean, y - size);
    for (let i = 1; i <= tiers; i += 1) {
      const k = i / tiers;
      const out = wide * k ** 0.82 * reach[i * 2 - (from > 0 ? 1 : 2)]! * part;
      const at = y - size + size * 0.93 * k;
      pen.lineTo(x + lean * (1 - k) + from * out, at + size * 0.018);
      pen.lineTo(x + lean * (1 - k) + from * out * 0.5, at - size * 0.012);
    }
    pen.lineTo(x, y - size * 0.05);
    pen.fill();
  };
  outline(1, 1, dark, 1);
  outline(-1, 1, dark, 1);
  if (size * density < 14) return;
  outline(side, 0.92, light, 0.5);
  if (size * density < 34) return;
  // Boughs: short strokes that hang from the stem, lit from above.
  const snow = details.cold;
  pen.lineCap = "round";
  for (let i = 1; i <= tiers; i += 1) {
    const k = i / tiers;
    const at = y - size + size * 0.93 * k;
    for (const from of [-1, 1] as const) {
      const out = wide * k ** 0.82 * reach[i * 2 - (from > 0 ? 1 : 2)]!;
      const tone = snow
        ? mix(lit(stage, [226, 234, 248], [from * 0.3, 0.9, 0], z, x), gloom, dusk * 0.7)
        : from === side
          ? mix(light, [255, 255, 255], 0.04)
          : mix(dark, light, 0.3);
      pen.strokeStyle = css(tone, snow ? 0.8 : 0.5);
      pen.lineWidth = Math.max(0.5, size * (snow ? 0.014 : 0.009));
      pen.beginPath();
      pen.moveTo(x + from * out * 0.18, at - size * 0.05);
      pen.quadraticCurveTo(x + from * out * 0.6, at - size * 0.035, x + from * out * 0.94, at + size * 0.012);
      pen.stroke();
    }
  }
}

/** Oak, beech, orchard tree: a crown of leaf masses over a short trunk. */
export function broadleaf(
  stage: Stage,
  x: number,
  y: number,
  size: number,
  z: number,
  color: Rgb = [92, 110, 64],
  shape = 1,
  /** How far the tree stands in the picture's own dark, as things close to the eye do. */
  dusk = 0,
): void {
  const { pen, random, toLight, density, hour } = stage;
  const side = toLight[0] > 0 ? 1 : -1;
  const gloom: Rgb = mix(scale(hour.shade, 0.16), scale(hour.cloudDark, 0.3), 0.4);
  const tone = (body: Rgb, normal: readonly [number, number, number], part: number) =>
    mix(lit(stage, body, normal, z, x), gloom, dusk * part);
  const dark = tone(mix(color, [38, 56, 52], 0.45), [-side * 0.6, -0.2, -0.5], 1);
  const middle = tone(color, [side * 0.2, 0.7, -0.3], 0.94);
  const light = tone(mix(color, [190, 184, 104], 0.24), [side * 0.8, 0.65, 0], 0.8);
  const trunk = tone([92, 74, 60], [side * 0.3, 0, -0.9], 1);
  pen.strokeStyle = css(trunk);
  pen.lineCap = "round";
  pen.lineWidth = Math.max(0.7, size * 0.055);
  pen.beginPath();
  pen.moveTo(x, y);
  pen.quadraticCurveTo(x + size * 0.02, y - size * 0.3, x - size * 0.01, y - size * 0.55);
  pen.stroke();
  if (size * density > 40) {
    pen.lineWidth = size * 0.028;
    for (const way of [-1, 1]) {
      pen.beginPath();
      pen.moveTo(x, y - size * 0.24);
      pen.quadraticCurveTo(x + way * size * 0.1, y - size * 0.4, x + way * size * 0.22, y - size * 0.55);
      pen.stroke();
    }
  }
  // Leaf masses first, then dabs of leaves over them: dark below and behind, bright where the light falls.
  const masses: [number, number, number][] = [];
  const count = size * density < 26 ? 4 : 8;
  for (let i = 0; i < count; i += 1) {
    const angle = (i / count) * Math.PI * 2 + random();
    const far = i === 0 ? 0 : 0.55 + random() * 0.35;
    masses.push([Math.cos(angle) * far * 0.27 * shape, -0.63 + Math.sin(angle) * far * 0.25, 0.15 + random() * 0.07]);
  }
  pen.fillStyle = css(dark);
  pen.beginPath();
  for (const [mx, my, radius] of masses) {
    pen.moveTo(x + (mx + radius * shape) * size, y + my * size);
    pen.ellipse(x + mx * size, y + my * size, radius * size * (0.4 + shape * 0.6), radius * size * 0.9, 0, 0, 7);
  }
  pen.fill();
  // A second, smaller body in the middle tone, moved towards the light.
  if (size * density > 12) {
    pen.fillStyle = css(middle, 0.8);
    pen.beginPath();
    for (const [mx, my, radius] of masses) {
      const cx = x + (mx + side * radius * 0.28 * shape) * size;
      const cy = y + (my - radius * 0.3) * size;
      pen.moveTo(cx + radius * 0.7 * shape * size, cy);
      pen.ellipse(cx, cy, radius * size * 0.66 * (0.4 + shape * 0.6), radius * size * 0.58, 0, 0, 7);
    }
    pen.fill();
  }
  const dabs = Math.round(clamp(size * density * 7, 14, 1700));
  const leaf = size * clamp(0.36 / Math.sqrt(size * density), 0.011, 0.09);
  // One path for each tone: hundreds of single fills would take most of a forest's time.
  const paths: number[][] = [[], [], [], []];
  for (let i = 0; i < dabs; i += 1) {
    const [mx, my, radius] = masses[Math.floor(random() * count)]!;
    const angle = random() * Math.PI * 2;
    const far = Math.sqrt(random()) * 1.12;
    const dx = Math.cos(angle) * far;
    const dy = Math.sin(angle) * far;
    // Lit by where the dab sits on its mass and on the whole crown.
    const facing = dx * side * 0.55 - dy * 0.6 + (mx / 0.3) * side * 0.3 - (my + 0.6) * 1.1 + (random() - 0.5) * 0.55;
    paths[facing > 0.45 ? 3 : facing > 0.1 ? 2 : facing > -0.3 ? 1 : 0]!.push(
      x + (mx + dx * radius * shape) * size,
      y + (my + dy * radius) * size,
      leaf * (0.7 + random() * 0.6),
      random() * 3,
    );
  }
  [dark, mix(dark, middle, 0.55), mix(middle, light, 0.2), mix(middle, light, 0.8)].forEach((tone, k) => {
    const path = paths[k]!;
    pen.fillStyle = css(tone, 0.88);
    pen.beginPath();
    for (let i = 0; i < path.length; i += 4) {
      const [px, py, long, turn] = [path[i]!, path[i + 1]!, path[i + 2]!, path[i + 3]!];
      const ax = Math.cos(turn) * long;
      const ay = Math.sin(turn) * long;
      pen.moveTo(px - ax, py - ay);
      pen.quadraticCurveTo(px - ay * 0.9, py + ax * 0.9, px + ax, py + ay);
      pen.quadraticCurveTo(px + ay * 0.9, py - ax * 0.9, px - ax, py - ay);
    }
    pen.fill();
  });
}

/** Grass, reeds and low brush along the lower edge, dark against the picture. */
export function verge(stage: Stage, from: number, to: number, y: number, size: number, color: Rgb, alpha = 1): void {
  const { pen, random } = stage;
  pen.lineCap = "round";
  for (let x = from; x < to; x += 1.1 + random() * 2.4) {
    const tuft = stage.noise.at(x * 0.045, size) ** 2;
    if (tuft < 0.08) continue;
    const tall = size * (0.2 + random() * 0.5 + tuft * 1.1);
    const lean = (random() - 0.35) * tall * 0.6;
    pen.strokeStyle = css(color, alpha * (0.6 + random() * 0.4));
    pen.lineWidth = 0.6 + random() * 0.9;
    pen.beginPath();
    pen.moveTo(x, y);
    pen.quadraticCurveTo(x + lean * 0.2, y - tall * 0.6, x + lean, y - tall);
    pen.stroke();
  }
}

/** A boulder with one lit face. */
export function boulder(
  stage: Stage,
  x: number,
  y: number,
  size: number,
  z: number,
  color: Rgb = [122, 116, 112],
  dusk = 0,
): void {
  const { pen, random, toLight, details, hour } = stage;
  const gloom = mix(scale(hour.shade, 0.16), scale(hour.cloudDark, 0.3), 0.4);
  const side = toLight[0] > 0 ? 1 : -1;
  const points: [number, number][] = [];
  const corners = 9;
  for (let i = 0; i <= corners; i += 1) {
    const angle = Math.PI * (1 - i / corners);
    const out = 0.78 + random() * 0.34;
    points.push([x + Math.cos(angle) * size * 0.62 * out, y - Math.sin(angle) * size * 0.56 * out]);
  }
  const fill = (list: [number, number][], color: Rgb, alpha = 1) => {
    pen.fillStyle = css(mix(color, gloom, dusk), alpha);
    pen.beginPath();
    list.forEach(([px, py], i) => (i ? pen.lineTo(px, py) : pen.moveTo(px, py)));
    pen.closePath();
    pen.fill();
  };
  fill(points, lit(stage, color, [-side * 0.5, 0.1, -0.7], z, x));
  const crown = points[side > 0 ? 6 : 3]!;
  const middle: [number, number] = [x + side * size * 0.06, y - size * 0.2];
  const lightSide = side > 0 ? points.slice(4) : points.slice(0, 6);
  fill([...lightSide, middle], lit(stage, details.cold ? [214, 222, 236] : color, [side * 0.75, 0.6, -0.1], z, x), 0.9);
  fill(
    [crown, points[side > 0 ? 8 : 1]!, [x + side * size * 0.4, y], middle],
    lit(stage, color, [side * 0.6, -0.1, -0.5], z, x),
    0.65,
  );
}

/** The stem of a tree beside the viewer: it runs out of the picture at the top, where its lowest boughs hang in. */
export function nearStem(stage: Stage, x: number, wide: number, needles: boolean, dusk: number): void {
  const { pen, random, toLight, hour, height, details } = stage;
  const side = toLight[0] > 0 ? 1 : -1;
  const gloom = mix(scale(hour.shade, 0.14), scale(hour.cloudDark, 0.24), 0.4);
  const bark: Rgb = needles ? [104, 78, 64] : [98, 88, 74];
  const dark = mix(lit(stage, bark, [-side * 0.8, 0, -0.5], 40, x), gloom, dusk);
  const light = mix(lit(stage, bark, [side * 0.9, 0.1, -0.3], 40, x), gloom, dusk * 0.72);
  const lean = (random() - 0.5) * wide * 0.9;
  const at = (y: number) => x + lean * (1 - y / height);
  const half = (y: number) => wide * (0.36 + 0.14 * (y / height) + 0.5 * Math.max(0, y / height - 0.8) ** 1.5 * 6);
  const fill = pen.createLinearGradient(x - wide * 0.6, 0, x + wide * 0.6, 0);
  fill.addColorStop(side > 0 ? 0 : 1, css(mix(dark, gloom, 0.4)));
  fill.addColorStop(0.5, css(dark));
  fill.addColorStop(side > 0 ? 0.86 : 0.14, css(light));
  fill.addColorStop(side > 0 ? 1 : 0, css(mix(light, hour.glow, 0.14)));
  pen.fillStyle = fill;
  pen.beginPath();
  const edge = Array.from({ length: 25 }, (_, i) => (i / 24) * (height + 6));
  edge.forEach((y, i) => {
    const px = at(y) - half(y) - random() * wide * 0.05;
    if (i) pen.lineTo(px, y);
    else pen.moveTo(px, y);
  });
  for (const y of edge.reverse()) pen.lineTo(at(y) + half(y) + random() * wide * 0.05, y);
  pen.fill();
  // Bark: long broken furrows.
  for (let i = 0; i < wide * 2.2; i += 1) {
    const k = random() * 2 - 1;
    const from = random() * height;
    const long = height * (0.05 + random() * 0.16);
    pen.strokeStyle = css(random() < 0.6 ? gloom : mix(light, hour.glow, 0.1), 0.35 + random() * 0.25);
    pen.lineWidth = 0.6 + random() * 1.2;
    pen.beginPath();
    pen.moveTo(at(from) + k * half(from) * 0.92, from);
    pen.quadraticCurveTo(
      at(from) + k * half(from) * 0.92 + (random() - 0.5) * 4,
      from + long / 2,
      at(from + long) + k * half(from + long) * 0.92,
      from + long,
    );
    pen.stroke();
  }
  if (details.dry) return;
  // Leaves of the lowest boughs along the upper edge.
  const tones = [gloom, mix(gloom, lit(stage, [70, 92, 56], [side * 0.5, 0.5, 0], 40, x), 0.28)];
  for (const [k, tone] of tones.entries()) {
    pen.fillStyle = css(tone, 0.94);
    pen.strokeStyle = css(tone, 0.94);
    pen.lineCap = "round";
    pen.beginPath();
    for (let i = 0; i < 150; i += 1) {
      const out = (random() + random() - 1) * wide * 4.2;
      const px = x + out;
      const low = height * 0.3 * (1 - (Math.abs(out) / (wide * 4.2)) ** 1.6) * (0.55 + 0.45 * Math.sin(px * 0.09 + k));
      const py = random() * Math.max(4, low);
      if (needles) {
        pen.moveTo(px, py);
        pen.lineTo(px + (out > 0 ? 1 : -1) * 7, py + 3 + random() * 3);
      } else {
        const turn = random() * 3;
        const [ax, ay] = [Math.cos(turn) * 4.6, Math.sin(turn) * 4.6];
        pen.moveTo(px - ax, py - ay);
        pen.quadraticCurveTo(px - ay * 0.9, py + ax * 0.9, px + ax, py + ay);
        pen.quadraticCurveTo(px + ay * 0.9, py - ax * 0.9, px - ax, py - ay);
      }
    }
    pen.lineWidth = 1.5;
    if (needles) pen.stroke();
    else pen.fill();
  }
}

/** Flat stones laid on each other beside a way over the heights. */
export function cairn(stage: Stage, x: number, y: number, size: number, z: number): void {
  const { pen, random, toLight, details } = stage;
  const side = toLight[0] > 0 ? 1 : -1;
  let top = y;
  for (let i = 0; i < 6; i += 1) {
    const wide = size * (0.42 - i * 0.055) * (0.9 + random() * 0.2);
    const tall = size * (0.19 - i * 0.012);
    const off = (random() - 0.5) * size * 0.07;
    const stone: Rgb = [138 - i * 4, 130 - i * 3, 124];
    const dark = lit(stage, stone, [-side * 0.7, 0, -0.6], z, x);
    const light = lit(stage, stone, [side * 0.8, 0.4, -0.2], z, x);
    const fill = pen.createLinearGradient(x + off - wide, 0, x + off + wide, 0);
    fill.addColorStop(side > 0 ? 0 : 1, css(dark));
    fill.addColorStop(side > 0 ? 1 : 0, css(light));
    pen.fillStyle = fill;
    pen.beginPath();
    pen.ellipse(x + off, top - tall * 0.42, wide, tall * 0.56, (random() - 0.5) * 0.14, 0, 7);
    pen.fill();
    if (details.cold && i === 5) {
      pen.fillStyle = css(lit(stage, [228, 235, 248], [0, 1, 0], z, x));
      pen.beginPath();
      pen.ellipse(x + off, top - tall * 0.72, wide * 0.8, tall * 0.3, 0, 0, 7);
      pen.fill();
    }
    top -= tall * 0.86;
  }
}
