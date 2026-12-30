import { useState, type ReactNode } from "react";
import type { WorldTime } from "@velvet/contracts";
import "./sceneStrip.css";

const FOLDED_KEY = "velvet.scene-strip-folded.v1";

function readFolded(): boolean {
  try {
    return localStorage.getItem(FOLDED_KEY) === "true";
  } catch {
    return false;
  }
}

/** Where and when the story is, over a picture of the place. Folded away it is one line. */
export function SceneStrip({
  place,
  time,
  picture,
  slim = false,
}: {
  place: string | null;
  time: WorldTime | null;
  /** Fills the strip behind the words. Without one, the sky alone shows the time of day. */
  picture?: ReactNode;
  /** Shows only the line, whatever the player chose: the map needs the room. */
  slim?: boolean;
}) {
  const [folded, setFolded] = useState(readFolded);
  const closed = folded || slim;
  return (
    <section className="scene-strip" aria-label="Where you are" data-phase={time?.phase ?? "none"} data-folded={closed}>
      {!closed && picture && (
        <div className="scene-strip-picture" aria-hidden="true">
          {picture}
        </div>
      )}
      <div className="scene-strip-words">
        {place && <h2>{place}</h2>}
        {time && <p className="table-day-time">{`Day ${time.day}, ${time.words}`}</p>}
      </div>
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
