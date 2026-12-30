import type { PlaceLook } from "@velvet/contracts";
import { clamp, hex, lerp, mix, smooth, toHex, type Rgb } from "./math";

/** The colours of one moment of the day. */
export interface Hour {
  zenith: Rgb;
  middle: Rgb;
  low: Rgb;
  /** Around the sun or the moon. */
  glow: Rgb;
  /** What falls on things from one side, and what fills their shade. */
  light: Rgb;
  shade: Rgb;
  haze: Rgb;
  cloudLit: Rgb;
  cloudDark: Rgb;
  /** The one colour the page around the picture may borrow. */
  tint: Rgb;
  lamps: number;
  stars: number;
  /** Mist in the hollows. */
  mist: number;
  /** Height of the sun over the horizon in picture heights; below zero it is down. */
  sunHeight: number;
  /** From 0 at the left edge to 1 at the right. */
  sunAcross: number;
  moonAcross: number;
}

type Stop = [
  at: number,
  zenith: string,
  middle: string,
  low: string,
  glow: string,
  light: string,
  shade: string,
  haze: string,
  cloudLit: string,
  cloudDark: string,
  tint: string,
  lamps: number,
  stars: number,
  mist: number,
];

const NIGHT = [
  "#060b20",
  "#101c42",
  "#2c4070",
  "#b9c8f5",
  "#7488c0",
  "#1d284a",
  "#20335e",
  "#7488c0",
  "#0f1836",
  "#2f4f96",
  1,
  1,
  0.7,
] as const;

const STOPS: readonly Stop[] = [
  [0, ...NIGHT],
  [4, ...NIGHT],
  [
    5.2,
    "#172550",
    "#50598c",
    "#d99a98",
    "#ffb79a",
    "#b98a9c",
    "#36416c",
    "#76769c",
    "#e0a0a2",
    "#3a4270",
    "#84659c",
    0.9,
    0.45,
    1,
  ],
  [
    6.3,
    "#355089",
    "#9b8db4",
    "#ffc7a0",
    "#ffdba8",
    "#ffc294",
    "#5c638e",
    "#cfa3ae",
    "#ffd3ba",
    "#75709c",
    "#cf8790",
    0.55,
    0.05,
    1,
  ],
  [
    8.2,
    "#4582bb",
    "#98c2dc",
    "#f3e8d0",
    "#fff0cc",
    "#ffeac6",
    "#7088a6",
    "#c0d2dc",
    "#fffaf0",
    "#9db5ca",
    "#8fb0c4",
    0,
    0,
    0.45,
  ],
  [
    12.5,
    "#3a7ab6",
    "#84b8d8",
    "#dbe8e6",
    "#fff8e2",
    "#fff0d2",
    "#64799c",
    "#a3c3da",
    "#ffffff",
    "#a3bacd",
    "#8bb0c2",
    0,
    0,
    0.1,
  ],
  [
    15.6,
    "#437cb0",
    "#9cbfd2",
    "#f3e3c2",
    "#ffefc4",
    "#ffe8ba",
    "#7487a4",
    "#cbcfca",
    "#fff6e2",
    "#9fafc2",
    "#a8b4a4",
    0,
    0,
    0.15,
  ],
  [
    17.6,
    "#335c9c",
    "#c4a6a6",
    "#ffc878",
    "#ffdc94",
    "#ffbe6a",
    "#565c8c",
    "#d3a99c",
    "#ffdfb4",
    "#857f9e",
    "#d69a5a",
    0.25,
    0,
    0.35,
  ],
  [
    19.2,
    "#20285a",
    "#8e4c76",
    "#ff9550",
    "#ffc074",
    "#ff9e5c",
    "#453d68",
    "#b96a7a",
    "#ffae80",
    "#533f6e",
    "#d2673c",
    0.95,
    0.1,
    0.6,
  ],
  [
    20.4,
    "#101940",
    "#3e3868",
    "#c96c68",
    "#ff9a68",
    "#a0708c",
    "#2a2e58",
    "#5c4c78",
    "#c07c8c",
    "#2a2a54",
    "#7a4c8a",
    1,
    0.5,
    0.7,
  ],
  [21.6, ...NIGHT],
  [24, ...NIGHT],
];

const SUNRISE = 5.75;
const SUNSET = 19.75;

/** Reads "17:45" as 17.75. */
export function hourOfClock(clock: string): number {
  const [hours, minutes] = clock.split(":").map(Number);
  return Number.isFinite(hours) ? (hours! + (minutes || 0) / 60) % 24 : 12;
}

/** Pictures change in steps of twenty minutes; in between, the one already painted stays. */
export const stepHour = (hour: number): number => (Math.round(hour * 3) / 3) % 24;

export function hourAt(hour: number): Hour {
  const next = STOPS.findIndex(([at]) => at > hour);
  const b = STOPS[next < 1 ? 1 : next]!;
  const a = STOPS[(next < 1 ? 1 : next) - 1]!;
  const t = clamp((hour - a[0]) / (b[0] - a[0]));
  const color = (i: number) => mix(hex(a[i] as string), hex(b[i] as string), t);
  const number = (i: number) => lerp(a[i] as number, b[i] as number, t);
  const day = (hour - SUNRISE) / (SUNSET - SUNRISE);
  const sinceDusk = (hour - SUNSET + 24) % 24;
  return {
    zenith: color(1),
    middle: color(2),
    low: color(3),
    glow: color(4),
    light: color(5),
    shade: color(6),
    haze: color(7),
    cloudLit: color(8),
    cloudDark: color(9),
    tint: color(10),
    lamps: number(11),
    stars: number(12),
    mist: number(13),
    sunHeight: day > -0.1 && day < 1.1 ? Math.sin(day * Math.PI) * 0.95 : -0.4,
    sunAcross: lerp(0.3, 0.82, smooth(0, 1, day)),
    moonAcross: lerp(0.27, 0.45, clamp(sinceDusk / 10)),
  };
}

/** The sky as plain colours from top to horizon: what stands there until the picture is painted. */
export const skyColors = (hour: Hour): readonly [Rgb, Rgb, Rgb] => [hour.zenith, hour.middle, hour.low];

const INSIDE: Rgb = [214, 128, 66];

/** The colour of the hour, for the page around the picture. Under a roof the lamps have most of the say. */
export function sceneTint(look: PlaceLook, hour: number): string {
  const tint = hourAt(hour).tint;
  return toHex(look === "indoors" || look === "underground" ? mix(tint, INSIDE, 0.65) : tint);
}
