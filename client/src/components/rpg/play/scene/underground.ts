import { LAMP, beam, glow, puff } from "./light";
import { clamp, css, lerp, mix, smooth, type Rgb } from "./math";
import { lantern } from "./rooms";
import { penOf, type Stage, type Steps } from "./stage";

interface Flame {
  x: number;
  y: number;
  reach: number;
  color: Rgb;
  strength: number;
}

const DARK: Rgb = [12, 9, 18];

/** The gallery that leads on from the middle of the picture, and the far point all its lines run to. */
interface Mouth {
  x: number;
  half: number;
  top: number;
  foot: number;
  farX: number;
  farY: number;
  shape: "timber" | "arch" | "rough";
}

/** How far into the gallery its frames, ribs and lamps stand; 1 is its opening. */
const SETS = [1, 1.32, 1.74, 2.3, 3.05, 4.1, 5.6, 7.8, 11];
const INNER_LAMPS = [
  [1.52, 0.5],
  [2.62, 0.95],
  [4.8, 1.1],
  [9, 1.6],
] as const;

/** Where a point of the opening lies once it is this far in. */
const inward = (mouth: Mouth, x: number, y: number, far: number): [number, number] => [
  mouth.farX + (x - mouth.farX) / far,
  mouth.farY + (y - mouth.farY) / far,
];

/** 1 on the edge of the opening, less inside it: its inverse is the distance down the gallery at that point. */
function nearness(mouth: Mouth, x: number, y: number): number {
  const dx =
    (x - mouth.farX) / (x < mouth.farX ? mouth.farX - mouth.x + mouth.half : mouth.x + mouth.half - mouth.farX);
  const sideways = Math.abs(dx);
  if (y >= mouth.farY) return Math.max(sideways, (y - mouth.farY) / (mouth.foot - mouth.farY));
  const up = (mouth.farY - y) / (mouth.farY - mouth.top);
  if (mouth.shape === "timber") return Math.max(sideways, up);
  // Straight sides up to the spring of the arch, then a half round.
  const spring = mouth.shape === "arch" ? 0.3 : 0.05;
  if (sideways > 0 && up / sideways <= spring) return sideways;
  const e = 1 - spring;
  const a = sideways * sideways + (up / e) ** 2;
  const b = (up * spring) / (e * e);
  const c = (spring / e) ** 2 - 1;
  const m = (b + Math.sqrt(Math.max(0, b * b - a * c))) / a;
  return 1 / m;
}

export function* underground(stage: Stage): Steps {
  const { pen, width, height, details, random, middle, hour } = stage;
  const unit = height / 214;
  const vault = details.vault;
  const cave = details.cave && !vault;
  const half = (vault ? 70 : 80) * unit;
  const mouth: Mouth = {
    x: middle,
    half,
    top: height * (vault ? 0.24 : 0.27),
    foot: height * 0.83,
    farX: middle - half * 0.2,
    farY: height * 0.6,
    shape: vault ? "arch" : cave ? "rough" : "timber",
  };

  // Lamps on the walls, and daylight that falls through a gap in the roof.
  const day = stage.moon ? 0.35 : lerp(0.45, 1, clamp(hour.sunHeight * 1.6));
  const fall = middle - (width < 700 ? 150 : 292) * unit;
  const sky = mix(hour.light, hour.low, 0.35);
  const flames: Flame[] = [];
  // Never at even steps: some bays lie in the dark, and towards the edges the lamps grow fewer.
  for (const [at, strength] of [
    [-560, 0.4],
    [-118, 0.75],
    [128, 1],
    [322, 0.62],
    [548, 0.85],
    [840, 0.5],
    [1130, 0.7],
    [-830, 0.35],
  ] as const) {
    const x = middle + (at + (random() - 0.5) * 34) * unit;
    if (x < 30 || x > width - 14 || Math.abs(x - fall) < 80 * unit) continue;
    if (cave && Math.abs(at) > 400) continue;
    flames.push({
      x,
      y: height * (vault ? 0.5 : 0.43 + (random() - 0.5) * 0.05),
      reach: 178 * unit,
      color: [255, 160, 84],
      strength,
    });
  }
  const lights: Flame[] = [
    ...flames,
    { x: mouth.farX, y: height * 0.8, reach: 165 * unit, color: [255, 150, 74], strength: 0.9 },
    { x: fall, y: height * 0.34, reach: 120 * unit, color: sky, strength: 0.75 * day },
    { x: fall - 14 * unit, y: height * 0.84, reach: 130 * unit, color: sky, strength: 0.8 * day },
  ];

  yield* rock(stage, mouth, lights, vault, cave, unit);
  if (!vault && !cave && !details.flooded) rails(stage, mouth, unit);
  passage(stage, mouth, unit);
  yield;
  if (vault) arches(stage, mouth, flames, unit);
  else if (cave) stalactites(stage, mouth, unit);
  else props(stage, mouth, flames, unit);
  yield;
  if (details.flooded) pools(stage, height * 0.8, 1, unit);
  else pools(stage, height * 0.84, 0.3, unit);
  if (!vault && !cave && !details.flooded) cart(stage, mouth, unit);

  // The shaft of light, and dust that turns in it.
  const lean = stage.toLight[0] > 0 ? -1 : 1;
  beam(
    pen,
    [fall - lean * 16 * unit, height * 0.02],
    [fall + lean * 20 * unit, height * 0.95],
    24 * unit,
    74 * unit,
    sky,
    0.62 * day,
  );
  beam(
    pen,
    [fall - lean * 34 * unit, height * 0.02],
    [fall - lean * 4 * unit, height * 0.9],
    8 * unit,
    24 * unit,
    sky,
    0.4 * day,
  );
  for (let i = 0; i < 60; i += 1) {
    const k = random();
    const x = fall + lean * lerp(-16, 20, k) * unit + (random() - 0.5) * lerp(24, 70, k) * unit;
    glow(pen, x, height * lerp(0.05, 0.92, k), 1.5, sky, 0.7 * day * random());
  }
  for (const flame of flames) {
    if (vault) candle(stage, flame.x, flame.y + 8 * unit, unit);
    else lantern(pen, flame.x, flame.y, 6.5 * unit, flame.y - 16 * unit);
    glow(pen, flame.x, flame.y, 46 * unit, LAMP, 0.3 + flame.strength * 0.28);
    glow(pen, flame.x, flame.y, 14 * unit, [255, 214, 150], 0.5);
  }
  for (let i = 0; i < 60; i += 1)
    glow(pen, middle + (random() - 0.5) * 520 * unit, height * (0.25 + random() * 0.6), 1.4, LAMP, 0.55 * random());

  // Rock close to the eye frames the picture.
  near(stage, unit);
  const left = pen.createLinearGradient(0, 0, width * 0.32, 0);
  left.addColorStop(0, css(DARK, 0.7));
  left.addColorStop(1, css(DARK, 0));
  pen.fillStyle = left;
  pen.fillRect(0, 0, width * 0.32, height);
}

/** Walls, roof and floor, pixel by pixel, lit by every flame from its own side. */
function* rock(
  stage: Stage,
  mouth: Mouth,
  lights: readonly Flame[],
  vault: boolean,
  cave: boolean,
  unit: number,
): Steps {
  const { pen, width, height, noise, density, details } = stage;
  const fine = Math.min(1.5, density);
  const columns = Math.ceil(width * fine);
  const rows = Math.ceil(height * fine);
  const canvas = stage.makeCanvas(columns, rows);
  const own = penOf(canvas);
  const image = own.createImageData(columns, rows);
  const data = image.data;
  const cold = details.cold;
  const color: Rgb = cold ? [142, 156, 176] : vault ? [152, 142, 134] : cave ? [124, 118, 122] : [140, 116, 104];
  const vein: Rgb = cold ? [196, 214, 232] : vault ? [128, 122, 116] : cave ? [100, 112, 124] : [176, 132, 96];
  const above = new Float32Array(columns);
  const roofLine = new Float32Array(columns);
  const floorLine = new Float32Array(columns);
  for (let c = 0; c < columns; c += 1) {
    const x = c / fine / unit;
    const near = Math.exp(-(((x * unit - mouth.x) / (190 * unit)) ** 2));
    roofLine[c] =
      height * ((vault ? 0.24 : 0.2) + (vault ? 0 : (noise.soft(x * 0.012 + 4, 2, 4) - 0.5) * 0.3) - near * 0.05);
    floorLine[c] = height * (0.79 + (vault ? 0 : (noise.soft(x * 0.02 + 40, 7, 3) - 0.5) * 0.06));
  }
  const course = 15 * unit;
  const relief = (x: number, y: number): number => {
    const u = x / unit;
    const v = y / unit;
    if (vault) {
      const row = Math.floor(y / course);
      const along = x / (course * 2.1) + (row % 2) * 0.5 + noise.at(row * 3.3, 5) * 0.6;
      const joint = Math.min(
        y / course - row,
        1 - (y / course - row),
        (along - Math.floor(along)) * 2.1,
        (1 - (along - Math.floor(along))) * 2.1,
      );
      return (
        smooth(0, 0.09, joint) * 2.6 +
        noise.at(Math.floor(along) * 7.7 + row * 13.1, row) * 1.6 +
        noise.soft(u * 0.11, v * 0.11, 3) * 2.6
      );
    }
    // Beds of rock, tilted a little, cracked into blocks.
    const bed = v + u * 0.1 + noise.soft(u * 0.02, v * 0.03, 2) * 34;
    return noise.ridged(u * 0.021 + 3, bed * 0.052, 5) * 15 + noise.soft(u * 0.12, bed * 0.3, 2) * 3.4;
  };
  const deepRow = Math.floor((mouth.top - 4 * unit) * fine);
  const [leftEdge, rightEdge] = [mouth.x - mouth.half * 1.12, mouth.x + mouth.half * 1.12];
  const gallery = (x: number, y: number, n: number, at: number): void => {
    // Down the gallery: which wall, how far in, and where along that wall.
    const z = Math.min(30, 1 / Math.max(n, 0.02));
    const px = (x - mouth.farX) * z;
    const py = (y - mouth.farY) * z;
    const ground = py > (mouth.foot - mouth.farY) * 0.97;
    const along = ground ? px : py;
    const wall = ground ? 0 : x < mouth.farX ? 20 : 40;
    const grit = (a: number) =>
      vault && !ground
        ? smooth(0, 0.16, Math.min((a * 5) % 1, 1 - ((a * 5) % 1))) * 0.35 + noise.at(a * 9 + wall, along * 0.12) * 0.5
        : noise.ridged(a * 2.6 + wall, (along / unit) * 0.045 + 9, z < 4 ? 4 : 2);
    const still = ground && details.flooded ? 0.12 : ground ? 0.5 : 1;
    const texture = lerp(0.5, grit(z), still);
    const facing = clamp(0.74 + (lerp(0.5, grit(z + 0.05), still) - texture) * 1.9, 0.12, 1.5);
    let warm = 0.05 + smooth(5, 15, z) * 1.05;
    for (const [lamp, strength] of INNER_LAMPS)
      warm += (strength * 0.62) / (1 + ((z - lamp) / (0.24 * lamp)) ** 2 * 2.1);
    const body = (0.5 + texture * 0.75) * facing * (ground ? 1.15 : py < (mouth.top - mouth.farY) * 0.75 ? 0.6 : 0.95);
    const lifted = warm * body;
    // The far end glows in its own dusty air.
    const air = smooth(3, 14, z) * 0.55;
    data[at] = lerp(16 + color[0] * 1.65 * lifted, 255, air);
    data[at + 1] = lerp(11 + color[1] * 1.12 * lifted, 176, air);
    data[at + 2] = lerp(18 + color[2] * 0.62 * lifted, 96, air);
    data[at + 3] = 255;
  };
  const reach = lights.map((light) => 1 / (light.reach * light.reach));
  for (let r = 0; r < rows; r += 1) {
    const y = r / fine;
    let beforeH = relief(-1 / fine, y);
    for (let c = 0; c < columns; c += 1) {
      const x = c / fine;
      const roof = roofLine[c]!;
      const floor = floorLine[c]!;
      const h = relief(x, y);
      if (r > deepRow && x > leftEdge && x < rightEdge) {
        const rough = mouth.shape === "rough" ? 0.34 : 0.07;
        const n = nearness(mouth, x, y) * (1 + (noise.soft(x * 0.05, y * 0.05, 3) - 0.5) * rough);
        if (n < 1) {
          beforeH = h;
          above[c] = h;
          gallery(x, y, n, (r * columns + c) * 4);
          continue;
        }
      }
      const dx = (h - beforeH) * fine;
      const dy = r === 0 ? 0 : (h - above[c]!) * fine;
      beforeH = h;
      above[c] = h;
      const onFloor = smooth(floor - 3, floor + 3, y);
      const onRoof = 1 - smooth(roof - 4, roof + 5, y);
      // The floor is a level sheet seen flat; the roof hangs towards the viewer.
      const bump = 1 - onFloor * 0.5;
      const nx = -dx * 0.75 * bump;
      const ny = -dy * 0.75 * bump - onFloor * 1.7 + onRoof * 1.2;
      const long = 1 / Math.sqrt(1 + nx * nx + ny * ny);
      let lr = 25;
      let lg = 21;
      let lb = 36;
      for (let i = 0; i < lights.length; i += 1) {
        const light = lights[i]!;
        const ax = light.x - x;
        if (ax > light.reach * 2.4 || ax < -light.reach * 2.4) continue;
        const ay = (light.y - y) * (1 + onFloor * 0.4);
        const square = ax * ax + ay * ay;
        const lift = 34 * unit;
        const facing = (nx * ax + ny * ay + lift) * long;
        if (facing <= 0) continue;
        const force =
          ((facing / Math.sqrt(square + lift * lift)) * light.strength * 1.5) / (1 + square * reach[i]! * 9);
        const fade = 1 - smooth(1.2, 2.4, Math.abs(ax) / light.reach);
        lr += light.color[0] * force * fade;
        lg += light.color[1] * force * fade;
        lb += light.color[2] * force * fade;
      }
      const tone = clamp(h / (vault ? 8 : 16));
      const dim = (0.62 + tone * 0.62) * (1 - onRoof * 0.62) * lerp(1, 0.7, smooth(6, 0, Math.abs(y - floor)));
      const seam = smooth(0.55, 0.75, noise.at(x * 0.02 + 9, (y + x * 0.1) * 0.06)) * 0.55;
      const i = (r * columns + c) * 4;
      data[i] = (lerp(color[0], vein[0], seam) / 255) * dim * lr;
      data[i + 1] = (lerp(color[1], vein[1], seam) / 255) * dim * lg;
      data[i + 2] = (lerp(color[2], vein[2], seam) / 255) * dim * lb;
      data[i + 3] = 255;
    }
    if (r % 12 === 11) yield;
  }
  own.putImageData(image, 0, 0);
  pen.drawImage(canvas, 0, 0, width, height);
}

/** What stands in the gallery: timber frames or stone ribs that shrink with the distance, and lamps between them. */
function passage(stage: Stage, mouth: Mouth, unit: number): void {
  const { pen, random, details } = stage;
  const { farX, farY } = mouth;
  const lampAt = (far: number) =>
    INNER_LAMPS.reduce((sum, [lamp, strength]) => {
      const off = (lamp - far) / far;
      // Lamps behind a frame show its outline, those before it light its face.
      return sum + (off < 0 ? strength * 0.75 : strength * 0.12) / (1 + (off * 4) ** 2);
    }, 0);
  for (let i = SETS.length - 1; i >= 0; i -= 1) {
    const far = SETS[i]!;
    const thick = (9.5 * unit) / far;
    const shine = clamp(0.1 + lampAt(far) * 0.7 + (far - 1) * 0.06);
    const wood = mix(DARK, mouth.shape === "arch" ? [214, 172, 134] : [198, 124, 74], shine);
    const [left, top] = inward(mouth, mouth.x - mouth.half * 0.98, mouth.top + 5 * unit, far);
    const [right, foot] = inward(mouth, mouth.x + mouth.half * 0.98, mouth.foot, far);
    if (mouth.shape === "timber") {
      const sway = (random() - 0.5) * thick * 0.5;
      // Behind its front every timber shows a side that takes the light from further in.
      const inner = mix(wood, [255, 176, 100], clamp(0.2 + far * 0.05) * 0.8);
      pen.fillStyle = css(inner);
      pen.fillRect(left + thick * 0.8, top, thick * 0.42, foot - top);
      pen.fillRect(right - thick * 1.2, top, thick * 0.42, foot - top);
      pen.fillRect(left, top + thick * 0.8, right - left, thick * 0.32);
      for (const [x, tilt] of [
        [left, 0.35],
        [right - thick, -0.35],
      ] as const) {
        const face = pen.createLinearGradient(x, 0, x + thick, 0);
        face.addColorStop(tilt > 0 ? 0 : 1, css(mix(wood, DARK, 0.45)));
        face.addColorStop(tilt > 0 ? 1 : 0, css(wood));
        pen.fillStyle = face;
        pen.beginPath();
        pen.moveTo(x + thick * tilt + sway, top);
        pen.lineTo(x + thick * (1 + tilt) + sway, top);
        pen.lineTo(x + thick, foot);
        pen.lineTo(x, foot);
        pen.fill();
      }
      const cap = pen.createLinearGradient(0, top - thick * 0.3, 0, top + thick * 0.8);
      cap.addColorStop(0, css(mix(wood, DARK, 0.4)));
      cap.addColorStop(1, css(wood));
      pen.fillStyle = cap;
      pen.beginPath();
      pen.moveTo(left - thick * 0.7, top - thick * 0.3 + sway * 0.6);
      pen.lineTo(right + thick * 0.7, top - thick * 0.3 - sway * 0.6);
      pen.lineTo(right + thick * 0.7, top + thick * 0.8 - sway * 0.6);
      pen.lineTo(left - thick * 0.7, top + thick * 0.8 + sway * 0.6);
      pen.fill();
      puff(pen, left + thick / 2, foot, thick * 1.8, DARK, 0.55, 0.25);
      puff(pen, right - thick / 2, foot, thick * 1.8, DARK, 0.55, 0.25);
    } else if (mouth.shape === "arch") {
      const spring = lerp(farY, inward(mouth, 0, mouth.top, far)[1], 0.3);
      const crown = inward(mouth, 0, mouth.top, far)[1];
      for (const [wide, tone] of [
        [1.15, mix(wood, DARK, 0.5)],
        [0.7, wood],
      ] as const) {
        pen.strokeStyle = css(tone);
        pen.lineWidth = thick * wide;
        pen.beginPath();
        pen.moveTo(left + thick * 0.4, foot);
        pen.lineTo(left + thick * 0.4, spring);
        pen.bezierCurveTo(
          left + thick * 0.5,
          lerp(spring, crown, 1.18),
          right - thick * 0.5,
          lerp(spring, crown, 1.18),
          right - thick * 0.4,
          spring,
        );
        pen.lineTo(right - thick * 0.4, foot);
        pen.stroke();
      }
    }
    // A lamp hangs from every second frame, first on one side, then on the other.
    const lamp = INNER_LAMPS.findIndex(([at]) => at < far && at > (SETS[i - 1] ?? 0));
    if (lamp >= 0 && lamp < 3) {
      const [at, strength] = INNER_LAMPS[lamp]!;
      const [x, y] = inward(
        mouth,
        mouth.x + (lamp % 2 ? -0.62 : 0.6) * mouth.half,
        lerp(mouth.top, mouth.farY, mouth.shape === "arch" ? 0.52 : 0.4),
        at,
      );
      lantern(pen, x, y, (8 * unit) / at, y - (15 * unit) / at);
      glow(pen, x, y, (60 * unit) / at, LAMP, 0.4 + strength * 0.2);
      glow(pen, x, y, (17 * unit) / at, [255, 220, 160], 0.6);
    }
  }
  glow(pen, farX, farY, 74 * unit, [255, 150, 70], 0.6);
  glow(pen, farX, farY, 18 * unit, [255, 214, 140], details.flooded ? 0.7 : 0.85);
  // Light that spills from the opening over the floor in front.
  glow(pen, mouth.x, mouth.foot + 4 * unit, 120 * unit, [255, 150, 74], 0.34, 0.15);
}

/** Pit props along the walls: posts and caps, wedged against the roof, no two quite alike. */
function props(stage: Stage, mouth: Mouth, flames: readonly Flame[], unit: number): void {
  const { width, height, random } = stage;
  for (const way of [-1, 1]) {
    let last = mouth.x + way * (mouth.half + 9 * unit);
    let first = true;
    while (last > -90 * unit && last < width + 90 * unit) {
      const next = last + way * (first ? 0 : 96 + random() * 46) * unit;
      const top = height * (0.225 + random() * 0.03);
      if (!first) {
        const [a, b] = way > 0 ? [last, next] : [next, last];
        bar(stage, a - 10 * unit, top - 8 * unit, b - a + 20 * unit, (8.5 + random() * 2) * unit, flames);
      }
      log(
        stage,
        next + (random() - 0.5) * 5 * unit,
        top,
        height * (0.84 + random() * 0.03),
        (7.6 + random() * 2) * unit,
        flames,
      );
      last = next;
      first = false;
    }
  }
  bar(stage, mouth.x - mouth.half - 22 * unit, height * 0.2, mouth.half * 2 + 44 * unit, 11 * unit, flames);
}

/** Lamplight that falls on something standing in front of the wall. */
const glowAt = (stage: Stage, x: number, flames: readonly Flame[]): number =>
  clamp(
    flames.reduce(
      (sum, flame) => sum + flame.strength / (1 + ((x - flame.x) / (flame.reach * 0.36)) ** 2),
      0.16 + 0.35 * Math.exp(-(((x - stage.middle) / (110 * (stage.height / 214))) ** 2)),
    ) * 0.86,
  );

function log(stage: Stage, x: number, top: number, foot: number, wide: number, flames: readonly Flame[]): void {
  const { pen, random } = stage;
  const bright = glowAt(stage, x, flames);
  const fill = pen.createLinearGradient(x - wide / 2, 0, x + wide / 2, 0);
  const wood = mix(DARK, [178, 118, 78], bright);
  const lamp = flames.reduce<Flame | null>(
    (best, flame) => (best && Math.abs(best.x - x) < Math.abs(flame.x - x) ? best : flame),
    null,
  );
  const sides = (lamp?.x ?? 0) < x ? [0.95, 0.35] : [0.35, 0.95];
  fill.addColorStop(0, css(mix(DARK, wood, sides[0]!)));
  fill.addColorStop(0.5, css(wood));
  fill.addColorStop(1, css(mix(DARK, wood, sides[1]!)));
  pen.fillStyle = fill;
  pen.beginPath();
  pen.moveTo(x - wide * 0.46, top);
  pen.lineTo(x + wide * 0.46, top);
  pen.lineTo(x + wide * 0.56, foot);
  pen.lineTo(x - wide * 0.56, foot);
  pen.fill();
  pen.strokeStyle = css(DARK, 0.4);
  pen.lineWidth = 0.6;
  for (let i = 0; i < 3; i += 1) {
    const at = x + (random() - 0.5) * wide * 0.7;
    pen.beginPath();
    pen.moveTo(at, top);
    pen.quadraticCurveTo(at + 1.4, (top + foot) / 2, at - 0.6, foot);
    pen.stroke();
  }
  puff(pen, x, foot, wide * 1.5, DARK, 0.6, 0.22);
}

function bar(stage: Stage, x: number, y: number, wide: number, tall: number, flames: readonly Flame[]): void {
  const { pen } = stage;
  const parts = 10;
  const fill = pen.createLinearGradient(x, 0, x + wide, 0);
  for (let i = 0; i <= parts; i += 1)
    fill.addColorStop(i / parts, css(mix(DARK, [164, 108, 72], glowAt(stage, x + (wide * i) / parts, flames) * 0.8)));
  pen.fillStyle = fill;
  pen.fillRect(x, y, wide, tall);
  pen.fillStyle = css(DARK, 0.55);
  pen.fillRect(x, y, wide, tall * 0.25);
  pen.fillRect(x, y + tall - 0.8, wide, 1.6);
}

/** Rails come out of the gallery straight towards the viewer. */
function rails(stage: Stage, mouth: Mouth, unit: number): void {
  const { pen, height } = stage;
  const out = (mouth.foot - mouth.farY) / (height + 6 - mouth.farY);
  const across = (side: number, far: number): [number, number] =>
    inward(mouth, mouth.x + (side * 0.2 + 0.1) * mouth.half, mouth.foot, far);
  for (let far = 12; far > out; far /= 1.07) {
    const [ax, y] = across(-1.6, far);
    const [bx] = across(1.6, far);
    pen.strokeStyle = css(mix(DARK, [128, 82, 54], clamp(0.35 + far * 0.1)));
    pen.lineWidth = Math.min(4, 3.4 / far) * unit;
    pen.beginPath();
    pen.moveTo(ax, y);
    pen.lineTo(bx, y);
    pen.stroke();
  }
  for (const side of [-1, 1]) {
    const [ax, ay] = across(side, 14);
    const [bx, by] = across(side, out);
    for (const [color, wide, push] of [
      [[24, 18, 24], 3.6, 1.2],
      [[255, 196, 128], 1.5, 0],
    ] as const) {
      const fill = pen.createLinearGradient(0, ay, 0, by);
      fill.addColorStop(0, css(color as Rgb, 0.95));
      fill.addColorStop(0.45, css(color as Rgb, 0.85));
      fill.addColorStop(1, css(mix(color as Rgb, DARK, 0.45), 0.8));
      pen.fillStyle = fill;
      pen.beginPath();
      pen.moveTo(ax, ay);
      pen.lineTo(bx - (wide * unit) / 2, by + push);
      pen.lineTo(bx + (wide * unit) / 2, by + push);
      pen.fill();
    }
  }
}

/** A tub of ore, pushed aside beside the opening. */
function cart(stage: Stage, mouth: Mouth, unit: number): void {
  const { pen, random, height } = stage;
  const x = mouth.x + mouth.half + 46 * unit;
  const foot = height * 0.865;
  const wide = 25 * unit;
  const tall = 19 * unit;
  puff(pen, x, foot + 2 * unit, wide * 1.5, DARK, 0.75, 0.2);
  for (let i = 0; i < 16; i += 1) {
    const k = random() * 2 - 1;
    pen.fillStyle = css(mix([64, 44, 40], [206, 136, 86], random() * 0.8 * (0.5 - k * 0.5)));
    pen.beginPath();
    pen.arc(
      x + k * wide * 0.8,
      foot - tall - 5 * unit - (1 - k * k) * 6 * unit * random(),
      (3 + random() * 3) * unit,
      0,
      7,
    );
    pen.fill();
  }
  const body = pen.createLinearGradient(x - wide, 0, x + wide, 0);
  body.addColorStop(0, "#b8764a");
  body.addColorStop(0.35, "#7a4c36");
  body.addColorStop(1, "#33211f");
  pen.fillStyle = body;
  pen.beginPath();
  pen.moveTo(x - wide, foot - tall - 5 * unit);
  pen.lineTo(x + wide, foot - tall - 5 * unit);
  pen.lineTo(x + wide * 0.76, foot - 5 * unit);
  pen.lineTo(x - wide * 0.76, foot - 5 * unit);
  pen.fill();
  pen.fillStyle = css([24, 16, 20], 0.75);
  for (const k of [-0.55, 0, 0.55]) pen.fillRect(x + k * wide - unit, foot - tall - 5 * unit, 2 * unit, tall);
  pen.fillStyle = "#d99a62";
  pen.fillRect(x - wide * 1.04, foot - tall - 6.4 * unit, wide * 2.08, 2.2 * unit);
  for (const k of [-0.46, 0.46]) {
    pen.fillStyle = "#17100f";
    pen.beginPath();
    pen.arc(x + k * wide, foot - 2.4 * unit, 5 * unit, 0, 7);
    pen.fill();
    pen.strokeStyle = "#a8714a";
    pen.lineWidth = 1.1 * unit;
    pen.stroke();
  }
}

/** Round arches on short columns, with a niche in every bay. */
function arches(stage: Stage, mouth: Mouth, flames: readonly Flame[], unit: number): void {
  const { pen, width, height } = stage;
  const gap = 104 * unit;
  const foot = height * 0.82;
  const spring = height * 0.45;
  for (let i = -9; i <= 9; i += 1) {
    if (i === 0) continue;
    const x = mouth.x + i * gap + Math.sign(i) * 34 * unit;
    if (x < -gap || x > width + gap) continue;
    const bright = glowAt(stage, x, flames);
    // Rib from column to column.
    for (const [color, wide] of [
      [mix(DARK, [150, 128, 112], bright * 0.6), 11],
      [mix(DARK, [206, 168, 134], bright), 5],
    ] as const) {
      pen.strokeStyle = css(color);
      pen.lineWidth = wide * unit;
      pen.beginPath();
      pen.moveTo(x - gap / 2, spring);
      pen.bezierCurveTo(x - gap * 0.46, height * 0.2, x + gap * 0.46, height * 0.2, x + gap / 2, spring);
      pen.stroke();
    }
  }
  for (let i = -9; i <= 9; i += 1) {
    const x = mouth.x + (i + 0.5) * gap + (i >= 0 ? 34 : -34) * unit;
    if (x < -20 || x > width + 20) continue;
    const bright = glowAt(stage, x, flames);
    const stone = mix(DARK, [204, 172, 142], bright);
    const wide = 6.4 * unit;
    const fill = pen.createLinearGradient(x - wide, 0, x + wide, 0);
    fill.addColorStop(0, css(mix(DARK, stone, x > mouth.x ? 0.95 : 0.35)));
    fill.addColorStop(0.5, css(mix(DARK, stone, 0.85)));
    fill.addColorStop(1, css(mix(DARK, stone, x > mouth.x ? 0.35 : 0.95)));
    pen.fillStyle = fill;
    pen.fillRect(x - wide * 0.75, spring, wide * 1.5, foot - spring);
    pen.fillRect(x - wide * 1.35, spring - 7 * unit, wide * 2.7, 8 * unit);
    pen.fillRect(x - wide * 1.3, foot - 6 * unit, wide * 2.6, 8 * unit);
    pen.fillStyle = css(DARK, 0.45);
    pen.fillRect(x - wide * 1.3, spring + 1 * unit, wide * 2.6, 1.6 * unit);
    puff(pen, x, foot + 2 * unit, wide * 2.4, DARK, 0.6, 0.2);
  }
}

function candle(stage: Stage, x: number, foot: number, unit: number): void {
  const { pen } = stage;
  pen.fillStyle = css([58, 44, 42]);
  pen.fillRect(x - 8 * unit, foot, 16 * unit, 2.4 * unit);
  for (const [dx, tall] of [
    [-4.4, 5],
    [0, 8],
    [4.2, 6],
  ] as const) {
    pen.fillStyle = css([240, 216, 172]);
    pen.fillRect(x + (dx - 1.2) * unit, foot - tall * unit, 2.4 * unit, tall * unit);
    pen.fillStyle = "#fff2c8";
    pen.beginPath();
    pen.ellipse(x + dx * unit, foot - (tall + 2.4) * unit, 1 * unit, 2.4 * unit, 0, 0, 7);
    pen.fill();
  }
}

/** Stone that has dripped for ages: curtains and spikes that grow out of the roof, stumps that meet them from below. */
function stalactites(stage: Stage, mouth: Mouth, unit: number): void {
  const { pen, width, height, random, noise, middle } = stage;
  const spikes: { x: number; up: boolean; size: number; near: number }[] = [];
  for (let i = 0; i < width / 5; i += 1) {
    const x = random() * width;
    // They hang in groups, longest in the middle of each.
    const group = noise.soft(x * 0.012 + 3, 8, 2);
    if (group < 0.47) continue;
    const up = random() < 0.22;
    const near = random();
    const size = (10 + (group - 0.47) * 190 * random() + near ** 4 * 30) * unit * (up ? 0.62 : 1);
    if (Math.abs(x - middle) < mouth.half * 1.1 && (up || size > 26 * unit)) continue;
    spikes.push({ x, up, size, near });
  }
  for (const { x, up, size, near } of spikes.sort((a, b) => a.near - b.near)) {
    const wide = size * (0.1 + random() * 0.07) + 1.6 * unit;
    const from = up ? height * (0.8 + near * 0.13) : height * (0.13 - near * 0.1);
    const bright = Math.exp(-Math.abs(x - middle) / (210 * unit)) * (1 - near * 0.65);
    const side = x > middle ? -1 : 1;
    const tip = from + (up ? -size : size);
    const lightTone = mix([30, 25, 34], [206, 136, 88], bright * 0.8);
    const fill = pen.createLinearGradient(x - wide, 0, x + wide, 0);
    fill.addColorStop(side < 0 ? 0 : 1, css(lightTone));
    fill.addColorStop(0.55, css(mix(DARK, lightTone, 0.45)));
    fill.addColorStop(side < 0 ? 1 : 0, css(mix(DARK, lightTone, 0.12)));
    pen.fillStyle = fill;
    pen.beginPath();
    // A wide root that runs into the rock, then a long, slightly knotted spike.
    pen.moveTo(x - wide * 1.8, from - (up ? -4 : 4) * unit);
    pen.bezierCurveTo(
      x - wide * 0.9,
      from,
      x - wide * 0.75,
      lerp(from, tip, 0.35),
      x - wide * 0.34,
      lerp(from, tip, 0.55),
    );
    pen.quadraticCurveTo(x - wide * 0.16, lerp(from, tip, 0.85), x, tip);
    pen.quadraticCurveTo(x + wide * 0.2, lerp(from, tip, 0.8), x + wide * 0.4, lerp(from, tip, 0.5));
    pen.bezierCurveTo(
      x + wide * 0.8,
      lerp(from, tip, 0.3),
      x + wide * 0.9,
      from,
      x + wide * 1.8,
      from - (up ? -4 : 4) * unit,
    );
    pen.fill();
  }
}

/** Water on the floor gives back the lights above it. */
function pools(stage: Stage, y: number, share: number, unit: number): void {
  const { pen, width, height, density, random, noise } = stage;
  pen.save();
  pen.beginPath();
  if (share >= 1) {
    pen.moveTo(0, height);
    for (let x = 0; x <= width; x += 8) pen.lineTo(x, y + 5 * unit + (noise.soft(x * 0.02, 3, 3) - 0.5) * 9 * unit);
    pen.lineTo(width, height);
  } else
    for (let i = 0; i < 7; i += 1) {
      const x = random() * width;
      const wide = (24 + random() * 62) * unit;
      const at = y + random() * (height - y) * 0.75;
      pen.moveTo(x + wide, at);
      pen.ellipse(x, at, wide, wide * 0.07 + 1.4, 0, 0, 7);
    }
  pen.closePath();
  pen.clip();
  const deep = Math.min(y, (height - y) * 2.6);
  const line = y + 5 * unit;
  pen.fillStyle = css([10, 12, 22], share >= 1 ? 1 : 0.4);
  pen.fillRect(0, y - 6, width, height - y + 6);
  pen.globalAlpha = 0.72;
  // Strips, each pushed a little aside, make the surface tremble.
  const strips = Math.ceil((height - line) / 1.5);
  for (let i = 0; i < strips; i += 1) {
    const at = line + i * 1.5;
    const from = line - ((i + 1) / strips) * deep;
    const push = (noise.at(i * 0.9, 4) - 0.5) * (2 + i * 0.35);
    pen.drawImage(
      pen.canvas,
      0,
      Math.max(0, from) * density,
      width * density,
      (deep / strips) * density,
      push,
      at,
      width,
      1.7,
    );
  }
  pen.globalAlpha = 1;
  pen.restore();
}

function near(stage: Stage, unit: number): void {
  const { pen, width, height, noise } = stage;
  for (const up of [true, false]) {
    pen.fillStyle = css([9, 7, 14]);
    pen.beginPath();
    pen.moveTo(0, up ? 0 : height);
    for (let x = 0; x <= width; x += 4) {
      const edge = Math.abs(x / width - 0.55) * 2;
      const rough = noise.soft((x / unit) * 0.02 + (up ? 0 : 60), 12, 5);
      const reach = (up ? 0.02 + edge ** 3 * 0.12 : edge ** 4 * 0.16 - 0.03) + (rough - 0.45) * (up ? 0.2 : 0.16);
      pen.lineTo(x, up ? height * Math.max(0, reach) : height * (1 - Math.max(0, reach)));
    }
    pen.lineTo(width, up ? 0 : height);
    pen.fill();
  }
}
