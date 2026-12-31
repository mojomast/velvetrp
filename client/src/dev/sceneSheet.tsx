/*
 * Development-only contact sheet of the painted scenes: every look at five hours, desktop or phone crop.
 * Like the map fixture, it never ships. Query: looks=town,forest hours=6.3,12,17.67,19.3,23 names=first|second|both
 * With table=1 it shows the play screen itself with three heroes instead, and window.showScene(props) changes the scene.
 * width=1360 height=214 dpr=1.5 place=Old%20Bridge
 */
import { createRef } from "react";
import { flushSync } from "react-dom";
import ReactDOM from "react-dom/client";
import type { PlaceLook } from "@velvet/contracts";
import "../styles.css";
import { AdventureTable } from "../components/rpg/play/AdventureTable";
import { DEFAULT_CAMPAIGN_WORKBENCH_PREFERENCES } from "../components/rpg/play/campaignWorkbenchPreferences";
import type { SceneHero } from "../components/rpg/play/scene/SceneHeroes";
import type { SceneView } from "../components/rpg/play/scene/ScenePicture";
import { orderFor } from "../components/rpg/play/scene/gallery";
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
const description = query.get("description") ?? undefined;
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
          orderFor({ place, look, hour, day: Number(query.get("day") ?? 1), width, height, density, description }),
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

/** The play screen around the picture, with a few words of story: enough to judge the bar, the shade and the fade. */
function table() {
  const root = ReactDOM.createRoot(sheet);
  document.documentElement.dataset.theme = query.get("theme") ?? "dark";
  const heading = createRef<HTMLHeadingElement>();
  const ignore = () => undefined;
  const show = (scene: SceneView & { heroes?: readonly SceneHero[] }, view: "story" | "map" = "story") =>
    flushSync(() =>
      root.render(
        <AdventureTable
          headingRef={heading as React.RefObject<HTMLHeadingElement>}
          campaignName="The Sintermark"
          scene={scene}
          role="Player"
          status={{ lead: "Your turn, Orra.", rest: "Wren and Tessel have acted." }}
          view={view}
          onView={ignore}
          tools={["character", "context", "dice", "help"]}
          activeTool={null}
          onTool={ignore}
          onBack={ignore}
          exitDisabled={false}
          story={
            <div className="campaign-replay" style={{ font: "17px/1.6 Georgia, serif" }}>
              <p>You go in low, shortsword reversed, and the crosspiece slips clean under his hilt.</p>
              <p>The blade tears out of his fist and clatters away across the yard stone.</p>
            </div>
          }
          map={null}
          composer={<textarea aria-label="What does Orra do?" style={{ width: "100%" }} />}
          companion={<p>Here now</p>}
          tableControls={null}
          campaignNav={null}
          preferences={DEFAULT_CAMPAIGN_WORKBENCH_PREFERENCES}
          onPreferences={ignore}
        />,
      ),
    );
  Object.assign(window, { showScene: show, sceneSamples: SAMPLES });
  const place = query.get("place") ?? "Rolling Furnace";
  show({
    place,
    time: { day: 1, clock: query.get("clock") ?? "17:40", words: "late afternoon", phase: "day" },
    look: (query.get("look") as PlaceLook | null) ?? undefined,
    heroes: [
      { actorId: "orra", name: "Orra Staple", place },
      { actorId: "tessel", name: "Tessel Venn", place },
      { actorId: "brannoch", name: "Brannoch Oake", place },
      { actorId: "wren", name: "Wren Tallow", place: "Concord Hall" },
    ],
  });
}

if (query.get("table")) table();
else void run();
