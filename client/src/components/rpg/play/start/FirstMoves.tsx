import type { ReactNode } from "react";
import type { FirstMove } from "./firstMoves";
import "./start.css";

/**
 * Ready-made first moves. A press puts the words in the composer for the player to send or change; nothing is ever
 * sent by itself.
 */
export function FirstMoves({
  moves,
  disabled = false,
  onPick,
  label = "Ideas for what to do",
  compact = false,
  children,
}: {
  moves: readonly FirstMove[];
  disabled?: boolean;
  onPick: (text: string) => void;
  label?: string;
  /** One slim line above the composer. */
  compact?: boolean;
  /** Stands after the moves, such as a way to the guide. */
  children?: ReactNode;
}) {
  if (!moves.length && !children) return null;
  return (
    <div className="first-moves" data-compact={compact} role="group" aria-label={label}>
      {compact && (
        <span className="first-moves-lead" aria-hidden="true">
          Ideas
        </span>
      )}
      {moves.map(({ label: name, text }) => (
        <button
          type="button"
          className="first-move"
          key={name}
          disabled={disabled}
          title={text}
          onClick={() => onPick(text)}
        >
          {name}
        </button>
      ))}
      {children}
    </div>
  );
}
