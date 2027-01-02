import { useEffect, useId, useRef } from "react";
import { setStoryPhase, setTheme, useTheme, type Light, type ThemeChoice } from "./theme";
import "./themeControls.css";

const CHOICES: readonly { id: ThemeChoice; label: string; hint: string; shows: readonly Light[] }[] = [
  { id: "light", label: "Light", hint: "Paper by day", shows: ["light"] },
  { id: "dark", label: "Dark", hint: "Ink by lamplight", shows: ["dark"] },
  { id: "device", label: "Same as device", hint: "Changes when your device does", shows: ["light", "dark"] },
  { id: "story", label: "With the story", hint: "Dark after dusk in the game", shows: ["light", "dark"] },
];

function Icon({ name }: { name: "sun" | "moon" }) {
  return (
    <svg className="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
      {name === "sun" ? (
        <path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5" />
      ) : (
        <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" />
      )}
    </svg>
  );
}

/** The quick button in a bar: from what is on the screen to the other one. */
export function ThemeButton({ className = "" }: { className?: string }) {
  const { light } = useTheme();
  const other: Light = light === "dark" ? "light" : "dark";
  const label = `Switch to ${other} colours`;
  return (
    <button
      type="button"
      className={`theme-button ${className}`}
      aria-label={label}
      title={label}
      onClick={() => setTheme({ choice: other })}
    >
      <Icon name={other === "dark" ? "moon" : "sun"} />
    </button>
  );
}

/** A small page in the colours of the choice; one that changes shows both sides. */
function Preview({ id, shows }: { id: ThemeChoice; shows: readonly Light[] }) {
  return (
    <span className="theme-preview" data-count={shows.length} aria-hidden="true">
      {shows.map((light) => (
        <span className="theme-preview-page" data-light={light} key={light}>
          <span className="theme-preview-bar">
            {id === "story" && <Icon name={light === "dark" ? "moon" : "sun"} />}
          </span>
          <span className="theme-preview-name" />
          <span className="theme-preview-line" />
          <span className="theme-preview-line" />
          <span className="theme-preview-action" />
        </span>
      ))}
    </span>
  );
}

export function ThemePicker() {
  const { choice, highContrast } = useTheme();
  const name = useId();
  return (
    <fieldset className="theme-picker">
      <legend>Colours</legend>
      <div className="theme-choices">
        {CHOICES.map(({ id, label, hint, shows }) => (
          <label className="theme-choice" key={id}>
            <input
              type="radio"
              name={name}
              value={id}
              aria-label={label}
              aria-describedby={`${name}-${id}`}
              checked={choice === id}
              onChange={() => setTheme({ choice: id })}
            />
            <Preview id={id} shows={shows} />
            <span className="theme-choice-label">{label}</span>
            <small id={`${name}-${id}`}>{hint}</small>
          </label>
        ))}
      </div>
      <label className="theme-contrast">
        <input
          type="checkbox"
          role="switch"
          checked={highContrast}
          onChange={(event) => setTheme({ contrast: event.target.checked })}
        />
        <span>
          High contrast<small>Stronger words and lines, light or dark</small>
        </span>
      </label>
    </fieldset>
  );
}

/** For the bars outside the play screen: the quick button, and the way to every choice. */
export function ThemeControls() {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  return (
    <span className="theme-controls">
      <ThemeButton />
      <button type="button" className="ghost" onClick={() => dialog.current?.showModal()}>
        Appearance
      </button>
      <dialog ref={dialog} className="theme-dialog" aria-labelledby={heading}>
        <header>
          <h2 id={heading}>Appearance</h2>
          <button type="button" className="ghost" onClick={() => dialog.current?.close()}>
            Close
          </button>
        </header>
        <ThemePicker />
      </dialog>
    </span>
  );
}

/** Lets the theme follow the hour in the story, and only while no turn is under way. */
export function StoryLight({
  phase,
  settled,
}: {
  phase: "dawn" | "day" | "evening" | "night" | undefined;
  settled: boolean;
}) {
  useEffect(() => {
    if (phase && settled) setStoryPhase(phase);
  }, [phase, settled]);
  return null;
}
