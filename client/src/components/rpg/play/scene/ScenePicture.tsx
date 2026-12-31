import { useEffect, useRef, useState } from "react";
import type { PlaceLook, WorldTime } from "@velvet/contracts";
import { css } from "./math";
import { hourAt, hourOfClock, skyColors, stepHour } from "./hours";
import { orderFor, orderKey, paintPicture, pictureFor, type Picture } from "./gallery";
import { guessLook, readDetails } from "./words";
import "./scenePicture.css";

/** Without a clock the picture shows an ordinary afternoon. */
const NO_CLOCK = 14;

export interface SceneView {
  place: string | null;
  time: WorldTime | null;
  /** From the server; without it, a guess from the name. */
  look?: PlaceLook | null;
  description?: string;
  /** An illustration chosen for this scene stands in for the painting. */
  image?: string | null;
}

/** A hollow where the ground sank is seen from above, even where the words also speak of galleries under it. */
export function lookOf({ place, look, description }: Pick<SceneView, "place" | "look" | "description">): PlaceLook {
  const known = look ?? guessLook(place ?? "");
  return known === "underground" && readDetails(place ?? "", description).dish ? "town" : known;
}
export const hourOf = (time: WorldTime | null): number => stepHour(time ? hourOfClock(time.clock) : NO_CLOCK);

/** The sky of this hour as plain colours: there at once, and never replaced by an empty box. */
function firstColors(look: PlaceLook, hour: number): string {
  if (look === "underground") return "linear-gradient(#0c0a12, #2a1b1c 70%, #0c0a12)";
  if (look === "indoors") return "linear-gradient(#1e1618, #4d3a32 60%, #33241f)";
  const now = hourAt(hour);
  const [top, middle, low] = skyColors(now).map((color) => css(color));
  return `linear-gradient(${top}, ${middle} 34%, ${low} 60%, ${css([now.haze[0] * 0.6, now.haze[1] * 0.6, now.haze[2] * 0.6])} 64%, ${css([now.shade[0] * 0.6, now.shade[1] * 0.6, now.shade[2] * 0.6])})`;
}

function Canvas({ picture, fade, onShown }: { picture: Picture; fade: boolean; onShown: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    canvas.width = picture.width;
    canvas.height = picture.height;
    canvas.getContext("2d")?.drawImage(picture, 0, 0);
  }, [picture]);
  return <canvas ref={ref} data-fade={fade} onAnimationEnd={onShown} />;
}

/** The place as it looks at this hour, painted in the background and faded in once it is ready. */
export function ScenePicture({ view, label }: { view: SceneView; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number; density: number } | null>(null);
  const [shown, setShown] = useState<{ key: string; picture: Picture; fade: boolean }[]>([]);
  const [broken, setBroken] = useState<string | null>(null);
  const look = lookOf(view);
  const hour = hourOf(view.time);
  const place = view.place ?? "";
  const image = view.image && view.image !== broken ? view.image : null;

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const measure = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      if (width > 0 && height > 0)
        setSize((last) =>
          last?.width === width && last.height === height
            ? last
            : { width, height, density: window.devicePixelRatio || 1 },
        );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    // While a window is being dragged, the picture at hand stretches; it is painted again afterwards.
    const watcher = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(measure, 250);
    });
    watcher.observe(element);
    return () => {
      clearTimeout(timer);
      watcher.disconnect();
    };
  }, []);

  const order =
    size && place && !image
      ? orderFor({ place, look, hour, day: view.time?.day ?? 1, description: view.description, ...size })
      : null;
  const key = order && orderKey(order);
  const latest = useRef(order);
  latest.current = order;
  useEffect(() => {
    const wish = latest.current;
    if (!wish || !key) return;
    let wanted = true;
    const show = (picture: Picture, fade: boolean) =>
      setShown((last) => [...last.filter((one) => one.key !== key).slice(-1), { key, picture, fade }]);
    const known = pictureFor(wish);
    if (known) show(known, true);
    else
      void paintPicture(wish, () => wanted).then((picture) => {
        if (wanted && picture) show(picture, true);
      });
    return () => {
      wanted = false;
    };
  }, [key]);

  const fire =
    look === "indoors" || look === "underground" || (look === "works" && !readDetails(place, view.description).mine);
  return (
    <div
      ref={box}
      className="scene-picture"
      role="img"
      aria-label={label}
      data-look={look}
      data-ready={Boolean(image) || shown.length > 0}
      style={{ background: firstColors(look, hour) }}
    >
      {image ? (
        <img src={image} alt="" decoding="async" onError={() => setBroken(image)} />
      ) : (
        <>
          {shown.map((one) => (
            <Canvas
              key={one.key}
              picture={one.picture}
              fade={one.fade}
              onShown={() => setShown((last) => (last.at(-1)?.key === one.key ? last.slice(-1) : last))}
            />
          ))}
          {fire && shown.length > 0 && <i className="scene-picture-flicker" />}
        </>
      )}
    </div>
  );
}
