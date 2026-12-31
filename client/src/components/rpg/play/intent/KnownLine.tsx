import { knownLine } from "./pickables";
import { placedPieces } from "./sentence";
import type { SentenceBuilder } from "./useSentenceBuilder";

/** What is known about the pieces before anything is sent, or what is no longer true and the way out of it. */
export function KnownLine({ builder, disabled }: { builder: SentenceBuilder; disabled: boolean }) {
  const { sentence, index } = builder;
  const placed = placedPieces(sentence).filter(({ piece }) => piece.kind !== "open");
  if (!placed.length) return null;
  const gone = placed.find(({ piece }) => builder.stale(piece));
  const line = gone ? { tone: "warn", text: builder.stale(gone.piece)! } : knownLine(sentence, index);
  return (
    <p className="known-line" data-tone={line?.tone}>
      {line?.text}
      {gone && (
        <button type="button" disabled={disabled} onClick={() => builder.removePiece(gone.at)}>
          Take it out
        </button>
      )}
    </p>
  );
}
