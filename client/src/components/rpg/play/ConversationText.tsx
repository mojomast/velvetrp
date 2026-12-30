import type { CSSProperties } from "react";
import "./conversationText.css";

// Stable across reloads, independent of transcript order. The speaker's name
// remains the primary cue; the table chooses the matching light/dark palette.

function identityHue(identity: string): number {
  let hash = 0;
  for (const char of identity.normalize("NFKC")) hash = (Math.imul(hash, 31) + char.codePointAt(0)!) >>> 0;
  return hash % 360;
}

const NARRATOR = "dungeon-master";
const NARRATOR_HUE = identityHue(NARRATOR);
/** Nobody else's name may come closer than this to the Dungeon Master's colour. */
const NARRATOR_GAP = 30;

export function speakerHue(identity: string): number {
  const hue = identityHue(identity);
  // The remaining arc is spread over every identity, so that no two hues are merged by the gap.
  return identity === NARRATOR
    ? hue
    : (NARRATOR_HUE + NARRATOR_GAP + Math.round((hue * (360 - 2 * NARRATOR_GAP)) / 360)) % 360;
}
/** The same lightness for every hue, so that each is readable on the paper of its theme. */
export const hueColor = (hue: number, light = false): string => `hsl(${hue} ${light ? "45% 28%" : "75% 78%"})`;
export const speakerColor = (identity: string, light = false): string => hueColor(speakerHue(identity), light);

export function SpeakerName({ identity, name }: { identity: string; name: string }) {
  return (
    <strong
      className="conversation-speaker"
      style={
        {
          "--speaker-color": speakerColor(identity),
          "--speaker-color-light": speakerColor(identity, true),
        } as CSSProperties
      }
    >
      {name}
    </strong>
  );
}

/** Presentation only. Never evaluates HTML/Markdown or infers game mechanics. */
export function ConversationText({
  text,
  kind,
}: {
  text: string;
  kind: "action" | "narration" | "dialogue" | "system";
}) {
  return (
    <div className={`conversation-text text-${kind}`}>
      <span className="conversation-kind">{kind}</span>
      {text
        .split(/\n\s*\n/u)
        .filter(Boolean)
        .map((paragraph, index) => (
          <p key={index}>
            {paragraph
              .split(/("[^"\n]+"|“[^”\n]+”|\*[^*\n]+\*|\b\d*d\d+(?:\s*[+-]\s*\d+)?\b)/u)
              .map((part, partIndex) =>
                /^(?:"[^"\n]+"|“[^”\n]+”)$/u.test(part) ? (
                  <q className="conversation-dialogue" key={partIndex}>
                    {part.slice(1, -1)}
                  </q>
                ) : /^\*[^*]+\*$/u.test(part) ? (
                  <em className="conversation-action" key={partIndex}>
                    {part.slice(1, -1)}
                  </em>
                ) : /^\d*d\d+(?:\s*[+-]\s*\d+)?$/u.test(part) ? (
                  <code className="conversation-roll" title="Dice notation (text, not a new roll)" key={partIndex}>
                    {part}
                  </code>
                ) : (
                  part
                ),
              )}
          </p>
        ))}
    </div>
  );
}
