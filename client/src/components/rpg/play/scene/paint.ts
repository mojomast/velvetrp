import type { PlaceLook } from "@velvet/contracts";
import { grain, mixPaints } from "./light";
import { forest, mountain, road, ruin, sacred, town, water, works } from "./outdoors";
import { penOf, setStage, type Canvas, type MakeCanvas, type SceneSpec, type Stage, type Steps } from "./stage";
import { indoors } from "./indoors";
import { underground } from "./underground";

const LOOKS: Record<PlaceLook, (stage: Stage) => Steps> = {
  town,
  indoors,
  underground,
  forest,
  water: (stage) => water(stage),
  mountain,
  road,
  works,
  ruin,
  sacred,
};

/** Paints one picture step by step; run it to its end at once in a worker, or a little at a time on the page. */
export function* paintScene(canvas: Canvas, spec: SceneSpec, makeCanvas: MakeCanvas): Steps {
  canvas.width = Math.round(spec.width * spec.density);
  canvas.height = Math.round(spec.height * spec.density);
  const pen = penOf(canvas);
  pen.scale(spec.density, spec.density);
  pen.imageSmoothingQuality = "high";
  const stage = setStage(spec, pen, makeCanvas);
  mixPaints(makeCanvas);
  yield* LOOKS[spec.look](stage);
  grain(stage);
}
