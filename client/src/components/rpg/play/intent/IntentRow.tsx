import { useRef, useState } from "react";
import { rowActs } from "./pickables";
import type { RowAct } from "./sentenceStarts";
import type { SentenceBuilder } from "./useSentenceBuilder";

const LABELS: Record<RowAct, string> = {
  attack: "Attack",
  trick: "Trick",
  magic: "Magic",
  use: "Use a thing",
  talk: "Talk",
  sneak: "Sneak",
  search: "Search",
  help: "Help a friend",
};
const HIDDEN_KEY = "velvet.intent-row-hidden.v1";
/** Whether the player has put the row away. Remembered for this device. */
export function useRowHidden(): [boolean, (hidden: boolean) => void] {
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(HIDDEN_KEY) === "true";
    } catch {
      return false;
    }
  });
  return [
    hidden,
    (next) => {
      setHidden(next);
      try {
        if (next) localStorage.setItem(HIDDEN_KEY, "true");
        else localStorage.removeItem(HIDDEN_KEY);
      } catch {
        /* best effort */
      }
    },
  ];
}

/** Ways to begin, by what is possible at this moment. One stop for the Tab key; the arrows move inside. */
export function IntentRow({
  builder,
  disabled,
  onHide,
}: {
  builder: SentenceBuilder;
  disabled: boolean;
  onHide: () => void;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [stop, setStop] = useState(0);
  const acts = rowActs(builder.index);
  if (!acts.length) return null;
  const fight = Boolean(builder.index.view?.fight);
  const again = fight && !builder.sentence.text ? builder.again : null;
  const names = again?.pieces.flatMap((piece) => (piece.kind === "open" ? [] : [piece.name]));
  const count = acts.length + (again ? 1 : 0) + 1;
  const tab = (index: number) => ({
    tabIndex: index === Math.min(stop, count - 1) ? 0 : -1,
    onFocus: () => setStop(index),
  });
  const first = again ? 1 : 0;
  return (
    <div
      ref={rowRef}
      className="intent-row"
      role="toolbar"
      aria-label="Ways to begin"
      onKeyDown={(event) => {
        const buttons = [...(rowRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
        const now = buttons.findIndex((button) => button === document.activeElement);
        const next =
          event.key === "ArrowRight"
            ? now + 1
            : event.key === "ArrowLeft"
              ? now - 1
              : event.key === "Home"
                ? 0
                : event.key === "End"
                  ? buttons.length - 1
                  : null;
        if (next === null || now < 0) return;
        event.preventDefault();
        buttons[(next + buttons.length) % buttons.length]?.focus();
      }}
    >
      {again && (
        <button type="button" disabled={disabled} data-first="true" onClick={builder.writeAgain} {...tab(0)}>
          Again <small>{[...new Set(names)].slice(0, 2).join(", ")}</small>
        </button>
      )}
      {acts.map((act, index) => (
        <button
          type="button"
          key={act}
          disabled={disabled}
          data-first={(fight && !again && index === 0) || undefined}
          onClick={() => builder.writeAct(act)}
          {...tab(index + first)}
        >
          {LABELS[act]}
        </button>
      ))}
      <button
        type="button"
        className="intent-row-hide"
        aria-label="Hide the ways to begin"
        title="Hide the ways to begin"
        onClick={onHide}
        {...tab(count - 1)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m7 7 10 10M17 7 7 17" />
        </svg>
      </button>
    </div>
  );
}
