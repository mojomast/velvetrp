import { EMBER, LAMP, beam, glow, puff } from "./light";
import { clamp, css, lerp, mix, scale, type Rgb } from "./math";
import { conifer } from "./plants";
import { lantern, throwLight, type Lamp } from "./rooms";
import { skyCanvas } from "./sky";
import type { Pen, Stage, Steps } from "./stage";

const OAK: Rgb = [112, 80, 58];
const DEEP: Rgb = [30, 20, 22];

function panel(pen: Pen, x: number, y: number, wide: number, tall: number, color: Rgb, round = 0.12): void {
  const fill = pen.createLinearGradient(x, y, x, y + tall);
  fill.addColorStop(0, css(mix(color, [255, 226, 190], round)));
  fill.addColorStop(0.25, css(color));
  fill.addColorStop(1, css(mix(color, DEEP, 0.4)));
  pen.fillStyle = fill;
  pen.fillRect(x, y, wide, tall);
}

/** A beam or post of oak with its grain. */
function timber(stage: Stage, x: number, y: number, wide: number, tall: number, color: Rgb = OAK): void {
  const { pen, random } = stage;
  const upright = tall > wide;
  const fill = upright ? pen.createLinearGradient(x, 0, x + wide, 0) : pen.createLinearGradient(0, y, 0, y + tall);
  fill.addColorStop(0, css(mix(color, [255, 220, 176], 0.18)));
  fill.addColorStop(0.3, css(color));
  fill.addColorStop(1, css(mix(color, DEEP, 0.55)));
  pen.fillStyle = fill;
  pen.fillRect(x, y, wide, tall);
  pen.strokeStyle = css(DEEP, 0.28);
  pen.lineWidth = 0.5;
  for (let i = 0; i < 4; i += 1) {
    const at = random();
    pen.beginPath();
    if (upright) {
      pen.moveTo(x + wide * at, y);
      pen.bezierCurveTo(
        x + wide * (at + 0.1),
        y + tall * 0.3,
        x + wide * (at - 0.1),
        y + tall * 0.7,
        x + wide * at,
        y + tall,
      );
    } else {
      pen.moveTo(x, y + tall * at);
      pen.bezierCurveTo(
        x + wide * 0.3,
        y + tall * (at + 0.1),
        x + wide * 0.7,
        y + tall * (at - 0.1),
        x + wide,
        y + tall * at,
      );
    }
    pen.stroke();
  }
}

/** Rough stones in courses, no two alike. */
function masonry(stage: Stage, x: number, y: number, wide: number, tall: number, size: number, color: Rgb): void {
  const { pen, random } = stage;
  pen.fillStyle = css(mix(color, DEEP, 0.55));
  pen.fillRect(x, y, wide, tall);
  for (let row = 0; row * size < tall; row += 1) {
    let at = -random() * size;
    while (at < wide) {
      const long = size * (1.1 + random() * 1.2);
      const x0 = Math.max(0, at) + 0.5;
      const x1 = Math.min(wide, at + long) - 0.5;
      const y1 = Math.min(tall, (row + 1) * size) - 0.5;
      if (x1 > x0) {
        const tone = mix(color, random() < 0.5 ? [232, 208, 182] : [58, 46, 56], random() * 0.28);
        pen.fillStyle = css(tone);
        pen.beginPath();
        pen.roundRect(x + x0, y + row * size + 0.5, x1 - x0, Math.max(0.2, y1 - row * size - 0.5), size * 0.16);
        pen.fill();
        pen.fillStyle = css([255, 236, 208], 0.13);
        pen.fillRect(x + x0 + 0.6, y + row * size + 0.7, x1 - x0 - 1.2, 0.7);
      }
      at += long;
    }
  }
}

function barrel(stage: Stage, x: number, foot: number, size: number): void {
  const { pen } = stage;
  const wide = size * 0.38;
  const fill = pen.createLinearGradient(x - wide, 0, x + wide, 0);
  fill.addColorStop(0, css([82, 56, 42]));
  fill.addColorStop(0.35, css([156, 112, 76]));
  fill.addColorStop(1, css([62, 42, 36]));
  pen.fillStyle = fill;
  pen.beginPath();
  pen.moveTo(x - wide * 0.8, foot);
  pen.quadraticCurveTo(x - wide * 1.18, foot - size / 2, x - wide * 0.8, foot - size);
  pen.lineTo(x + wide * 0.8, foot - size);
  pen.quadraticCurveTo(x + wide * 1.18, foot - size / 2, x + wide * 0.8, foot);
  pen.fill();
  pen.strokeStyle = css([44, 36, 40], 0.9);
  pen.lineWidth = size * 0.05;
  for (const k of [0.16, 0.36, 0.66, 0.86]) {
    const half = wide * (0.8 + 0.2 * Math.sin(k * Math.PI));
    pen.beginPath();
    pen.moveTo(x - half, foot - size * k);
    pen.lineTo(x + half, foot - size * k);
    pen.stroke();
  }
  pen.fillStyle = css([134, 98, 70]);
  pen.beginPath();
  pen.ellipse(x, foot - size, wide * 0.8, size * 0.07, 0, 0, 7);
  pen.fill();
}

/** Shelves of books, or of jars and bowls. */
function shelves(stage: Stage, x: number, y: number, wide: number, tall: number, books: boolean): void {
  const { pen, random } = stage;
  pen.fillStyle = css([44, 30, 28]);
  pen.fillRect(x, y, wide, tall);
  const rows = books ? 4 : 3;
  const one = tall / rows;
  for (let row = 0; row < rows; row += 1) {
    const foot = y + (row + 1) * one - 2;
    for (let at = x + 3; at < x + wide - 4;) {
      if (books) {
        const thick = 1.6 + random() * 2.6;
        const high = one * (0.6 + random() * 0.24);
        const tone = (
          [
            [146, 62, 50],
            [70, 94, 98],
            [158, 124, 70],
            [92, 74, 58],
            [96, 104, 72],
            [112, 60, 76],
          ] as const
        )[Math.floor(random() * 6)]!;
        if (random() < 0.93) {
          pen.fillStyle = css(mix(tone, [30, 20, 24], random() * 0.3));
          pen.fillRect(at, foot - high, thick, high);
          pen.fillStyle = css([232, 196, 128], 0.5);
          pen.fillRect(at, foot - high * 0.78, thick, 0.6);
        }
        at += thick + 0.35;
      } else {
        const size = one * (0.3 + random() * 0.32);
        const tone = (
          [
            [176, 146, 112],
            [120, 92, 72],
            [98, 116, 112],
            [184, 168, 140],
          ] as const
        )[Math.floor(random() * 4)]!;
        if (random() < 0.75) {
          pen.fillStyle = css(tone);
          pen.beginPath();
          if (random() < 0.5) pen.ellipse(at + size * 0.42, foot - size * 0.45, size * 0.4, size * 0.47, 0, 0, 7);
          else pen.roundRect(at, foot - size, size * 0.7, size, 1.4);
          pen.fill();
          pen.fillStyle = css([255, 240, 214], 0.3);
          pen.fillRect(at + size * 0.2, foot - size * 0.8, 0.9, size * 0.5);
        }
        at += size * 0.95 + 1.5;
      }
    }
    timber(stage, x - 1, foot, wide + 2, 2.4);
  }
  timber(stage, x - 3, y - 3, 4, tall + 4);
  timber(stage, x + wide - 1, y - 3, 4, tall + 4);
  timber(stage, x - 5, y - 6, wide + 10, 4.5);
}

/** The view out: the hour's own sky and a far rise of land. */
function outlook(
  stage: Stage,
  sky: CanvasImageSource,
  x: number,
  y: number,
  wide: number,
  tall: number,
  arched: boolean,
): void {
  const { pen, width, density, hour, horizon, noise } = stage;
  const shape = (grow: number) => {
    pen.beginPath();
    if (arched) {
      const r = wide / 2 + grow;
      pen.moveTo(x - r, y + tall + grow);
      pen.lineTo(x - r, y + wide * 0.45);
      pen.quadraticCurveTo(x - r, y - grow, x, y - wide * 0.25 - grow);
      pen.quadraticCurveTo(x + r, y - grow, x + r, y + wide * 0.45);
      pen.lineTo(x + r, y + tall + grow);
    } else pen.rect(x - wide / 2 - grow, y - grow, wide + grow * 2, tall + grow * 2);
    pen.closePath();
  };
  shape(4.5);
  pen.fillStyle = css(arched ? [150, 140, 134] : mix(OAK, DEEP, 0.15));
  pen.fill();
  pen.save();
  shape(0);
  pen.clip();
  const zoom = 0.62;
  // The first window has the sun or the moon in it; the others look out elsewhere.
  const aim =
    x < stage.middle ? stage.sunX - (x > stage.middle - 300 ? 0.36 : 1.6) * (wide / zoom) : stage.sunX + wide * 2;
  const cut = clamp(aim, 0, width - wide / zoom);
  pen.drawImage(
    sky,
    cut * density,
    horizon * 0.2 * density,
    (wide / zoom) * density,
    horizon * 0.8 * density,
    x - wide / 2,
    y - wide * 0.25,
    wide,
    tall * 1.02 + wide * 0.25,
  );
  pen.fillStyle = css(mix(hour.haze, hour.cloudDark, 0.35));
  pen.beginPath();
  pen.moveTo(x - wide / 2, y + tall);
  for (let i = 0; i <= 20; i += 1)
    pen.lineTo(x - wide / 2 + (wide * i) / 20, y + tall * (0.82 - noise.soft(i * 0.16 + x, 4, 4) * 0.3));
  pen.lineTo(x + wide / 2, y + tall);
  pen.fill();
  if (stage.details.cold)
    for (let i = 0; i < 4; i += 1) conifer(stage, x - wide * 0.4 + i * wide * 0.25, y + tall + 2, tall * 0.35, 300);
  pen.restore();
  // Lead between the panes.
  pen.strokeStyle = css([36, 26, 28], 0.95);
  pen.lineWidth = 1.5;
  pen.save();
  shape(0);
  pen.clip();
  const bars = arched ? 2 : Math.max(2, Math.round(wide / 17));
  pen.beginPath();
  for (let i = 1; i < bars; i += 1) {
    pen.moveTo(x - wide / 2 + (wide * i) / bars, y - wide * 0.3);
    pen.lineTo(x - wide / 2 + (wide * i) / bars, y + tall);
  }
  for (let i = 1; i < (arched ? 4 : 3); i += 1) {
    pen.moveTo(x - wide / 2, y + (tall * i) / (arched ? 4 : 3));
    pen.lineTo(x + wide / 2, y + (tall * i) / (arched ? 4 : 3));
  }
  pen.stroke();
  pen.restore();
}

function table(stage: Stage, x: number, foot: number, wide: number, tall: number): [number, number][] {
  const { pen, random, details } = stage;
  const top = foot - tall;
  for (const at of [-0.44, 0.44]) timber(stage, x + wide * at - 2.6, top + 3, 5.2, tall - 3);
  timber(stage, x - wide * 0.44, foot - tall * 0.3, wide * 0.88, 3);
  timber(stage, x - wide / 2, top, wide, 5, [146, 104, 72]);
  const flames: [number, number][] = [];
  for (const at of [-0.26, 0.2]) {
    const cx = x + wide * at;
    const high = 9 + random() * 4;
    pen.fillStyle = css([236, 220, 186]);
    pen.fillRect(cx - 1.4, top - high, 2.8, high);
    pen.fillStyle = css([150, 116, 70]);
    pen.fillRect(cx - 3.4, top - 1.6, 6.8, 1.6);
    flames.push([cx, top - high - 2.5]);
  }
  for (let i = 0; i < 6; i += 1) {
    const cx = x + (random() - 0.5) * wide * 0.8;
    pen.fillStyle = css(details.books ? [214, 196, 160] : [150, 118, 86]);
    if (details.books) pen.fillRect(cx - 5, top - 2 - random() * 2, 10, 2.4);
    else {
      pen.beginPath();
      pen.roundRect(cx - 2.2, top - 5.6, 4.4, 5.6, 1);
      pen.fill();
      pen.strokeStyle = css([150, 118, 86]);
      pen.lineWidth = 0.9;
      pen.beginPath();
      pen.arc(cx + 2.8, top - 3, 1.5, -1.4, 1.4);
      pen.stroke();
    }
  }
  return flames;
}

/** A plank door with iron straps, shut. */
function door(stage: Stage, x: number, foot: number, wide: number, tall: number): void {
  const { pen } = stage;
  timber(stage, x - wide * 0.62, foot - tall * 1.06, wide * 0.12, tall * 1.06);
  timber(stage, x + wide * 0.5, foot - tall * 1.06, wide * 0.12, tall * 1.06);
  timber(stage, x - wide * 0.68, foot - tall * 1.12, wide * 1.36, tall * 0.09);
  for (let i = 0; i < 5; i += 1)
    panel(pen, x - wide / 2 + (wide * i) / 5, foot - tall * 1.02, wide / 5 - 0.7, tall * 1.02, [134, 94, 66]);
  pen.fillStyle = css([40, 34, 38]);
  for (const k of [0.22, 0.78]) pen.fillRect(x - wide / 2, foot - tall * k, wide * 0.8, tall * 0.035);
  pen.beginPath();
  pen.arc(x + wide * 0.36, foot - tall * 0.48, wide * 0.055, 0, 7);
  pen.fill();
}

export function* indoors(stage: Stage): Steps {
  const sky = yield* skyCanvas(stage);
  yield;
  stage.reseed("room");
  const { pen, width, height, random, noise, hour, details, middle } = stage;
  const floor = height * 0.77;
  const hearth = middle;
  const narrow = width < 700;
  const unit = height / 214;

  // Wall: lime plaster between posts, boards below.
  const plaster: Rgb = details.grand ? [198, 178, 152] : [188, 160, 128];
  const wall = pen.createLinearGradient(0, 0, 0, floor);
  wall.addColorStop(0, css(mix(plaster, DEEP, 0.45)));
  wall.addColorStop(0.5, css(plaster));
  wall.addColorStop(1, css(mix(plaster, DEEP, 0.15)));
  pen.fillStyle = wall;
  pen.fillRect(0, 0, width, floor);
  for (let i = 0; i < width / 9; i += 1)
    puff(
      pen,
      random() * width,
      random() * floor,
      12 + random() * 46,
      random() < 0.5 ? [228, 206, 172] : [120, 92, 80],
      0.09,
      0.6,
    );
  const rail = floor - 34 * unit;
  for (let x = 0; x < width; x += 13 * unit)
    panel(pen, x, rail, 12.4 * unit, floor - rail, mix(OAK, DEEP, random() * 0.22), 0.08);
  timber(stage, 0, rail - 4 * unit, width, 5 * unit);
  const post = 172 * unit;
  for (let x = (hearth % post) - post / 2; x < width; x += post)
    if (Math.abs(x - hearth) > 60 * unit) timber(stage, x - 6 * unit, 0, 12 * unit, floor);

  // Boards run towards the viewer.
  const boards = pen.createLinearGradient(0, floor, 0, height);
  boards.addColorStop(0, css([116, 84, 62]));
  boards.addColorStop(1, css([150, 108, 76]));
  pen.fillStyle = boards;
  pen.fillRect(0, floor, width, height - floor);
  pen.strokeStyle = css(DEEP, 0.5);
  pen.lineWidth = 0.8;
  for (let i = -60; i <= 60; i += 1) {
    const at = hearth + i * 15 * unit;
    pen.beginPath();
    pen.moveTo(at, floor);
    pen.lineTo(hearth + i * 15 * unit * 2.4, height);
    pen.stroke();
    if (random() < 0.7) {
      const k = random();
      const y = lerp(floor, height, k);
      const spread = 1 + 1.4 * k;
      pen.beginPath();
      pen.moveTo(hearth + i * 15 * unit * spread, y);
      pen.lineTo(hearth + (i + 1) * 15 * unit * spread, y);
      pen.stroke();
    }
  }
  yield;

  // Windows, kept clear of the hearth; the first one is the brightest thing on the left by day.
  const tall = (details.grand ? 84 : 52) * unit;
  const wide = (details.grand ? 34 : 60) * unit;
  const sill = details.grand ? height * 0.31 : height * 0.33;
  const places = narrow
    ? [hearth - 205 * unit]
    : details.grand
      ? [-430, -344, -258, 258, 344, 430].map((x) => hearth + x * unit)
      : [hearth - 262 * unit, hearth + 300 * unit];
  const windows = places.filter((x) => x > wide * 0.3 && x < width - wide * 0.3);
  for (const x of windows) outlook(stage, sky, x, sill, wide, tall, details.grand);
  yield;

  // What the room holds.
  const side = random() < 0.5;
  if (!narrow || details.books) {
    shelves(stage, hearth - 172 * unit, height * 0.33, 84 * unit, floor - height * 0.33 - 6, details.books);
    if (details.books)
      for (const x of [-560, 92, 366, 470])
        shelves(stage, hearth + x * unit, height * 0.3, 84 * unit, floor - height * 0.3 - 6, true);
  }
  if (details.drink)
    for (const [x, size] of [
      [104, 40],
      [134, 42],
      [119, 34],
      [392, 42],
      [424, 38],
    ] as const)
      barrel(stage, hearth + x * unit, floor + (size === 34 ? -30 : 7) * unit, size * unit);
  if (details.grand && !narrow)
    for (const [i, x] of [-301, -387, 301, 387].entries()) {
      // Cloth between the windows, in one plain colour each.
      const cx = hearth + x * unit;
      const cloth: Rgb = i % 2 ? [138, 48, 46] : [58, 82, 96];
      const fold = pen.createLinearGradient(cx - 13 * unit, 0, cx + 13 * unit, 0);
      for (let k = 0; k <= 6; k += 1) fold.addColorStop(k / 6, css(mix(cloth, k % 2 ? DEEP : [232, 190, 140], 0.22)));
      pen.fillStyle = fold;
      pen.beginPath();
      pen.moveTo(cx - 13 * unit, height * 0.3);
      pen.lineTo(cx + 13 * unit, height * 0.3);
      pen.lineTo(cx + 13 * unit, height * 0.6);
      pen.lineTo(cx, height * 0.67);
      pen.lineTo(cx - 13 * unit, height * 0.6);
      pen.fill();
      timber(stage, cx - 16 * unit, height * 0.29, 32 * unit, 2.6 * unit);
    }

  if (!narrow && !details.grand && !details.books) door(stage, hearth - 418 * unit, floor + 1, 50 * unit, 96 * unit);

  // The hearth: a hood of rough stone, a beam for a mantel, a deep opening.
  const w = 64 * unit;
  const mantel = height * 0.44;
  masonry(stage, hearth - w * 0.74, 0, w * 1.48, mantel, 9 * unit, [142, 124, 112]);
  masonry(stage, hearth - w, mantel, w * 2, floor - mantel + 3, 10 * unit, [152, 134, 120]);
  pen.fillStyle = css([26, 16, 18]);
  pen.beginPath();
  pen.moveTo(hearth - w * 0.62, floor + 2);
  pen.lineTo(hearth - w * 0.62, mantel + 26 * unit);
  pen.quadraticCurveTo(hearth, mantel + 7 * unit, hearth + w * 0.62, mantel + 26 * unit);
  pen.lineTo(hearth + w * 0.62, floor + 2);
  pen.fill();
  timber(stage, hearth - w * 1.12, mantel - 5 * unit, w * 2.24, 10 * unit, [126, 86, 58]);
  for (const [x, size] of [
    [-0.8, 9],
    [-0.62, 6],
    [0.5, 8],
    [0.72, 10],
    [0.86, 6],
  ] as const) {
    pen.fillStyle = css(
      (
        [
          [170, 122, 80],
          [96, 112, 112],
          [190, 170, 138],
        ] as const
      )[Math.floor(random() * 3)]!,
    );
    pen.beginPath();
    pen.roundRect(
      hearth + w * x - size * 0.32 * unit,
      mantel - (5 + size) * unit,
      size * 0.64 * unit,
      size * unit,
      1.4,
    );
    pen.fill();
  }
  masonry(stage, hearth - w * 1.16, floor, w * 2.32, 7 * unit, 7 * unit, [138, 124, 116]);
  const board = hearth + (side ? 212 : 224) * unit;
  const flames = narrow ? [] : table(stage, board, floor + 21 * unit, 122 * unit, 34 * unit);
  if (!narrow)
    for (const x of [-74, 76])
      timber(stage, board + x * unit - 8 * unit, floor - 2 * unit, 16 * unit, 24 * unit, [118, 82, 58]);
  // A worn rug before the fire.
  pen.fillStyle = css([116, 52, 48]);
  pen.beginPath();
  pen.ellipse(hearth - 8 * unit, height * 0.915, 104 * unit, 12 * unit, 0, 0, 7);
  pen.fill();
  pen.strokeStyle = css([204, 158, 98]);
  pen.lineWidth = 1.4;
  pen.beginPath();
  pen.ellipse(hearth - 8 * unit, height * 0.915, 94 * unit, 9.4 * unit, 0, 0, 7);
  pen.stroke();
  // Beams under the ceiling.
  for (let x = (hearth % post) - post / 2 - post; x < width + post; x += post / 2) {
    pen.fillStyle = css(mix(OAK, DEEP, 0.55));
    pen.beginPath();
    pen.moveTo(x - 7 * unit, height * 0.2);
    pen.lineTo(x + 7 * unit, height * 0.2);
    pen.lineTo(hearth + (x - hearth) * 1.35 + 11 * unit, 0);
    pen.lineTo(hearth + (x - hearth) * 1.35 - 11 * unit, 0);
    pen.fill();
  }
  timber(stage, 0, height * 0.2, width, 10 * unit, mix(OAK, DEEP, 0.2));
  yield;

  // Light: what the hour leaves in the room, the windows' share, the fire, the candles.
  const daylight = clamp(1 - hour.lamps);
  const fireY = floor - 14 * unit;
  const night: Rgb = [72, 60, 80];
  const rest = mix(night, mix(hour.shade, [190, 176, 164], 0.62), daylight * 0.86);
  const lamps: Lamp[] = [
    { x: hearth, y: fireY, reach: 420 * unit, color: [255, 148, 74], strength: lerp(1.25, 0.6, daylight) },
    {
      x: hearth,
      y: fireY + 10 * unit,
      reach: 230 * unit,
      color: [255, 176, 96],
      strength: lerp(0.9, 0.5, daylight),
      flat: 0.55,
    },
    ...flames.map(([x, y]) => ({ x, y, reach: 150 * unit, color: LAMP, strength: lerp(0.62, 0.12, daylight) })),
    ...windows.map((x) => ({
      x,
      y: sill + tall / 2,
      reach: 210 * unit,
      color: mix(hour.low, hour.light, 0.4),
      strength: stage.moon ? 0.2 : 0.3 + daylight * 0.35,
    })),
  ];
  const hung = narrow
    ? []
    : [hearth - 340 * unit, hearth + 214 * unit, hearth + 430 * unit].filter((x) => x > 60 && x < width);
  for (const x of hung)
    lamps.push({ x, y: height * 0.37, reach: 190 * unit, color: LAMP, strength: lerp(0.55, 0.05, daylight) });
  throwLight(stage, rest, lamps);
  // The view out keeps its own light.
  pen.save();
  pen.globalAlpha = 0.9;
  for (const x of windows) outlook(stage, sky, x, sill, wide, tall, details.grand);
  pen.restore();
  const lean = stage.toLight[0] > 0 ? -1 : 1;
  const shaft = stage.moon ? 0.12 : 0.1 + daylight * 0.24 + clamp(0.5 - hour.sunHeight) * 0.12;
  for (const x of windows)
    beam(
      pen,
      [x, sill + tall * 0.2],
      [x + lean * 74 * unit, height * 1.02],
      wide * 0.8,
      wide * 1.7,
      stage.moon ? hour.glow : hour.light,
      shaft,
    );
  yield;

  fire(stage, hearth, floor, w, unit);
  for (const [x, y] of flames) {
    pen.fillStyle = "#fff0c0";
    pen.beginPath();
    pen.ellipse(x, y, 1.1, 2.8, 0, 0, 7);
    pen.fill();
    glow(pen, x, y, 26 * unit, LAMP, lerp(0.6, 0.3, daylight));
  }
  for (const x of hung) {
    lantern(pen, x, height * 0.37, 8 * unit, height * 0.2);
    glow(pen, x, height * 0.37, 48 * unit, LAMP, lerp(0.6, 0.12, daylight));
  }
  for (let i = 0; i < 50; i += 1) {
    const x = hearth + (random() - 0.5) * 420 * unit;
    const y = height * (0.3 + random() * 0.5);
    glow(pen, x, y, 1.6, [255, 220, 170], 0.5 * noise.at(i, 3));
  }
  const dark = scale([30, 20, 26], 0.8);
  const corner = pen.createLinearGradient(0, 0, width * 0.3, 0);
  corner.addColorStop(0, css(dark, 0.55));
  corner.addColorStop(1, css(dark, 0));
  pen.fillStyle = corner;
  pen.fillRect(0, 0, width * 0.3, height);
}

/** Logs, embers and tongues of flame. */
function fire(stage: Stage, x: number, floor: number, w: number, unit: number): void {
  const { pen, random } = stage;
  glow(pen, x, floor - 8 * unit, 66 * unit, EMBER, 0.75);
  for (let i = 0; i < 26; i += 1) {
    const at = (random() + random() - 1) * w * 0.4;
    const high = (30 - Math.abs(at) * 0.75) * unit * (0.4 + random() * 0.75);
    if (high < 3) continue;
    const thick = (2.4 + random() * 3.4) * unit;
    const lean = (random() - 0.5) * 7 * unit;
    const fill = pen.createLinearGradient(0, floor - 4 * unit, 0, floor - 4 * unit - high);
    fill.addColorStop(0, "rgba(255,236,170,0.85)");
    fill.addColorStop(0.4, "rgba(255,166,62,0.7)");
    fill.addColorStop(1, "rgba(232,74,24,0)");
    pen.save();
    pen.globalCompositeOperation = "lighter";
    pen.fillStyle = fill;
    pen.beginPath();
    pen.moveTo(x + at - thick, floor - 3 * unit);
    pen.quadraticCurveTo(x + at - thick * 0.9, floor - high * 0.5, x + at + lean, floor - 4 * unit - high);
    pen.quadraticCurveTo(x + at + thick * 0.9, floor - high * 0.5, x + at + thick, floor - 3 * unit);
    pen.fill();
    pen.restore();
  }
  for (const [dx, turn] of [
    [-10, 0.12],
    [9, -0.16],
    [0, 0.04],
  ] as const) {
    pen.save();
    pen.translate(x + dx * unit, floor - 3 * unit);
    pen.rotate(turn);
    pen.fillStyle = css([46, 24, 20]);
    pen.beginPath();
    pen.roundRect(-20 * unit, -3 * unit, 40 * unit, 6 * unit, 3 * unit);
    pen.fill();
    pen.fillStyle = css([255, 120, 44], 0.75);
    pen.fillRect(-17 * unit, -3 * unit, 34 * unit, 1.2 * unit);
    pen.restore();
  }
  glow(pen, x, floor - 6 * unit, 34 * unit, [255, 196, 110], 0.6);
}
