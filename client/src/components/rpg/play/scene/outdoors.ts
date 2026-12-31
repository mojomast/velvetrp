import {
  PLASTER,
  boat,
  bridge,
  fence,
  furnaceHall,
  gatehouse,
  headframe,
  heap,
  house,
  signpost,
  stall,
  tower,
  waystone,
  wellHead,
} from "./buildings";
import { bellPost, sunkenDish } from "./diggings";
import { heightAt, paintLand, type Country } from "./land";
import { LAMP, beam, glow, mist, puff } from "./light";
import { clamp, css, lerp, mix, scale, smooth, type Rgb } from "./math";
import { arcade, brokenTower, column, rubble, sanctuary, townHall } from "./monuments";
import { boulder, broadleaf, cairn, conifer, nearStem, verge } from "./plants";
import { box, face, fillFace, line, standing, type Point } from "./solids";
import { skyCanvas } from "./sky";
import { across, down, lit, type Stage, type Steps } from "./stage";
import { flood } from "./water";

/** Something that stands in the country. Far things are drawn first. */
interface Thing {
  z: number;
  draw: () => void;
}

const bump = (x: number, z: number, cx: number, cz: number, wide: number, deep: number) =>
  Math.exp(-(((x - cx) / wide) ** 2) - ((z - cz) / deep) ** 2);

function baseCountry(stage: Stage): Country {
  const { details, random } = stage;
  const dry = details.dry;
  const turn = random() * 6;
  return {
    hills: 95,
    hillsFrom: 700,
    ranges: [
      { at: 4300, high: dry ? 170 : 300 + random() * 60, wide: 1500 },
      { at: 7600, high: dry ? 330 : 640 + random() * 160, wide: 2600 },
      { at: 12500, high: dry ? 380 : 980, wide: 4200 },
    ],
    ground: dry ? [196, 160, 112] : [108, 112, 74],
    ground2: dry ? [214, 182, 134] : [140, 130, 88],
    rock: dry ? [186, 130, 98] : [132, 124, 122],
    way: dry ? [222, 192, 148] : [186, 160, 124],
    snow: details.cold ? 0.95 : 0,
    fields: 0,
    woods: dry ? 0 : 0.55,
    path: {
      at: (z) => Math.sin(z * 0.0085 + turn) * z * 0.05 + Math.sin(z * 0.021 + turn) * 5 - 6,
      half: 3.4,
      to: 330,
    },
  };
}

/** Brings the subject nearer without letting the mountains behind it grow into the title bar. */
function closer(stage: Stage, land: Country, by: number): void {
  stage.focal *= by;
  land.ranges = land.ranges.map((range) => ({ ...range, high: range.high / by, wide: range.wide / by }));
  land.hills /= by;
}

/** Rows of houses up a slope, thinning out towards the edge of the place and towards the name at the lower left. */
function houses(
  stage: Stage,
  land: Country,
  things: Thing[],
  options: {
    rows: readonly number[];
    reach: number;
    keep: number;
    share?: number;
    small?: boolean;
    left?: number;
    clear?: (x: number, z: number) => boolean;
    uneven?: boolean;
  },
): void {
  const { random, middle, focal, width, details } = stage;
  const thatchy = random() < 0.35 && !details.cold;
  for (const row of options.rows) {
    const from = -Math.min(options.reach, (middle / focal) * row * 1.02);
    const to = Math.min(options.reach, ((width - middle) / focal) * row * 1.05);
    for (let x = from + random() * 9; x < to;) {
      const wide = (options.small ? 5.4 : 6.6) + random() * 2.6;
      const deep = wide * (1.1 + random() * 0.8);
      // Roof over roof in the middle, single houses with gardens between them at the edge.
      const edge = clamp(Math.abs(x) / options.reach);
      const gap = Math.max(wide, deep) * (lerp(0.74, 1.05, edge) + random() ** 2 * lerp(0.55, 3.4, edge));
      const z = row + (random() - 0.5) * row * 0.07;
      const at = x + gap / 2;
      x += gap;
      const share = Math.exp(-((at / options.reach) ** 2) * 3.3) * (options.share ?? 1);
      const spread = random();
      const screen = across(stage, at, z);
      if (spread > share || screen < width * (options.left ?? 0.27) * smooth(700, 180, z)) continue;
      if (Math.abs(at) < options.keep || options.clear?.(at, z)) continue;
      if (land.path && z < land.path.to && Math.abs(at - land.path.at(z)) < 11) continue;
      const yaw = (random() < 0.5 ? 1 : -1) * (0.28 + random() * 0.62);
      // Along a quay stores, sheds and merchants' houses stand side by side, with lanes and yards between the groups.
      if (options.uneven && stage.noise.at(at * 0.045 + 7, row * 0.13) < 0.36) continue;
      const tall = options.uneven ? 2.8 + random() ** 1.7 * 9.5 : random() < 0.55 ? 6 + random() * 1.4 : 3.6 + random();
      const rise = wide * (0.45 + random() * 0.28);
      const sunk = details.aslant ? (random() - 0.5) * 0.12 : 0;
      things.push({
        z,
        draw: () =>
          house(stage, {
            x: at,
            y: heightAt(stage, land, at, z),
            z,
            yaw,
            wide,
            deep,
            tall,
            rise,
            sunk,
            thatched: thatchy && tall < 5,
          }),
      });
      if (random() < 0.3) {
        const tx = at + gap * 0.55;
        const tz = z + 6;
        const size = 6 + random() * 5;
        things.push({ z: tz, draw: () => plant(stage, land, tx, tz, size) });
      }
    }
  }
}

/** One tree that suits the place, on the ground. */
function plant(stage: Stage, land: Country, x: number, z: number, tall: number, needles = stage.details.cold): void {
  const y = heightAt(stage, land, x, z);
  const px = across(stage, x, z);
  const py = down(stage, y, z) + 1;
  const size = (tall * stage.focal) / z;
  if (px < -size || px > stage.width + size || size < 1.5) return;
  if (stage.details.dry) return boulder(stage, px, py, size * 0.4, z, [176, 128, 98]);
  puff(
    stage.pen,
    px - stage.toLight[0] * size * 0.3,
    py,
    size * 0.45,
    mix(stage.hour.cloudDark, [6, 8, 14], 0.5),
    0.4,
    0.14,
  );
  if (needles) conifer(stage, px, py, size, z);
  else
    broadleaf(stage, px, py, size, z, [84 + stage.random() * 34, 100 + stage.random() * 18, 58 + stage.random() * 14]);
}

/** Trees in groves, as they stand between fields, with a few alone. */
function scatter(
  stage: Stage,
  land: Country,
  things: Thing[],
  count: number,
  near: number,
  far: number,
  tall: number,
  needles?: boolean,
  keep = 0,
): void {
  const { random, middle, focal, width } = stage;
  for (let left = count; left > 0;) {
    const z0 = near * (far / near) ** random();
    const x0 = lerp(-middle / focal, (width - middle) / focal, random()) * z0;
    const many = Math.min(left, random() < 0.3 ? 1 : 3 + Math.floor(random() * 7));
    left -= many;
    for (let i = 0; i < many; i += 1) {
      const z = z0 + (random() - 0.5) * 40;
      const x = x0 + (random() - 0.5) * many * 7;
      const size = tall * (0.65 + random() * 0.7);
      if (Math.abs(x) < keep) continue;
      if (land.path && z < land.path.to && Math.abs(x - land.path.at(z)) < land.path.half + 5) continue;
      if (across(stage, x, z) < width * 0.3 && z < 300) continue;
      things.push({ z, draw: () => plant(stage, land, x, z, size, needles) });
    }
  }
}

type Near = "tree" | "bushes" | "rocks" | "fence" | "wall" | "grass" | "nothing";

/** Something close to the eye at the right edge, another one in every place, and a low hem along the ground. */
function frame(stage: Stage, choices: readonly Near[], needles = stage.details.cold): void {
  stage.reseed("frame");
  const { pen, width, height, random, hour, details } = stage;
  const dark = mix(scale(hour.shade, 0.32), hour.cloudDark, 0.25);
  const wide = Math.min(1, width / 900);
  const dusk = lerp(0.76, 0.5, clamp(hour.sunHeight * 1.5));
  const picked = choices[Math.floor(random() * choices.length)]!;
  const near = details.dry && !["fence", "wall", "nothing"].includes(picked) ? "rocks" : picked;
  const gloom = mix(scale(hour.shade, 0.16), scale(hour.cloudDark, 0.3), 0.4);
  const body = (color: Rgb, up: number) =>
    mix(lit(stage, color, [stage.toLight[0] > 0 ? 0.7 : -0.7, up, -0.4], 40, width * 0.9), gloom, dusk);
  if (near === "rocks")
    for (const [at, size] of [
      [0.985, 0.62],
      [0.925, 0.4],
      [0.885, 0.24],
      [0.955, 0.3],
    ] as const)
      boulder(
        stage,
        width * (1 - (1 - at) * wide) + random() * 10,
        height + 4,
        height * size,
        40,
        details.dry ? [150, 106, 82] : [112, 106, 102],
        dusk * 0.85,
      );
  if (near === "tree" || near === "bushes")
    for (let i = 0; i < 4; i += 1) {
      const x = width * (1.005 - i * 0.03 * wide) + random() * 14;
      const size = height * (0.66 - i * 0.13) * (0.85 + random() * 0.3);
      if (needles) conifer(stage, x, height + 8, size, 40, [40, 58, 52], dusk);
      else if (near === "tree" || i > 0)
        broadleaf(stage, x, height + 10, size * (near === "bushes" ? 0.62 : 1), 40, [58, 74, 46], 1, dusk);
    }
  // A fence or a wall comes in from the right and grows smaller towards the picture's middle.
  const from = width * (1 - 0.27 * wide);
  const along = (k: number): { x: number; foot: number; size: number } => ({
    x: lerp(from, width + 30, k ** 1.5),
    foot: height * lerp(0.835, 1.02, k ** 1.35),
    size: height * lerp(0.075, 0.36, k ** 1.35),
  });
  if (near === "fence") {
    const wood = body([134, 108, 86], 0.3);
    const top = mix(wood, hour.glow, 0.2);
    const posts = 7;
    pen.lineCap = "round";
    for (let i = 0; i < posts; i += 1) {
      const a = along(i / posts);
      const b = along((i + 1) / posts);
      for (const up of [0.42, 0.8]) {
        const sag = (random() - 0.5) * a.size * 0.1;
        line(stage, [a.x, a.foot - a.size * up], [b.x, b.foot - b.size * up + sag], wood, a.size * 0.1);
        line(stage, [a.x, a.foot - a.size * (up + 0.045)], [b.x, b.foot - b.size * (up + 0.045) + sag], top, 0.7, 0.7);
      }
    }
    for (let i = 0; i <= posts; i += 1) {
      const { x, foot, size } = along(i / posts);
      const lean = (random() - 0.5) * size * 0.12;
      line(stage, [x, foot + 2], [x + lean, foot - size], wood, size * 0.14);
      line(stage, [x + size * 0.05, foot], [x + lean + size * 0.05, foot - size], top, 0.8, 0.6);
    }
    verge(stage, from, width, height * 0.99, height * 0.1, dark, 0.8);
  }
  if (near === "wall") {
    const reach = width + 30 - from;
    const at = (x: number) => along(clamp((x - from) / reach) ** (1 / 1.5));
    const high = 0.72;
    pen.fillStyle = css(mix(body([92, 86, 82], 0), gloom, 0.55));
    pen.beginPath();
    pen.moveTo(from, at(from).foot + 2);
    for (let x = from; x <= width + 8; x += 8) pen.lineTo(x, at(x).foot - at(x).size * high * 0.92);
    pen.lineTo(width + 8, height + 4);
    pen.lineTo(at(width).x, height + 4);
    pen.fill();
    const rows = 4;
    for (let row = 0; row < rows; row += 1)
      for (let x = from - random() * 6; x < width + 6;) {
        const { foot, size } = at(x);
        const tall = (size * high) / rows;
        const stone = tall * (1.1 + random() * 1.5);
        const y = foot - tall * (row + 0.5);
        const tone = mix(
          body([140 + random() * 34, 132 + random() * 28, 122], row === rows - 1 ? 0.8 : 0.1),
          gloom,
          0.24 - row * 0.07,
        );
        // Rounded blocks, no two alike, fitted close so that only thin dark joints show.
        const [l, r2] = [x + 0.5, x + stone - 0.5];
        const [t, b] = [y - tall * (0.5 + random() * 0.1), y + tall * 0.47];
        const c = tall * 0.22;
        const fill = pen.createLinearGradient(0, t, 0, b);
        fill.addColorStop(0, css(mix(tone, hour.glow, row === rows - 1 ? 0.2 : 0.08)));
        fill.addColorStop(1, css(mix(tone, gloom, 0.35)));
        pen.fillStyle = fill;
        pen.beginPath();
        pen.moveTo(l + c, t + random() * c);
        pen.lineTo(r2 - c, t + random() * c);
        pen.quadraticCurveTo(r2, t, r2, t + c * 1.4);
        pen.lineTo(r2 - random() * c * 0.5, b - c);
        pen.quadraticCurveTo(r2, b, r2 - c, b);
        pen.lineTo(l + c, b);
        pen.quadraticCurveTo(l, b, l, b - c);
        pen.lineTo(l + random() * c * 0.5, t + c * 1.4);
        pen.quadraticCurveTo(l, t, l + c, t + c * 0.4);
        pen.fill();
        x += stone;
      }
    verge(stage, from, width, height + 2, height * 0.09, dark, 0.7);
  }
  if (near === "grass" && !details.cold) {
    verge(stage, width * (1 - 0.24 * wide), width, height, height * 0.22, body([104, 116, 70], 0.6), 0.75);
    verge(stage, width * (1 - 0.13 * wide), width, height + 3, height * 0.34, dark, 0.9);
  }
  const hem = pen.createLinearGradient(0, height * 0.8, 0, height);
  hem.addColorStop(0, css(dark, 0));
  hem.addColorStop(1, css(dark, 0.62));
  pen.fillStyle = hem;
  pen.fillRect(0, height * 0.8, width, height * 0.2);
}

/** Moves the moon to the nearest gap in the skyline, so that no mountain hides it. */
function clearMoon(stage: Stage, land: Country): void {
  const { width, height, middle, focal, sunX } = stage;
  const skyline = (screen: number) => {
    let top = stage.height;
    for (let z = 700; z < 14000; z *= 1.05)
      top = Math.min(top, down(stage, heightAt(stage, land, ((screen - middle) / focal) * z, z), z));
    return top;
  };
  let best = sunX;
  let score = -Infinity;
  let free = 0;
  for (let i = 0; i <= 24; i += 1) {
    const x = width * lerp(0.18, 0.5, i / 24);
    const room = Math.min(skyline(x - 12), skyline(x), skyline(x + 12)) - stage.sunY - 14;
    const now = Math.min(0, room) * 8 - Math.abs(x - sunX) / width;
    if (now > score) [score, best, free] = [now, x, room];
  }
  stage.sunX = best;
  // Where every gap is too low, it climbs as far as the title bar allows.
  if (free < 0) stage.sunY = Math.max(66, height * 0.3, stage.sunY + free);
}

function* compose(
  stage: Stage,
  land: Country,
  things: Thing[],
  cuts: readonly number[],
  between?: (from: number) => void,
): Steps {
  const { pen, width, height, horizon } = stage;
  if (stage.moon) clearMoon(stage, land);
  const sky = yield* skyCanvas(stage);
  pen.drawImage(sky, 0, 0, width, horizon + 6);
  yield;
  const slices = yield* paintLand(stage, land, cuts);
  things.sort((a, b) => b.z - a.z);
  let next = 0;
  for (const slice of slices) {
    pen.drawImage(slice.canvas, 0, 0, width, height);
    stage.reseed(`air ${slice.from}`);
    between?.(slice.from);
    let drawn = 0;
    while (next < things.length && things[next]!.z >= slice.from) {
      stage.reseed(next);
      things[next]!.draw();
      next += 1;
      drawn += 1;
      if (drawn % 2 === 0) yield;
    }
    yield;
  }
}

const farMist = (stage: Stage) => (from: number) => {
  if (from > 0) mist(stage, stage.horizon + (from > 900 ? 0 : 9), stage.hour.mist * 0.34, 9);
};

/** What the name puts on the crown of a settled place. */
function landmark(stage: Stage, land: Country, things: Thing[], x: number, z: number): void {
  const { details, random } = stage;
  const y = () => heightAt(stage, land, x, z);
  const put = (draw: () => void, at = z): void => void things.push({ z: at, draw });
  if (details.gate) return put(() => gatehouse(stage, x, heightAt(stage, land, x, z - 90), z - 90, 1), z - 90);
  if (details.furnace) return put(() => furnaceHall(stage, x, y(), z, 1));
  if (details.mine) return put(() => headframe(stage, x, y(), z, 25));
  if (details.post) return put(() => bellPost(stage, x, y(), z, 30, details.aslant));
  if (details.bell)
    return put(() => tower(stage, { x, y: y(), z, yaw: 0.5 }, { wide: 8.5, tall: 25 }, "belfry", [198, 178, 154]));
  if (details.tower) return put(() => tower(stage, { x, y: y(), z, yaw: 0.45 }, { wide: 12, tall: 34 }, "battlements"));
  if (details.market) put(() => townHall(stage, x, y(), z));
  else if (random() < 0.5) put(() => townHall(stage, x, y(), z, random() < 0.5 ? 0.42 : -0.5));
  else {
    put(() => tower(stage, { x, y: y(), z, yaw: 0.5 }, { wide: 7, tall: 20 }, "spire", PLASTER[2], [112, 78, 72]));
    put(
      () => house(stage, { x: x + 13, y: y(), z: z - 4, yaw: -0.6, wide: 11, deep: 17, tall: 7, rise: 7, lamps: 0.8 }),
      z - 4,
    );
  }
}

export function* town(stage: Stage): Steps {
  if (stage.details.bridge || stage.details.ship) return yield* water(stage, true);
  if (stage.details.dish) return yield* sunkenTown(stage);
  const { random, details } = stage;
  const land = baseCountry(stage);
  const lean = (random() - 0.5) * 60;
  land.fields = 0.7;
  land.shape = (x, z) => 27 * bump(x, z, lean + 14, 520, 260, 210) + 7 * bump(x, z, 0, 330, 120, 90);
  land.level = (x, z) => bump(x, z, 0, 330, 190, 170);
  const things: Thing[] = [];
  houses(stage, land, things, { rows: [610, 560, 505, 455, 410, 368], reach: 250, keep: 0 });
  houses(stage, land, things, {
    rows: [320, 280, 245, 212],
    reach: 175,
    keep: details.market || details.well ? 19 : 8,
    share: 1,
    left: 0.42,
  });
  landmark(stage, land, things, lean * 0.2, 345);
  if (details.market)
    for (const [i, x] of [-15, -7.5, 1, 9, 16].entries()) {
      const z = 232 - (i % 2) * 14;
      const cloth = (
        [
          [176, 78, 62],
          [86, 118, 128],
          [186, 138, 66],
          [112, 122, 76],
          [150, 84, 104],
        ] as const
      )[i]!;
      things.push({ z, draw: () => stall(stage, x, heightAt(stage, land, x, z), z, cloth) });
    }
  if (details.well) things.push({ z: 205, draw: () => wellHead(stage, 4, heightAt(stage, land, 4, 205), 205) });
  scatter(stage, land, things, 26, 260, 900, 9, undefined, 22);
  pathFence(stage, land, things);
  yield* compose(stage, land, things, [470, 1300], farMist(stage));
  frame(stage, ["fence", "wall", "grass", "tree", "nothing"]);
}

/** A settled place around a wide hollow, where the ground has given way. Seen from higher up, so that it shows. */
function* sunkenTown(stage: Stage): Steps {
  stage.eye = 27;
  stage.horizon = stage.height * 0.57;
  const { random, details } = stage;
  const land = baseCountry(stage);
  land.fields = 0.5;
  land.ground = mix(land.ground, [122, 106, 92], 0.4);
  land.ground2 = mix(land.ground2, [142, 122, 104], 0.4);
  land.shape = (x, z) => 24 * bump(x, z, 30, 600, 260, 170);
  land.level = (x, z) => bump(x, z, 0, 330, 200, 150);
  // On a phone everything moves closer together, clear of the name and of the tree at the edge.
  const narrow = stage.width < 700;
  const dish = narrow ? { x: -25, z: 385, wide: 35, deep: 52 } : { x: 4, z: 385, wide: 46, deep: 58 };
  land.path = { at: (z) => 20 + (325 - z) * 0.4, half: 4.5, to: 330 };
  const inside = (x: number, z: number) =>
    ((x - dish.x) / (dish.wide * 1.5)) ** 2 + ((z - dish.z) / (dish.deep * 1.55)) ** 2 < 1 ||
    // The way down to it stays open towards the viewer.
    (z < dish.z && Math.abs(x - dish.x - 12) < 66);
  const things: Thing[] = [];
  const at = (x: number, z: number) => heightAt(stage, land, x, z);
  houses(stage, land, things, { rows: [690, 640, 590, 545, 505, 470], reach: 260, keep: 0, clear: inside });
  houses(stage, land, things, { rows: [430, 392, 355, 320, 285], reach: 215, keep: 0, left: 0.36, clear: inside });
  things.push({ z: dish.z + dish.deep * 1.1, draw: () => sunkenDish(stage, dish, at) });
  const post = { x: dish.x + dish.wide * (narrow ? 0.98 : 1.02), z: dish.z - dish.deep * 0.55 };
  if (details.mine && !details.post)
    things.push({ z: post.z, draw: () => headframe(stage, post.x, at(post.x, post.z), post.z, 27) });
  else if (details.bell || details.post)
    things.push({
      z: post.z,
      draw: () => bellPost(stage, post.x, at(post.x, post.z), post.z, 30, details.aslant, 1.3),
    });
  things.push({ z: 318, draw: () => cartload(stage, land, dish.x - 58 + random() * 6, 318) });
  scatter(stage, land, things, 22, 420, 1000, 9);
  yield* compose(stage, land, things, [470, 1300], farMist(stage));
  frame(stage, ["fence"]);
}

function pathFence(stage: Stage, land: Country, things: Thing[]): void {
  const path = land.path!;
  for (const side of [-1, 1]) {
    const points: Point[] = [];
    for (let z = (138 * stage.eye) / 14; z < (235 * stage.eye) / 14; z += stage.eye / 2) {
      const x = path.at(z) + side * (path.half + 3.2);
      points.push([x, heightAt(stage, land, x, z), z]);
    }
    if (stage.random() < 0.75) things.push({ z: (134 * stage.eye) / 14, draw: () => fence(stage, points) });
  }
}

export function* works(stage: Stage): Steps {
  const { details, random } = stage;
  const land = baseCountry(stage);
  land.ground = mix(land.ground, [104, 92, 84], 0.55);
  land.ground2 = mix(land.ground2, [126, 108, 94], 0.55);
  land.woods = 0.3;
  land.shape = (x, z) => 16 * bump(x, z, 60, 560, 320, 190) + 3 * bump(x, z, 0, 290, 110, 70);
  land.level = (x, z) => bump(x, z, 0, 290, 200, 150);
  land.path = { ...land.path!, half: 5, to: 285, at: (z) => Math.sin((290 - z) * 0.014) * 22 };
  const things: Thing[] = [];
  houses(stage, land, things, { rows: [600, 545, 490, 440], reach: 330, keep: 0, share: 0.8, small: true });
  houses(stage, land, things, { rows: [345, 300, 262], reach: 240, keep: 44, share: 0.85, small: true, left: 0.3 });
  const mine = details.mine && !details.furnace;
  things.push({
    z: 292,
    draw: () =>
      mine
        ? headframe(stage, -2, heightAt(stage, land, 0, 292), 292, 30)
        : furnaceHall(stage, 0, heightAt(stage, land, 0, 292), 292, 1),
  });
  if (mine)
    things.push({
      z: 330,
      draw: () => heap(stage, 46, heightAt(stage, land, 46, 330) - 1, 330, 58, 17, [108, 98, 96]),
    });
  things.push({ z: 200, draw: () => cartload(stage, land, 21 + random() * 6, 200) });
  scatter(stage, land, things, 14, 330, 900, 9);
  yield* compose(stage, land, things, [470, 1300], farMist(stage));
  frame(stage, ["fence", "rocks", "wall", "nothing", "bushes"]);
}

/** Crates and barrels beside the way. */
function cartload(stage: Stage, land: Country, x: number, z: number): void {
  for (const [dx, dz, size] of [
    [0, 2, 1.8],
    [2.3, 1, 1.5],
    [0.9, -1.4, 1.3],
    [-2.4, 0, 1.6],
  ] as const) {
    const at = standing(x + dx, heightAt(stage, land, x + dx, z + dz) - 0.2, z + dz, stage.random());
    const crate = box(stage, at, { wide: size, deep: size, tall: size }, [146, 112, 82]);
    for (const side of crate.walls) {
      fillFace(stage, side, 0.25);
      line(stage, side.on(0, 0.5), side.on(1, 0.5), [40, 26, 24], 0.5, 0.5);
    }
    if (crate.top) fillFace(stage, crate.top, 0);
  }
}

export function* road(stage: Stage): Steps {
  if (stage.details.bridge) return yield* water(stage, false);
  const { random, details } = stage;
  // Seen from beside the first milestone, the way leads from the viewer's feet to the hills.
  stage.eye = 15;
  const land = baseCountry(stage);
  land.way = details.dry ? [238, 212, 170] : [222, 198, 160];
  const turn = random() * 2 - 1;
  land.hills = 120;
  land.hillsFrom = 480;
  land.fields = details.dry ? 0 : 0.35;
  land.shape = (x, z) => 13 * bump(x, z, 90 * turn, 430, 150, 90) + 24 * smooth(230, 1500, z);
  // The way swings from side to side and narrows into the distance.
  land.path = {
    at: (z) => Math.sin(z / 118 + turn) * (4 + z * 0.075) + (z - 300) * 0.03,
    half: 8,
    to: 2400,
    paved: true,
  };
  const things: Thing[] = [];
  const post = land.path.at(330) + 21;
  things.push({ z: 330, draw: () => signpost(stage, post, heightAt(stage, land, post, 330), 330) });
  // A standing stone close by, and grass at its foot.
  const stoneX = land.path.at(222) + 23;
  things.push({
    z: 222,
    draw: () => waystone(stage, stoneX, heightAt(stage, land, stoneX, 222), 222, 14),
  });
  // One old tree by the way gives the picture its middle.
  const oak = land.path.at(345) - 27;
  if (!details.tower && !details.gate)
    things.push({ z: 345, draw: () => plant(stage, land, oak, 345, 43, details.cold) });
  // Trees keep the way company at even steps.
  for (let z = 380; z < 1500; z *= 1.13)
    for (const side of [-1, 1]) {
      if (random() < 0.22) continue;
      const x = land.path.at(z) + side * (15 + random() * 5);
      const size = 11 + random() * 6;
      things.push({ z, draw: () => plant(stage, land, x, z, size) });
    }
  scatter(stage, land, things, 46, 470, 1800, 11);
  const farm = 395;
  for (const [dx, yaw] of [
    [58, 0.5],
    [73, -0.5],
    [66, 0.25],
  ] as const)
    things.push({
      z: farm + dx,
      draw: () =>
        house(stage, {
          x: dx * 1.6 + 26,
          y: heightAt(stage, land, dx * 1.6 + 26, farm + dx),
          z: farm + dx,
          yaw,
          wide: 8,
          deep: 14,
          tall: 4.6,
          rise: 5,
        }),
    });
  // A low wall of loose stones keeps the way company on its far side.
  if (!details.dry)
    for (let z = 520; z > 262; z -= 3.4) {
      if (random() < 0.05) continue;
      const x = land.path.at(z) + 11 + random() * 0.8;
      const size = 1.9 + random() * 0.9;
      things.push({
        z,
        draw: () =>
          boulder(
            stage,
            across(stage, x, z),
            down(stage, heightAt(stage, land, x, z), z) + 1,
            (size * 1.7 * stage.focal) / z,
            z,
            [150, 144, 136],
          ),
      });
    }
  if (details.tower)
    things.push({
      z: 420,
      draw: () =>
        tower(
          stage,
          { x: 40, y: heightAt(stage, land, 40, 420), z: 420, yaw: 0.4 },
          { wide: 10, tall: 30 },
          "battlements",
        ),
    });
  if (details.gate)
    things.push({
      z: 300,
      draw: () => gatehouse(stage, land.path!.at(300), heightAt(stage, land, land.path!.at(300), 300), 300, 1),
    });
  if (details.well) things.push({ z: 200, draw: () => wellHead(stage, -4, heightAt(stage, land, -4, 200), 200) });
  pathFence(stage, land, things);
  yield* compose(stage, land, things, [560, 1500], farMist(stage));
  frame(stage, ["grass", "nothing", "rocks"]);
}

export function* mountain(stage: Stage): Steps {
  const { random, details, noise } = stage;
  const land = baseCountry(stage);
  // The great mountain stands to the right of the middle, a crag of the near side further right.
  const peakAt = 60 + random() * 260;
  const cragAt = 128 + random() * 26;
  land.hills = 190;
  land.hillsFrom = 900;
  land.ranges = [
    { at: 3900, high: 260, wide: 1200 },
    { at: 7600, high: 760, wide: 2300 },
    { at: 12500, high: 1150, wide: 3600 },
  ];
  land.woods = 0.75;
  land.ground = mix(land.ground, land.rock, 0.3);
  land.crest = 900;
  land.shape = (x, z) => {
    let height = 22 * smooth(420, 1300, z);
    if (z > 2500) {
      const far = Math.hypot(x - peakAt, (z - 5300) * 0.75) / 1900;
      // Ridges run down from one sharp summit; a lower shoulder leans against it.
      if (far < 1) {
        const rough = noise.ridged(x / 760 + 7, z / 760, 5);
        const rise = (1 - far) ** 1.75;
        const summit = rise * 720 + rough * 330 * rise ** 0.45 * far;
        const shoulder = Math.max(0, 1 - Math.hypot(x - peakAt + 760, (z - 5000) * 0.8) / 900) ** 1.3 * 300;
        height += Math.max(summit, shoulder * (0.7 + rough * 0.6));
      }
    } else if (z < 620) {
      // Broken rock that falls steeply towards the way.
      const rock = bump(x, z, cragAt, 372, 58, 62);
      if (rock > 0.02) height += Math.max(0, rock ** 0.62 - 0.09) * (32 + noise.ridged(x / 34 + 3, z / 60, 4) * 28);
    }
    return height + 26 * bump(x, z, -300, 520, 190, 130) + 12 * bump(x, z, 330, 560, 140, 120);
  };
  land.path = { at: (z) => Math.sin(z / 46) * (4 + z * 0.05) + 6, half: 2.7, to: 560 };
  const things: Thing[] = [];
  const needles = !details.dry;
  // Firs climb the near spurs in groups.
  for (let group = 0; group < 17; group += 1) {
    const z0 = 250 * 4.2 ** random();
    const x0 = lerp(-0.8, 0.7, random()) * z0;
    if (Math.abs(x0) < 14 || (across(stage, x0, z0) < stage.width * 0.3 && z0 < 330)) continue;
    for (let i = 0; i < 9; i += 1) {
      const x = x0 + (random() - 0.5) * 60;
      const z = z0 + (random() - 0.5) * 60;
      const size = 10 + random() * 11;
      if (Math.abs(x - land.path.at(z)) > 7) things.push({ z, draw: () => plant(stage, land, x, z, size, needles) });
    }
  }
  // Stones piled up show where the way goes when snow or cloud hides it.
  for (const [z, off, size] of [
    [226, -11, 6.4],
    [330, 9, 5],
    [452, -8, 5],
  ] as const) {
    const x = land.path.at(z) + off;
    things.push({
      z,
      draw: () =>
        cairn(stage, across(stage, x, z), down(stage, heightAt(stage, land, x, z), z) + 1, (size * stage.focal) / z, z),
    });
  }
  for (let i = 0; i < 24; i += 1) {
    const z = 145 + random() ** 1.5 * 260;
    const x = lerp(-0.45, 0.62, random()) * z;
    const size = 1.6 + random() ** 3 * 8;
    if (Math.abs(x - land.path.at(z)) < 6 + size) continue;
    things.push({
      z,
      draw: () =>
        boulder(
          stage,
          across(stage, x, z),
          down(stage, heightAt(stage, land, x, z), z) + 2,
          (size * stage.focal) / z,
          z,
          land.rock,
        ),
    });
  }
  if (details.gate) things.push({ z: 330, draw: () => gatehouse(stage, 14, heightAt(stage, land, 14, 330), 330, 1) });
  if (details.tower)
    things.push({
      z: 430,
      draw: () =>
        tower(
          stage,
          { x: 60, y: heightAt(stage, land, 60, 430), z: 430, yaw: 0.4 },
          { wide: 12, tall: 34 },
          "battlements",
        ),
    });
  if (details.mine) things.push({ z: 320, draw: () => headframe(stage, 20, heightAt(stage, land, 20, 320), 320, 25) });
  if (details.bell)
    things.push({
      z: 340,
      draw: () =>
        tower(stage, { x: 22, y: heightAt(stage, land, 22, 340), z: 340, yaw: 0.5 }, { wide: 8, tall: 24 }, "belfry"),
    });
  yield* compose(stage, land, things, [420, 900, 2400], (from) => {
    if (from > 0) mist(stage, stage.horizon + (from > 2000 ? -6 : 4), 0.12 + stage.hour.mist * 0.34, 9, 1.2);
  });
  frame(stage, needles ? ["tree", "rocks"] : ["rocks"], needles);
}

export function* forest(stage: Stage): Steps {
  const { random, hour, pen, details, width, height, middle, horizon } = stage;
  const land = baseCountry(stage);
  land.hills = 60;
  land.woods = 1;
  land.ground = mix(land.ground, [78, 92, 56], 0.6);
  land.ground2 = mix(land.ground2, [120, 112, 62], 0.4);
  land.path = { at: (z) => Math.sin(z / 60) * 7 - 2, half: 2.8, to: 700 };
  const needles = details.cold || random() < 0.5;
  const mixed = random() * 0.35;
  const things: Thing[] = [];
  // Ranks of trees with mist between them; a lane stays open where the light comes in.
  const rows = [860, 700, 575, 470, 385, 315, 262, 220];
  for (const [i, row] of rows.entries()) {
    const step = (needles ? 7.5 : 11) * (1 + i * 0.09);
    for (
      let x = (-middle / stage.focal) * row - 20;
      x < ((width - middle) / stage.focal) * row + 20;
      x += step * (0.6 + random() * 0.9)
    ) {
      const z = row * (0.96 + random() * 0.08);
      const lane = 9 + (row / 860) * 9 + Math.max(0, 5 - i) * 2;
      if (Math.abs(x - land.path.at(z)) < lane) continue;
      if (across(stage, x, z) < width * 0.24 && row < 300) continue;
      if (row < 270 && random() < 0.35) continue;
      // Trees grow taller away from the lane, so that they close over it like a gate.
      const size = (25 + random() * 14) * lerp(0.86, 1.3, smooth(14, 70, Math.abs(x - land.path.at(z))));
      const fir = random() < mixed ? !needles : needles;
      things.push({ z, draw: () => plant(stage, land, x, z, size, fir) });
    }
  }
  for (let i = 0; i < 26; i += 1) {
    const z = 150 + random() * 150;
    const x = lerp(-0.4, 0.62, random()) * z;
    if (Math.abs(x - land.path.at(z)) < 6) continue;
    const size = 2 + random() * 2.5;
    things.push({
      z,
      draw: () =>
        random() < 0.3
          ? boulder(
              stage,
              across(stage, x, z),
              down(stage, heightAt(stage, land, x, z), z) + 1,
              (size * 0.8 * stage.focal) / z,
              z,
            )
          : plant(stage, land, x, z, size, false),
    });
  }
  if (details.well) things.push({ z: 210, draw: () => wellHead(stage, 6, heightAt(stage, land, 6, 210), 210) });
  if (details.gate) things.push({ z: 270, draw: () => gatehouse(stage, 0, heightAt(stage, land, 0, 270), 270, 0.9) });
  if (details.tower)
    things.push({
      z: 330,
      draw: () =>
        tower(
          stage,
          { x: 16, y: heightAt(stage, land, 16, 330), z: 330, yaw: 0.4 },
          { wide: 11, tall: 40 },
          "battlements",
        ),
    });
  const laneX = across(stage, land.path.at(420), 420);
  const shine = stage.moon ? 0.3 : lerp(0.5, 0.34, clamp(hour.sunHeight));
  let veils = 0;
  for (const row of rows.slice(0, -1))
    things.push({
      z: row * 0.93,
      draw: () => {
        veils += 1;
        mist(stage, down(stage, 3, row), 0.2 + hour.mist * 0.24, 8, 1.1);
        glow(
          pen,
          laneX,
          horizon + 4,
          150 - veils * 9,
          mix(hour.low, hour.glow, 0.5),
          shine * (stage.moon ? 0.32 : lerp(0.3, 0.12, clamp(hour.sunHeight))),
          0.6,
        );
      },
    });
  yield* compose(stage, land, things, [330, 1100]);
  stage.reseed("light");
  // Light falls slanting into the lane.
  const lean = stage.toLight[0] > 0 ? 1 : -1;
  const color = stage.moon ? hour.glow : mix(hour.glow, hour.light, 0.4);
  for (let i = 0; i < 6; i += 1) {
    const x = laneX + (i - 2.3) * height * 0.2 + random() * 16;
    beam(
      pen,
      [x + lean * height * 0.34, height * 0.1],
      [x - lean * height * 0.1, height * 0.92],
      9 + random() * 14,
      22 + random() * 24,
      color,
      shine * (0.2 + random() * 0.3),
      true,
    );
  }
  if (hour.lamps > 0.5 && !details.cold)
    for (let i = 0; i < 46; i += 1) {
      const x = random() * width;
      const y = height * (0.55 + random() * 0.36);
      glow(pen, x, y, 3 + random() * 3, [214, 232, 128], 0.5 * random() * hour.lamps);
    }
  frame(stage, ["bushes", "nothing"], needles);
  // The viewer stands among the trees: a few stems pass close by.
  stage.reseed("stems");
  const wide = Math.min(1, width / 900);
  const dusk = lerp(0.8, 0.58, clamp(hour.sunHeight * 1.5));
  for (const [at, thick] of [
    [0.335, 0.085],
    [0.815, 0.11],
    [0.955, 0.19],
  ] as const)
    if (width > 700 || at > 0.9) nearStem(stage, width * at + random() * 24 * wide, height * thick, needles, dusk);
}

export function* ruin(stage: Stage): Steps {
  const { random, details } = stage;
  const land = baseCountry(stage);
  closer(stage, land, stage.width < 700 ? 1.2 : 1.5);
  land.shape = (x, z) => 9 * bump(x, z, 6, 262, 110, 70) + 12 * bump(x, z, 260, 560, 200, 150);
  land.level = (x, z) => bump(x, z, 6, 262, 80, 55) * 0.7;
  land.path = { ...land.path!, half: 2.4, to: 226, at: (z) => Math.sin((226 - z) * 0.03) * 13 };
  const things: Thing[] = [];
  const at = (x: number, z: number) => heightAt(stage, land, x, z);
  const turn = random() < 0.5 ? 1 : -1;
  things.push({ z: 278, draw: () => arcade(stage, 6 + turn * 6, at(6, 276), 278, 0.2 * turn, 5, 21) });
  things.push({ z: 262, draw: () => brokenTower(stage, turn * 39 + 6, at(turn * 39 + 6, 262), 262, 21) });
  things.push({ z: 292, draw: () => arcade(stage, turn * -44, at(turn * -44, 292), 292, -0.42 * turn, 3, 13) });
  for (let i = 0; i < 8; i += 1) {
    const x = -34 + i * 9.6 + (random() - 0.5) * 2;
    const z = 236 + Math.abs(i - 3.5) * 2;
    const whole = random() < 0.3;
    const tall = whole ? 12 : 1.5 + random() * 9;
    if (Math.abs(x - land.path!.at(226)) > 4)
      things.push({ z, draw: () => column(stage, x, at(x, z), z, tall, whole) });
  }
  for (let i = 0; i < 9; i += 1) {
    const x = lerp(-60, 66, random());
    const z = 185 + random() * 60;
    things.push({ z, draw: () => rubble(stage, x, at(x, z), z, 3, 7) });
  }
  if (details.well) things.push({ z: 236, draw: () => wellHead(stage, 13, at(13, 236), 236) });
  if (details.bell)
    things.push({
      z: 340,
      draw: () => tower(stage, { x: 2, y: at(2, 340), z: 340, yaw: 0.5 }, { wide: 8, tall: 25 }, "belfry"),
    });
  if (details.gate) things.push({ z: 250, draw: () => gatehouse(stage, 0, at(0, 250), 250, 0.8) });
  scatter(stage, land, things, 34, 250, 1000, 10, undefined, 26);
  yield* compose(stage, land, things, [470, 1300], (from) =>
    mist(stage, stage.horizon + (from > 0 ? 6 : 26), 0.08 + stage.hour.mist * 0.36, 9),
  );
  frame(stage, ["rocks", "grass", "tree", "nothing"]);
}

export function* sacred(stage: Stage): Steps {
  const { random, details, hour, pen } = stage;
  const land = baseCountry(stage);
  closer(stage, land, stage.width < 700 ? 1.2 : 1.42);
  land.shape = (x, z) => 5.5 * bump(x, z, 4, 375, 130, 90);
  land.level = (x, z) => bump(x, z, 4, 375, 90, 60);
  land.path = { at: (z) => Math.sin((362 - z) * 0.022) * 14 + 10, half: 3.4, to: 362, paved: true };
  const things: Thing[] = [];
  const at = (x: number, z: number) => heightAt(stage, land, x, z);
  things.push({ z: 382, draw: () => sanctuary(stage, 6, at(0, 378), 382) });
  // Slim dark trees and low lamps lead up to the door.
  for (let z = 226; z < 345; z += 17)
    for (const side of [-1, 1]) {
      const x = land.path.at(z) + side * 13;
      things.push({
        z,
        draw: () => {
          const px = across(stage, x, z);
          const py = down(stage, at(x, z), z) + 1;
          const s = stage.focal / z;
          if (!details.dry)
            broadleaf(stage, px, py, s * (6.4 + random() * 1.6), z, details.cold ? [92, 108, 104] : [62, 84, 58], 0.34);
          const lx = across(stage, x - side * 7, z - 5);
          line(stage, [lx, py + 1], [lx, py - 1.6 * s], [40, 34, 40], 0.24 * s);
          if (hour.lamps > 0.05) {
            pen.fillStyle = css([255, 226, 166], hour.lamps);
            pen.fillRect(lx - 0.28 * s, py - 2.3 * s, 0.56 * s, 0.8 * s);
            glow(pen, lx, py - 1.9 * s, 6 * s, LAMP, 0.55 * hour.lamps);
          }
        },
      });
    }
  if (details.well) things.push({ z: 214, draw: () => wellHead(stage, 24, at(24, 214), 214) });
  if (details.gate)
    things.push({ z: 236, draw: () => gatehouse(stage, land.path!.at(236), at(land.path!.at(236), 236), 236, 0.6) });
  scatter(stage, land, things, 40, 290, 1100, 10, undefined, 40);
  yield* compose(stage, land, things, [470, 1300], farMist(stage));
  frame(stage, ["wall", "grass", "bushes", "nothing"]);
}

export function* water(stage: Stage, settled = true): Steps {
  const { details, random, pen, width, height, hour } = stage;
  const land = baseCountry(stage);
  const shore = 372;
  const quay = settled;
  land.shape = (x, z) => (z < shore ? -9 : 2.4 + smooth(shore, 620, z) * 19 + 12 * bump(x, z, 30, 640, 220, 130)) - 0;
  land.level = (_, z) => 1 - smooth(390, 800, z) * 0.7;
  land.path = undefined;
  land.fields = 0.3;
  const things: Thing[] = [];
  if (settled) {
    houses(stage, land, things, { rows: [640, 585, 530, 485], reach: 300, keep: 0, share: 0.9, uneven: true });
    houses(stage, land, things, {
      rows: [445, 412, 388],
      reach: 290,
      keep: details.bridge ? 7 : 0,
      share: 1,
      left: 0.34,
      uneven: true,
    });
    if (details.tower || details.bell || details.market || details.furnace || details.mine)
      landmark(stage, land, things, 18, 450);
    else
      things.push({
        z: 432,
        draw: () =>
          tower(
            stage,
            { x: 36, y: heightAt(stage, land, 36, 432), z: 432, yaw: 0.5 },
            { wide: 7, tall: 21 },
            "spire",
            PLASTER[0],
          ),
      });
  } else scatter(stage, land, things, 90, 400, 1100, 12);
  if (quay)
    things.push({
      z: shore + 0.5,
      draw: () => {
        const wall = face(
          stage,
          [
            [-330, -1, shore],
            [420, -1, shore],
            [420, 2.5, shore],
            [-330, 2.5, shore],
          ],
          [136, 126, 118],
        );
        if (wall) {
          fillFace(stage, wall, 0.4);
          for (let i = 0; i < 70; i += 1) line(stage, wall.on(i / 70, 0), wall.on(i / 70, 1), [18, 14, 26], 0.5, 0.3);
          line(stage, wall.on(0, 1), wall.on(1, 1), mix(wall.color, hour.glow, 0.5), 0.8, 0.7);
        }
      },
    });
  yield* compose(stage, land, things, [470, 1300], farMist(stage));

  const span: [Point, Point] = [
    [66, 3, 158],
    [-10, 4, shore + 30],
  ];
  const big = details.ship;
  const boats: { x: number; z: number; long: number; masts: number; way: 1 | -1 }[] = details.bridge
    ? [{ x: -56, z: 262, long: 11, masts: 1, way: 1 }]
    : [
        { x: -78 + random() * 10, z: 330, long: 15, masts: 1, way: 1 },
        { x: -34 + random() * 8, z: 238, long: 14, masts: 1, way: -1 },
        { x: big ? 6 : 14, z: big ? 300 : 282, long: big ? 58 : 18, masts: big ? 3 : 1, way: 1 },
        { x: 58 + random() * 8, z: 322, long: 13, masts: 1, way: -1 },
        { x: 100 + random() * 10, z: 340, long: 13, masts: 1, way: 1 },
      ];
  yield* flood(stage, shore, () => {
    pen.globalAlpha = 0.75;
    for (const one of boats) {
      const y = down(stage, 0, one.z);
      pen.save();
      pen.translate(0, y * 2);
      pen.scale(1, -1);
      boat(stage, one.x, one.z, one.long, one.masts, one.way);
      pen.restore();
    }
    if (details.bridge) bridge({ ...stage, eye: -stage.eye }, [span[0][0], span[0][1], span[0][2]], span[1], 4, 7);
    pen.globalAlpha = 1;
  });
  for (const one of boats.sort((a, b) => b.z - a.z)) boat(stage, one.x, one.z, one.long, one.masts, one.way);
  if (details.bridge) bridge(stage, span[0], span[1], 4, 7);
  yield;
  stage.reseed("quay");
  nearQuay(stage, width * (width < 700 ? 0.6 : 0.58), quay);
  const dark = mix(scale(hour.shade, 0.3), hour.cloudDark, 0.25);
  if (!details.cold) verge(stage, -4, width * 0.2, height + 2, height * 0.15, dark, 0.9);
}

/** The near side of the water, where the party stands: planks and bollards, or a bank. */
function nearQuay(stage: Stage, from: number, built: boolean): void {
  const { pen, width, height, hour, random, details } = stage;
  const top = height * 0.885;
  const wood = lit(
    stage,
    details.cold ? [206, 212, 226] : built ? [136, 108, 84] : [104, 106, 66],
    [0, 1, 0],
    120,
    width * 0.8,
  );
  const slant = height * 0.42;
  const surface = pen.createLinearGradient(0, top, 0, height);
  surface.addColorStop(0, css(mix(wood, hour.glow, 0.1)));
  surface.addColorStop(1, css(scale(wood, 0.5)));
  pen.fillStyle = surface;
  pen.beginPath();
  if (built) {
    pen.moveTo(from + slant * 0.5, top);
    pen.lineTo(width + 4, top);
    pen.lineTo(width + 4, height + 4);
    pen.lineTo(from - slant * 0.4, height + 4);
  } else {
    pen.moveTo(from, height + 4);
    pen.bezierCurveTo(from + slant, top + 10, from + slant * 1.6, top + 3, width * 0.86, top - 3);
    pen.lineTo(width + 4, top - 7);
    pen.lineTo(width + 4, height + 4);
  }
  pen.closePath();
  pen.fill();
  if (!built) {
    verge(stage, from + slant * 0.9, width, top + 9, height * 0.1, scale(wood, 0.55), 0.9);
    return;
  }
  const shade = mix(scale(wood, 0.35), [10, 8, 20], 0.3);
  for (let i = 0; i < 5; i += 1) {
    const y = lerp(top, height, (i / 5) ** 1.3 + 0.1);
    const k = (y - top) / (height - top);
    line(stage, [lerp(from + slant * 0.5, from - slant * 0.4, k), y], [width, y], shade, 0.6, 0.5);
  }
  for (let i = 0; i < 40; i += 1) {
    const x = from + slant + random() * (width - from);
    const y = lerp(top, height, random());
    line(stage, [x, y], [x - 3, Math.min(height, y + 7)], shade, 0.5, 0.4);
  }
  line(stage, [from + slant * 0.5, top], [width, top], hour.glow, 0.9, 0.55);
  // Piles at the edge, a rope between them.
  const gap = Math.max(58, width * 0.075);
  let last: number | null = null;
  for (let x = from + slant * 0.62; x < width + gap; x += gap) {
    const wide = height * 0.026;
    const tall = height * 0.085;
    const fill = pen.createLinearGradient(x - wide, 0, x + wide, 0);
    const left = lit(stage, [112, 88, 70], [-0.9, 0, -0.4], 60, x);
    const right = lit(stage, [112, 88, 70], [0.9, 0, -0.4], 60, x);
    fill.addColorStop(0, css(left));
    fill.addColorStop(1, css(right));
    pen.fillStyle = fill;
    pen.fillRect(x - wide, top - tall, wide * 2, tall + 3);
    pen.fillStyle = css(details.cold ? [230, 236, 248] : mix(left, right, 0.5));
    pen.beginPath();
    pen.ellipse(x, top - tall, wide, wide * 0.4, 0, 0, 7);
    pen.fill();
    if (last !== null) {
      pen.strokeStyle = css(shade);
      pen.lineWidth = 1.1;
      pen.beginPath();
      pen.moveTo(last, top - tall * 0.7);
      pen.quadraticCurveTo((last + x) / 2, top - tall * 0.05, x, top - tall * 0.7);
      pen.stroke();
    }
    last = x;
  }
}
