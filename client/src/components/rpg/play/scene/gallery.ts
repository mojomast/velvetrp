import type { PlaceLook } from "@velvet/contracts";
import { stepHour } from "./hours";
import { paintScene } from "./paint";
import type { PaintAnswer, PaintRequest } from "./scene.worker";
import type { SceneSpec } from "./stage";
import { readDetails } from "./words";

/** What the page knows about a picture. */
export interface SceneWish {
  place: string;
  look: PlaceLook;
  hour: number;
  day: number;
  width: number;
  height: number;
  density: number;
  /** What is said of the place, searched for things that stand there and for cold and drought. */
  description?: string;
}
export type Picture = ImageBitmap | HTMLCanvasElement;

/** The painter's order: only what changes the picture is left in it, so that equal pictures have equal keys. */
export function orderFor(wish: SceneWish): SceneSpec {
  const hour = stepHour(wish.hour);
  return {
    place: wish.place,
    look: wish.look,
    hour,
    // The day shows only in the phase of the moon.
    day: hour < 5.5 || hour > 20 ? wish.day % 28 : 0,
    width: Math.min(2560, Math.max(360, Math.round(wish.width))),
    height: Math.round(wish.height),
    density: Math.min(2, Math.max(1, wish.density)),
    details: readDetails(wish.place, wish.description),
  };
}
export const orderKey = ({ details, ...order }: SceneSpec): string =>
  JSON.stringify([...Object.values(order), ...Object.entries(details).flatMap(([name, there]) => (there ? name : []))]);

const KEEP = 6;
const kept = new Map<string, Picture>();
/** A picture painted earlier, if it is still at hand. */
export function pictureFor(order: SceneSpec): Picture | null {
  const key = orderKey(order);
  const picture = kept.get(key);
  if (!picture) return null;
  kept.delete(key);
  kept.set(key, picture);
  return picture;
}
function keep(order: SceneSpec, picture: Picture): Picture {
  kept.set(orderKey(order), picture);
  // The oldest is left to the garbage collector: a canvas may still be drawing it.
  while (kept.size > KEEP) kept.delete(kept.keys().next().value!);
  return picture;
}
export const forgetPictures = (): void => kept.clear();

let painter: Worker | null = null;
let noWorker = false;
let nextId = 1;
let idle: ReturnType<typeof setTimeout> | undefined;
const waiting = new Map<number, { done: (picture: Picture) => void; failed: () => void }>();

function dismiss(): void {
  painter?.terminate();
  painter = null;
}

function worker(): Worker | null {
  if (noWorker || typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined") return null;
  if (painter) return painter;
  try {
    painter = new Worker(new URL("./scene.worker.ts", import.meta.url), { type: "module" });
  } catch {
    noWorker = true;
    return null;
  }
  painter.onmessage = ({ data }: MessageEvent<PaintAnswer>) => {
    const one = waiting.get(data.id);
    waiting.delete(data.id);
    if ("picture" in data) one?.done(data.picture);
    else {
      // This browser's worker cannot draw; the page itself takes over from here.
      noWorker = true;
      one?.failed();
    }
    clearTimeout(idle);
    if (waiting.size === 0) idle = setTimeout(dismiss, 20_000);
  };
  painter.onerror = () => {
    noWorker = true;
    dismiss();
    const all = [...waiting.values()];
    waiting.clear();
    for (const one of all) one.failed();
  };
  return painter;
}

/** Slices of a few milliseconds, only while the page has nothing better to do. */
async function paintOnPage(order: SceneSpec, wanted: () => boolean): Promise<Picture | null> {
  const canvas = document.createElement("canvas");
  const steps = paintScene(canvas, order, (width, height) => {
    const made = document.createElement("canvas");
    made.width = width;
    made.height = height;
    return made;
  });
  const rest = () =>
    new Promise<void>((go) => {
      if (typeof requestIdleCallback === "function") requestIdleCallback(() => go(), { timeout: 400 });
      else setTimeout(go, 16);
    });
  for (;;) {
    await rest();
    if (!wanted()) return null;
    const until = performance.now() + 7;
    do if (steps.next().done) return canvas;
    while (performance.now() < until);
  }
}

/** Paints a picture away from the page's own work. Answers null when it is no longer wanted or cannot be painted. */
export async function paintPicture(order: SceneSpec, wanted: () => boolean): Promise<Picture | null> {
  const known = pictureFor(order);
  if (known) return known;
  const hand = worker();
  if (hand) {
    const picture = await new Promise<Picture | null>((resolve) => {
      const id = nextId;
      nextId += 1;
      clearTimeout(idle);
      waiting.set(id, { done: resolve, failed: () => resolve(null) });
      hand.postMessage({ id, spec: order } satisfies PaintRequest);
    });
    if (picture) return keep(order, picture);
  }
  if (!wanted()) return null;
  try {
    const picture = await paintOnPage(order, wanted);
    return picture && keep(order, picture);
  } catch {
    // The plain sky stays.
    return null;
  }
}
