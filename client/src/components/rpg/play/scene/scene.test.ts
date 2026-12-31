import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PlaceLook } from "@velvet/contracts";
import { forgetPictures, orderFor, orderKey, paintPicture, pictureFor } from "./gallery";
import { hourOfClock, sceneTint, stepHour } from "./hours";
import { paintScene } from "./paint";
import { moonAge } from "./sky";
import type { Canvas } from "./stage";
import { lookOf } from "./ScenePicture";
import { guessLook, readDetails } from "./words";

const LOOKS: PlaceLook[] = [
  "town",
  "indoors",
  "underground",
  "forest",
  "water",
  "mountain",
  "road",
  "works",
  "ruin",
  "sacred",
];

/** A canvas that draws nothing and sums up everything it is told, numbers and colours and pixels alike. */
function ledger() {
  let sum = 2166136261;
  let broken = 0;
  const note = (value: unknown): void => {
    if (typeof value === "number") {
      if (!Number.isFinite(value)) broken += 1;
      sum = Math.imul(sum ^ Math.round(value * 1000), 16777619);
    } else if (typeof value === "string") for (const char of value) sum = Math.imul(sum ^ char.charCodeAt(0), 16777619);
    else if (value && typeof value === "object" && "data" in value) {
      const { data } = value as ImageData;
      for (let i = 0; i < data.length; i += 97) sum = Math.imul(sum ^ data[i]!, 16777619);
    }
  };
  const make = (width: number, height: number): Canvas => {
    const canvas = { width, height } as Record<string, unknown>;
    const picture = (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });
    const fill = { addColorStop: (at: number, color: string) => (note(at), note(color)) };
    const pen = new Proxy({ globalAlpha: 1 } as Record<string, unknown>, {
      get: (own, name: string) => {
        if (name === "canvas") return canvas;
        if (name === "createImageData") return picture;
        if (name === "getImageData") return (_x: number, _y: number, w: number, h: number) => picture(w, h);
        if (name.endsWith("Gradient")) return (...values: unknown[]) => (values.forEach(note), fill);
        return name in own ? own[name] : (...values: unknown[]) => (note(name), values.forEach(note));
      },
      set: (own, name: string, value) => {
        note(value);
        own[name] = value;
        return true;
      },
    });
    canvas.getContext = () => pen;
    return canvas as unknown as Canvas;
  };
  return { make, result: () => ({ sum, broken }) };
}

function paint(place: string, look: PlaceLook, hour: number, width = 360, description?: string) {
  const book = ledger();
  const order = orderFor({ place, look, hour, day: 3, width, height: 168, density: 1, description });
  for (const _ of paintScene(book.make(1, 1), order, book.make));
  return book.result();
}

it("paints every look at every time of day, without a number going astray", () => {
  for (const look of LOOKS)
    for (const hour of [0, 6.33, 12, 19.33, 21])
      expect({ look, hour, broken: paint("Slake", look, hour).broken }).toEqual({ look, hour, broken: 0 });
}, 60_000);

it("always gives the same place the same picture, and another place another one", () => {
  const first = paint("Rolling Furnace", "works", 17.67);
  expect(paint("Rolling Furnace", "works", 17.67)).toEqual(first);
  expect(paint("Cold Furnace", "works", 17.67)).not.toEqual(first);
  expect(paint("Rolling Furnace", "works", 23)).not.toEqual(first);
});

it("paints a place for each word that puts something in it", () => {
  for (const [place, look] of [
    ["Bell Market", "town"],
    ["Old Bridge", "town"],
    ["Ship Landing", "water"],
    ["North Gate", "town"],
    ["Well Tower", "road"],
    ["Deepcut Mine", "works"],
    ["Crypt of Ode", "underground"],
    ["Blind Cavern", "underground"],
    ["Frost Pass", "mountain"],
    ["Dune Road", "road"],
    ["The Library", "indoors"],
    ["The Tin Lantern", "indoors"],
  ] as const)
    expect(paint(place, look, 20, 1000).broken, place).toBe(0);
}, 60_000);

it("reads snow only where the words say that it is cold", () => {
  expect(readDetails("Slake-Head").cold).toBe(false);
  expect(readDetails("Slake-Head", "Deep snow lies in the lanes.").cold).toBe(true);
  expect(readDetails("Frostmere").cold).toBe(true);
  expect(readDetails("The Priceless Goat", "An ice merchant works here.").cold).toBe(false);
  expect(readDetails("Harbour", "Sand and gravel are sold here.").dry).toBe(false);
});

const SLAKE =
  "A stone apron rings a wide subsidence dish where the first galleries were opened; the ground here has shifted " +
  "enough that doorframes no longer sit true and the bell-post leans on a fresh brace.";

it("takes from a description only what it says is here now", () => {
  expect(readDetails("Slake-Head", SLAKE)).toMatchObject({
    dish: true,
    post: true,
    bell: true,
    aslant: true,
    tower: false,
  });
  expect(readDetails("Slake", "A stone bridge crosses the river, and a tower guards it.")).toMatchObject({
    bridge: true,
    tower: true,
  });
  for (const words of [
    "The tower burned down and is gone.",
    "The road leads to a castle, a day away.",
    "People say a lighthouse stood here once.",
    "A village without a well, a market or a gatehouse.",
    "Shafts of light fall between the houses.",
    "Quiet lanes, as well as gardens.",
  ])
    expect(
      Object.entries(readDetails("Slake", words)).filter(([, there]) => there),
      words,
    ).toEqual([]);
});

it("paints the place its description tells of, on a wide screen and on a phone", () => {
  for (const width of [390, 1000]) {
    const told = paint("Slake-Head", "town", 20, width, SLAKE);
    expect(told.broken).toBe(0);
    expect(told).not.toEqual(paint("Slake-Head", "town", 20, width));
  }
  // Galleries under a hollow do not take the picture below ground; galleries alone do.
  expect(lookOf({ place: "Slake-Head", look: "underground", description: SLAKE })).toBe("town");
  expect(lookOf({ place: "Slake-Head", look: "underground", description: "A gallery." })).toBe("underground");
});

it("guesses a look from a name, and a town from nothing", () => {
  expect(guessLook("Rolling Furnace")).toBe("works");
  expect(guessLook("Drowned Gallery")).toBe("underground");
  expect(guessLook("Concord Hall")).toBe("indoors");
  expect(guessLook("Slake")).toBe("town");
});

it("changes in steps of twenty minutes, and with the moon only at night", () => {
  expect(hourOfClock("17:45")).toBe(17.75);
  expect(stepHour(23.95)).toBe(0);
  const wish = { place: "Slake", look: "town", width: 1360, height: 214, density: 1, day: 1 } as const;
  const key = (more: object) => orderKey(orderFor({ ...wish, hour: 12, ...more }));
  expect(key({ hour: 12.1 })).toBe(key({}));
  expect(key({ hour: 12.4 })).not.toBe(key({}));
  expect(key({ day: 2 })).toBe(key({}));
  expect(key({ hour: 23, day: 2 })).not.toBe(key({ hour: 23 }));
  expect(key({ description: "A quiet lane." })).toBe(key({}));
  expect(key({ description: "A tower stands here." })).not.toBe(key({}));
  expect(orderFor({ ...wish, hour: 12, width: 5000, density: 3 })).toMatchObject({ width: 2560, density: 2 });
  expect(moonAge(1)).toBeLessThan(0.5);
  expect(moonAge(29)).toBe(moonAge(1));
});

it("tells the page the colour of the hour", () => {
  for (const look of LOOKS) expect(sceneTint(look, 19)).toMatch(/^#[0-9a-f]{6}$/);
  expect(sceneTint("town", 12)).not.toBe(sceneTint("town", 23));
});

const order = orderFor({ place: "Slake", look: "town", hour: 12, day: 1, width: 360, height: 168, density: 1 });
beforeEach(() => forgetPictures());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("paints on the page itself where there is no worker, and keeps the picture", async () => {
  const book = ledger();
  const create = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation((name: string) =>
    name === "canvas" ? (book.make(1, 1) as HTMLCanvasElement) : create(name),
  );
  const picture = await paintPicture(order, () => true);
  expect(picture).not.toBeNull();
  expect(pictureFor(order)).toBe(picture);
  expect(await paintPicture(order, () => true)).toBe(picture);
});

it("stops when the picture is no longer wanted, and leaves the plain sky where nothing can draw", async () => {
  expect(await paintPicture(order, () => false)).toBeNull();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  expect(await paintPicture(order, () => true)).toBeNull();
  expect(pictureFor(order)).toBeNull();
});

it("takes the page's own brush when the worker fails", async () => {
  class Broken {
    onerror: (() => void) | null = null;
    onmessage = null;
    terminate() {}
    postMessage() {
      setTimeout(() => this.onerror?.());
    }
  }
  vi.stubGlobal("Worker", Broken);
  vi.stubGlobal("OffscreenCanvas", class {});
  const book = ledger();
  const create = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation((name: string) =>
    name === "canvas" ? (book.make(1, 1) as HTMLCanvasElement) : create(name),
  );
  expect(await paintPicture(order, () => true)).not.toBeNull();
});
