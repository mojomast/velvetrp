import type { PlaceLook } from "@velvet/contracts";
import { hourAt, type Hour } from "./hours";
import { clamp, mix, smooth, type Rgb } from "./math";
import { Noise, seeded, type Random } from "./noise";
import { readDetails, type Details } from "./words";

/** Everything that decides a picture. The same values always give the same picture. */
export interface SceneSpec {
  place: string;
  look: PlaceLook;
  /** Hour of the day, 0 up to 24. */
  hour: number;
  day: number;
  width: number;
  height: number;
  /** Device pixels for each pixel of the page. */
  density: number;
  /** More words that may say how cold or dry it is here. */
  climate?: string;
}

export type Canvas = OffscreenCanvas | HTMLCanvasElement;
export type Pen = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
export type MakeCanvas = (width: number, height: number) => Canvas;

export function penOf(canvas: Canvas): Pen {
  const pen = canvas.getContext("2d", { willReadFrequently: true }) as Pen | null;
  if (!pen) throw new Error("This browser cannot draw");
  return pen;
}

/** Painting hands back control between steps, so that it can also run in slices on the page itself. */
export type Steps = Generator<void, void, void>;

export interface Stage {
  spec: SceneSpec;
  pen: Pen;
  makeCanvas: MakeCanvas;
  width: number;
  height: number;
  density: number;
  hour: Hour;
  details: Details;
  random: Random;
  /** Starts the chances anew for one part, so that it looks the same at every hour of the day. */
  reseed: (part: string | number) => void;
  noise: Noise;
  /** Where the horizon runs, how strongly the view enlarges, where its middle is, how high the eye is in metres. */
  horizon: number;
  focal: number;
  middle: number;
  eye: number;
  /** Where the sun or the moon stands in the picture. */
  sunX: number;
  sunY: number;
  moon: boolean;
  /** Direction towards the light: x to the right, y up, z away from the viewer. */
  toLight: readonly [number, number, number];
  /** How far one sees, in metres. */
  reach: number;
}

/** The low sun stays between the hills and the title bar for as long as it can; towards noon it leaves the picture. */
const sunRise = (sun: number): number =>
  sun < 0 ? sun : 0.29 * (1 - Math.exp(-sun / 0.2)) + smooth(0.62, 0.8, sun) * 0.6;

export function setStage(spec: SceneSpec, pen: Pen, makeCanvas: MakeCanvas): Stage {
  const { width, height } = spec;
  const hour = hourAt(spec.hour);
  const seed = `${spec.place.normalize("NFKC").trim().toLowerCase()}|${spec.look}`;
  const random = seeded(seed);
  const narrow = 1 - smooth(480, 1000, width);
  const moon = hour.sunHeight < -0.07;
  const horizon = height * 0.65;
  const sunX = width * (moon ? hour.moonAcross : hour.sunAcross);
  // Clear of the title bar, which is as high on a phone as on a wide screen.
  const free = 77;
  const sunY = moon
    ? Math.max(height * 0.345, free - 3)
    : hour.sunHeight > 0.62
      ? horizon - sunRise(hour.sunHeight) * height
      : Math.max(horizon - sunRise(hour.sunHeight) * height, free);
  const side = sunX < width * 0.55 ? -1 : 1;
  const up = moon ? 0.55 : clamp(0.16 + Math.max(0, hour.sunHeight) * 0.8, 0.16, 0.85);
  const back = moon ? 0.1 : 0.4 - clamp(hour.sunHeight, 0, 0.7) * 1.3;
  const length = Math.hypot(1, up, back);
  const stage: Stage = {
    spec,
    pen,
    makeCanvas,
    width,
    height,
    density: spec.density,
    hour,
    details: readDetails(spec.place, spec.climate),
    random,
    reseed: (part) => {
      stage.random = seeded(`${seed}|${part}`);
    },
    noise: new Noise(seeded(`${seed}|noise`)),
    horizon,
    focal: height * 3.9,
    middle: width * (0.57 + narrow * 0.14),
    eye: 14,
    sunX,
    sunY,
    moon,
    toLight: [side / length, up / length, back / length],
    reach: 4300 + Math.max(0, hour.sunHeight) * 2600,
  };
  return stage;
}

/** Where a point of the world lands in the picture. */
export const across = (stage: Stage, x: number, z: number): number => stage.middle + (stage.focal * x) / z;
export const down = (stage: Stage, y: number, z: number): number => stage.horizon + (stage.focal * (stage.eye - y)) / z;

/** How much of a thing the air hides at this distance. */
export const veil = (stage: Stage, z: number): number => 0.94 * (1 - Math.exp(-z / stage.reach));

/** The air's own colour, brighter towards the light. */
export function airColor(stage: Stage, screenX: number): Rgb {
  const { hour, width } = stage;
  const near = Math.exp(-Math.abs(screenX - stage.sunX) / (width * 0.16 + 60)) * (stage.moon ? 0.25 : 0.6);
  return mix(mix(hour.haze, hour.low, 0.12), mix(hour.low, hour.glow, 0.35), near);
}

/** A surface of this colour, facing this way, in this light and at this distance. */
export function lit(
  stage: Stage,
  color: Rgb,
  normal: readonly [number, number, number],
  z: number,
  screenX: number,
  shadow = 0,
): Rgb {
  const { hour, toLight } = stage;
  const facing = Math.max(0, normal[0] * toLight[0] + normal[1] * toLight[1] + normal[2] * toLight[2]) * (1 - shadow);
  const fill = 1.02 + normal[1] * 0.3;
  const part = (i: 0 | 1 | 2) => (color[i] / 255) * (hour.shade[i] * fill + hour.light[i] * 1.12 * facing);
  const bare: Rgb = [part(0), part(1), part(2)];
  const most = Math.max(...bare);
  const soft = most > 190 ? (190 + 60 * (1 - Math.exp((190 - most) / 60))) / most : 1;
  return mix([bare[0] * soft, bare[1] * soft, bare[2] * soft], airColor(stage, screenX), veil(stage, z));
}
