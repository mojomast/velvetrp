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

/** The mouth of the way that leads on, in the middle of the picture. */
interface Mouth {
  x: number;
  half: number;
  top: number;
  foot: number;
}

export function* underground(stage: Stage): Steps {
  const { pen, width, height, details, random, middle, hour } = stage;
  const unit = height / 214;
  const vault = details.vault;
  const cave = details.cave && !vault;
  const mouth: Mouth = { x: middle, half: (vault ? 40 : 46) * unit, top: height * 0.37, foot: height * 0.79 };

  // Lamps on the walls, and daylight that falls through a gap in the roof.
  const day = stage.moon ? 0.35 : lerp(0.45, 1, clamp(hour.sunHeight * 1.6));
  const fall = middle - (width < 700 ? 150 : 292) * unit;
  const sky = mix(hour.light, hour.low, 0.35);
  const flames: Flame[] = [];
  const gap = 208 * unit;
  for (let i = -5; i <= 5; i += 1) {
    if (i === 0) continue;
    const x = middle + i * gap - Math.sign(i) * gap * 0.42;
    if (x < 30 || x > width - 14 || Math.abs(x - fall) < 70 * unit) continue;
    if (cave && Math.abs(i) !== 1) continue;
    flames.push({
      x,
      y: height * (vault ? 0.5 : 0.42),
      reach: 150 * unit,
      color: [255, 160, 84],
      strength: x < width * 0.3 ? 0.55 : 0.95,
    });
  }
  const lights: Flame[] = [
    ...flames,
    { x: middle, y: height * 0.62, reach: 175 * unit, color: [255, 150, 74], strength: cave ? 0.8 : 1.15 },
    { x: fall, y: height * 0.34, reach: 120 * unit, color: sky, strength: 0.75 * day },
    { x: fall - 14 * unit, y: height * 0.84, reach: 130 * unit, color: sky, strength: 0.8 * day },
  ];

  yield* rock(stage, mouth, lights, vault, cave, unit);
  passage(stage, mouth, vault, cave, unit);
  yield;
  if (vault) arches(stage, mouth, unit);
  else if (cave) stalactites(stage, unit);
  else props(stage, mouth, unit);
  if (!vault && !cave && !details.flooded) rails(stage, mouth, unit);
  yield;
  if (details.flooded) pools(stage, height * 0.8, 1, unit);
  else pools(stage, height * 0.84, 0.3, unit);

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
    glow(pen, flame.x, flame.y, 46 * unit, LAMP, 0.55);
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
  const reach = lights.map((light) => 1 / (light.reach * light.reach));
  for (let r = 0; r < rows; r += 1) {
    const y = r / fine;
    let beforeH = relief(-1 / fine, y);
    for (let c = 0; c < columns; c += 1) {
      const x = c / fine;
      const roof = roofLine[c]!;
      const floor = floorLine[c]!;
      const h = relief(x, y);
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
      let lr = 15;
      let lg = 13;
      let lb = 24;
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

/** The way on: frames or arches that grow smaller towards a far lamp. */
function passage(stage: Stage, mouth: Mouth, vault: boolean, cave: boolean, unit: number): void {
  const { pen, noise } = stage;
  const { x, half, top, foot } = mouth;
  const eye = lerp(top, foot, 0.56);
  const depth = 7;
  const outline = (k: number, rough: number) => {
    pen.beginPath();
    const w = half * k;
    const t = eye - (eye - top) * k;
    const f = eye + (foot - eye) * k;
    if (vault) {
      pen.moveTo(x - w, f);
      pen.lineTo(x - w, t + w * 0.75);
      pen.quadraticCurveTo(x - w * 0.95, t, x, t - w * 0.12);
      pen.quadraticCurveTo(x + w * 0.95, t, x + w, t + w * 0.75);
      pen.lineTo(x + w, f);
    } else {
      const parts = 26;
      for (let i = 0; i <= parts; i += 1) {
        const a = Math.PI * (1 + i / parts);
        const wobble = 1 + (noise.soft(i * 0.45 + k * 20, 3, 3) - 0.5) * rough;
        const px = x + Math.sign(Math.cos(a)) * Math.abs(Math.cos(a)) ** 0.5 * w * wobble;
        const py = f + Math.sin(a) * (f - t) * wobble;
        if (i) pen.lineTo(px, py);
        else pen.moveTo(px, py);
      }
    }
    pen.closePath();
  };
  for (let i = 0; i <= depth; i += 1) {
    const k = 0.78 ** i * (i ? 1 : 1.03);
    const near = 1 - i / depth;
    outline(k, cave ? 0.42 : 0.24);
    // Walls catch more of the far lamp the deeper they lie.
    pen.fillStyle = css(mix([26, 17, 20], [172, 92, 50], (1 - near) ** 1.4 * 0.9));
    pen.fill();
    if (i > 0 && i < depth && !cave && !vault) {
      const w = half * k * 0.9;
      const t = eye - (eye - top) * k * 0.86;
      const f = eye + (foot - eye) * k;
      const thick = 6.4 * unit * k;
      pen.fillStyle = css(mix([74, 48, 38], [196, 118, 68], (1 - near) * 0.8));
      pen.fillRect(x - w, t, thick, f - t);
      pen.fillRect(x + w - thick, t, thick, f - t);
      pen.fillRect(x - w - thick * 0.6, t - thick, (w + thick * 0.6) * 2, thick);
      pen.fillStyle = css([255, 196, 120], 0.35 + (1 - near) * 0.3);
      pen.fillRect(x - w + thick - 0.8, t, 0.8, f - t);
      pen.fillRect(x + w - thick, t, 0.8, f - t);
      pen.fillRect(x - w + thick, t - 0.8, (w - thick) * 2, 0.8);
    } else if (i > 0 && vault) {
      pen.strokeStyle = css(mix([84, 66, 60], [226, 160, 100], (1 - near) * 0.85));
      pen.lineWidth = 3.6 * unit * k;
      outline(k * 0.95, 0);
      pen.stroke();
    }
  }
  glow(pen, x, eye + 3 * unit, 62 * unit, [255, 150, 70], 0.85);
  glow(pen, x, eye, 20 * unit, [255, 214, 140], 0.95);
  glow(pen, x, foot + 4 * unit, 90 * unit, [255, 150, 74], 0.42, 0.16);
}

/** Pit props along the gallery: two posts and a cap, wedged against the roof. */
function props(stage: Stage, mouth: Mouth, unit: number): void {
  const { width, height, random } = stage;
  const gap = 104 * unit;
  for (let i = -9; i <= 9; i += 1) {
    const x = mouth.x + i * gap + (i > 0 ? -1 : 1) * gap * 0.44 * (i ? 1 : 0);
    if (i === 0 || x < -20 || x > width + 20) continue;
    const top = height * (0.235 + random() * 0.02);
    const foot = height * (0.85 + random() * 0.02);
    log(stage, x + (random() - 0.5) * 4, top, foot, 8.4 * unit, mouth.x);
  }
  for (let x = mouth.x - gap * 9.44; x < width + gap; x += gap * 2)
    bar(stage, x - gap * 0.16, height * (0.215 + random() * 0.012), gap * 2.3, 10 * unit);
}

const glowAt = (stage: Stage, x: number, from: number): number => {
  // Every second bay carries a lamp; wood between lamps falls into the dark.
  const gap = 208 * (stage.height / 214);
  const phase = Math.abs((((Math.abs(x - from) + gap * 0.42) / gap) % 1) - 0.5) * 2;
  return clamp(0.24 + phase ** 1.6 * 0.76) * (0.55 + 0.45 * smooth(stage.width * 0.1, stage.width * 0.4, x));
};

function log(stage: Stage, x: number, top: number, foot: number, wide: number, from: number): void {
  const { pen, random } = stage;
  const bright = glowAt(stage, x, from);
  const fill = pen.createLinearGradient(x - wide / 2, 0, x + wide / 2, 0);
  const wood = mix(DARK, [178, 118, 78], bright);
  const sides = x > from ? [0.95, 0.35] : [0.35, 0.95];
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

function bar(stage: Stage, x: number, y: number, wide: number, tall: number): void {
  const { pen } = stage;
  const parts = 10;
  const fill = pen.createLinearGradient(x, 0, x + wide, 0);
  for (let i = 0; i <= parts; i += 1)
    fill.addColorStop(
      i / parts,
      css(mix(DARK, [164, 108, 72], glowAt(stage, x + (wide * i) / parts, stage.middle) * 0.8)),
    );
  pen.fillStyle = fill;
  pen.fillRect(x, y, wide, tall);
  pen.fillStyle = css(DARK, 0.55);
  pen.fillRect(x, y, wide, tall * 0.25);
  pen.fillRect(x, y + tall - 0.8, wide, 1.6);
}

/** Rails come out of the way on and bend along the gallery. */
function rails(stage: Stage, mouth: Mouth, unit: number): void {
  const { pen, height, width } = stage;
  const end = Math.min(width + 40, mouth.x + 470 * unit);
  const curve = (side: number, t: number): [number, number] => {
    const p0 = [mouth.x + side * 7 * unit, mouth.foot - 6 * unit] as const;
    const p1 = [mouth.x + side * 16 * unit + 8 * unit, height * 0.9 - side * 3 * unit] as const;
    const p2 = [mouth.x + 150 * unit, height * 0.915 - side * 5 * unit] as const;
    const p3 = [end, height * 0.93 - side * 6 * unit] as const;
    const s = 1 - t;
    return [0, 1].map((i) => s ** 3 * p0[i]! + 3 * s * s * t * p1[i]! + 3 * s * t * t * p2[i]! + t ** 3 * p3[i]!) as [
      number,
      number,
    ];
  };
  for (let i = 0; i <= 44; i += 1) {
    const t = (i / 44) ** 0.9;
    const a = curve(-1.7, t);
    const b = curve(1.7, t);
    pen.strokeStyle = css(mix(DARK, [120, 80, 56], 0.75 - t * 0.35));
    pen.lineWidth = 3 * unit;
    pen.beginPath();
    pen.moveTo(...a);
    pen.lineTo(...b);
    pen.stroke();
  }
  for (const side of [-1, 1])
    for (const [color, wide, lift] of [
      [[34, 26, 30], 2.4, 0.8],
      [[236, 184, 130], 1, -0.4],
    ] as const) {
      pen.strokeStyle = css(color as Rgb, 0.9);
      pen.lineWidth = wide * unit;
      pen.beginPath();
      for (let i = 0; i <= 40; i += 1) {
        const [x, y] = curve(side, i / 40);
        if (i) pen.lineTo(x, y + lift);
        else pen.moveTo(x, y + lift);
      }
      pen.stroke();
    }
}

/** Round arches on short columns, with a niche in every bay. */
function arches(stage: Stage, mouth: Mouth, unit: number): void {
  const { pen, width, height } = stage;
  const gap = 104 * unit;
  const foot = height * 0.82;
  const spring = height * 0.45;
  for (let i = -9; i <= 9; i += 1) {
    const x = mouth.x + i * gap;
    if (x < -gap || x > width + gap) continue;
    const bright = glowAt(stage, x + gap / 2, mouth.x);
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
    const x = mouth.x + (i + 0.5) * gap;
    if (x < -20 || x > width + 20) continue;
    const bright = glowAt(stage, x, mouth.x);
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

/** Stone that has dripped for ages, from above and from below. */
function stalactites(stage: Stage, unit: number): void {
  const { pen, width, height, random, noise, middle } = stage;
  for (let i = 0; i < width / 9; i += 1) {
    const x = random() * width;
    if (noise.soft(x * 0.02, 8, 2) < 0.46) continue;
    const up = random() < 0.3;
    const size = (9 + random() ** 2 * 52) * unit * (up ? 0.55 : 1);
    const wide = size * (0.14 + random() * 0.08);
    const from = up ? height * (0.8 + random() * 0.06) : height * (0.13 + random() * 0.07);
    if (Math.abs(x - middle) < 52 * unit && (up || size > 30 * unit)) continue;
    const bright = Math.exp(-Math.abs(x - middle) / (230 * unit));
    const side = x > middle ? -1 : 1;
    const tip = from + (up ? -size : size);
    const fill = pen.createLinearGradient(x - wide, 0, x + wide, 0);
    const lightTone = mix([44, 42, 58], [214, 150, 104], bright * 0.85);
    fill.addColorStop(side < 0 ? 0 : 1, css(lightTone));
    fill.addColorStop(side < 0 ? 1 : 0, css(mix(DARK, lightTone, 0.18)));
    pen.fillStyle = fill;
    pen.beginPath();
    pen.moveTo(x - wide, from);
    pen.quadraticCurveTo(x - wide * 0.3, lerp(from, tip, 0.4), x, tip);
    pen.quadraticCurveTo(x + wide * 0.3, lerp(from, tip, 0.4), x + wide, from);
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
  pen.fillStyle = css([10, 12, 22]);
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
