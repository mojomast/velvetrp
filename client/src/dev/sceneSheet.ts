/*
 * Development-only contact sheet of the painted scenes: every look at five hours, desktop or phone crop.
 * Like the map fixture, it never ships. Query: looks=town,forest hours=6.3,12,17.67,19.3,23 names=first|second|both
 * width=1360 height=214 dpr=1.5 place=Old%20Bridge
 */
import type { PlaceLook } from "@velvet/contracts";
import { paintScene } from "../components/rpg/play/scene/paint";

export const SAMPLES: Record<PlaceLook, readonly [string, string]> = {
  town: ["Slake-Head", "Bell Market"],
  indoors: ["Concord Hall", "The Tin Lantern"],
  underground: ["Drowned Gallery", "Crypt of Saint Ode"],
  forest: ["Firemoss Hollow", "Greywood"],
  water: ["The Throttle", "Ship Landing"],
  mountain: ["Ash Pass", "Frostmere Peak"],
  road: ["Old Carter Road", "Long Bridge"],
  works: ["Rolling Furnace", "Deepcut Mine"],
  ruin: ["Fallen Priory", "Broken Watch"],
  sacred: ["Chapel of the Lamp", "Bell Shrine"],
};

const query = new URLSearchParams(location.search);
const list = (name: string, fallback: string) => (query.get(name) ?? fallback).split(",");
const width = Number(query.get("width") ?? 1360);
const height = Number(query.get("height") ?? 214);
const density = Number(query.get("dpr") ?? 1);
const which = query.get("names") ?? "both";
const sheet = document.getElementById("sheet")!;
const make = (w: number, h: number) => new OffscreenCanvas(w, h);

async function run() {
  for (const look of list("looks", Object.keys(SAMPLES).join(",")) as PlaceLook[])
    for (const place of query.get("place")
      ? [query.get("place")!]
      : which === "both"
        ? SAMPLES[look]
        : [SAMPLES[look][which === "first" ? 0 : 1]])
      for (const hour of list("hours", "6.33,12,17.67,19.33,23").map(Number)) {
        const canvas = document.createElement("canvas");
        canvas.style.cssText = `width:${width}px;height:${height}px`;
        const start = performance.now();
        const steps = paintScene(
          canvas,
          { place, look, hour, day: Number(query.get("day") ?? 1), width, height, density },
          make,
        );
        let longest = 0;
        for (;;) {
          const from = performance.now();
          const done = steps.next().done;
          longest = Math.max(longest, performance.now() - from);
          if (done) break;
        }
        const took = performance.now() - start;
        const figure = document.createElement("figure");
        if (query.get("plain") === null)
          figure.append(`${place}, ${look}, ${hour}: ${Math.round(took)} ms, longest step ${Math.round(longest)} ms`);
        figure.append(canvas);
        sheet.append(figure);
        console.log(look, place, hour, Math.round(took), Math.round(longest));
        await new Promise((resolve) => setTimeout(resolve));
      }
  document.body.dataset.done = "true";
}
void run();
