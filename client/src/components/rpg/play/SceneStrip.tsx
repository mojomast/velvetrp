import { useState } from "react";
import { SceneHeroes, sceneLabel, type SceneHero } from "./scene/SceneHeroes";
import { ScenePicture, type SceneView } from "./scene/ScenePicture";
import "./sceneStrip.css";

const FOLDED_KEY = "velvet.scene-strip-folded.v1";

function readFolded(): boolean {
  try {
    return localStorage.getItem(FOLDED_KEY) === "true";
  } catch {
    return false;
  }
}

/** Where and when the story is, over a picture of the place. Folded away, a slim strip of the same picture is left. */
export function SceneStrip({
  place,
  time,
  look,
  description,
  image,
  heroes = [],
  slim = false,
}: SceneView & {
  /** The party, with the place of each where it is known. */
  heroes?: readonly SceneHero[];
  /** Shows only the line, whatever the player chose: the map needs the room. */
  slim?: boolean;
}) {
  const [folded, setFolded] = useState(readFolded);
  const closed = folded || slim;
  return (
    <section className="scene-strip" aria-label="Where you are" data-folded={closed}>
      {(place || time) && (
        <div className="scene-strip-picture">
          <ScenePicture
            view={{ place, time, look, description, image }}
            label={sceneLabel(place, time?.words ?? null, heroes)}
          />
        </div>
      )}
      <div className="scene-strip-words">
        {place && <h2>{place}</h2>}
        {time && <p className="table-day-time">{`Day ${time.day}, ${time.words}`}</p>}
      </div>
      {!closed && <SceneHeroes heroes={heroes} place={place} />}
      {!slim && (
        <button
          type="button"
          className="scene-strip-fold"
          aria-expanded={!folded}
          aria-label={folded ? "Show the scene picture" : "Hide the scene picture"}
          title={folded ? "Show the scene picture" : "Hide the scene picture"}
          onClick={() => {
            setFolded(!folded);
            try {
              localStorage.setItem(FOLDED_KEY, String(!folded));
            } catch {
              /* It stays folded until the page is left. */
            }
          }}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d={folded ? "m6 9 6 6 6-6" : "m6 15 6-6 6 6"} />
          </svg>
        </button>
      )}
    </section>
  );
}
