import { useId, useRef, useState } from "react";
import type { StoryReplay } from "@velvet/contracts";
import { buildReplay } from "./replayFile";

const toggled = (set: ReadonlySet<number>, one: number): ReadonlySet<number> => {
  const next = new Set(set);
  if (!next.delete(one)) next.add(one);
  return next;
};
const sizeOf = (bytes: number) => `${Math.max(1, Math.round(bytes / 1024))} kB`;

/** Hands a finished file to the browser's own download. */
function download(name: string, file: Blob): void {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

/** Says what will be in the file, lets the player leave things out, and saves it. */
export function SaveReplay({ story }: { story: StoryReplay }) {
  const [turns, setTurns] = useState<ReadonlySet<number>>(new Set());
  const [names, setNames] = useState<ReadonlySet<number>>(new Set());
  const [state, setState] = useState<{ kind: "ready" | "busy" | "failed" } | { kind: "saved"; words: string }>({
    kind: "ready",
  });
  const saving = useRef(false);
  const id = useId();
  const kept = story.turns.length - turns.size;
  const change =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      setState({ kind: "ready" });
    };

  async function save() {
    if (saving.current) return;
    saving.current = true;
    setState({ kind: "busy" });
    try {
      const { name, file } = await buildReplay(story, { turns, names });
      download(name, file);
      setState({ kind: "saved", words: `Saved as ${name}, ${sizeOf(file.size)}. Look in your downloads.` });
    } catch {
      setState({ kind: "failed" });
    }
    saving.current = false;
  }

  return (
    <section className="save-replay" aria-labelledby={`${id}-heading`}>
      <h3 id={`${id}-heading`}>Save the replay</h3>
      <p>
        You get one file that plays the story turn by turn, with its places, rolls and fights. It opens in any browser,
        also without internet.
      </p>
      <p>
        <strong>It holds the players’ own words, as they wrote them.</strong> Whoever has the file can read them. Your
        account names are not in it.
      </p>
      {story.cut && <p>This story is very long, so the file holds only its latest {story.turns.length} turns.</p>}
      {story.heroes.length > 0 && (
        <fieldset>
          <legend>Leave out names</legend>
          {story.heroes.map((hero, index) => (
            <label key={hero.actorId}>
              <input
                type="checkbox"
                checked={names.has(index)}
                onChange={() => change(setNames)(toggled(names, index))}
              />
              Write “a hero” instead of {hero.name}
            </label>
          ))}
        </fieldset>
      )}
      <details>
        <summary>{turns.size ? `Leave out turns (${turns.size} left out)` : "Leave out turns"}</summary>
        <ul>
          {story.turns.map((turn, index) => (
            <li key={index}>
              <label>
                <input
                  type="checkbox"
                  checked={turns.has(index)}
                  onChange={() => change(setTurns)(toggled(turns, index))}
                />
                <span>
                  <b>
                    {index + 1}. {story.heroes[turn.hero]?.name}
                  </b>{" "}
                  {turn.say.length > 130 ? `${turn.say.slice(0, 128).replace(/\s+\S*$/u, "")}…` : turn.say}
                </span>
              </label>
            </li>
          ))}
        </ul>
      </details>
      <button
        type="button"
        className="ending-main"
        disabled={kept < 1 || state.kind === "busy"}
        onClick={() => void save()}
      >
        {state.kind === "busy" ? "Putting it together" : "Save the file"}
      </button>
      <p role="status">
        {kept < 1
          ? "At least one turn has to stay."
          : state.kind === "saved"
            ? state.words
            : state.kind === "failed"
              ? "The file could not be made. Try again in a moment."
              : ""}
      </p>
    </section>
  );
}
