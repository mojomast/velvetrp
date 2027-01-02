import type { CSSProperties } from "react";
import { StoryWords } from "./intent/StoryWords";
import "./conversationText.css";

// Stable across reloads, independent of transcript order. The speaker's name
// remains the primary cue; the theme gives the lightness.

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
/** One colour turned to a hue of its own. The lightness stays, so each hue is readable in every theme. */
export const hueColor = (hue: number): string => `oklch(from var(--speaker) l c ${hue})`;
export const speakerColor = (identity: string): string => hueColor(speakerHue(identity));

export function SpeakerName({ identity, name }: { identity: string; name: string }) {
  return (
    <strong className="conversation-speaker" style={{ "--speaker-color": speakerColor(identity) } as CSSProperties}>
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
  let said = "";
  /** Only the first of each name becomes a button, so each part has to know what was said before it. */
  const words = (part: string, key?: number) => {
    const before = said;
    said += `${part}\n`;
    return <StoryWords text={part} before={before} key={key} />;
  };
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
                    {words(part.slice(1, -1))}
                  </q>
                ) : /^\*[^*]+\*$/u.test(part) ? (
                  <em className="conversation-action" key={partIndex}>
                    {words(part.slice(1, -1))}
                  </em>
                ) : /^\d*d\d+(?:\s*[+-]\s*\d+)?$/u.test(part) ? (
                  <code className="conversation-roll" title="Dice named in the story, not a new roll" key={partIndex}>
                    {part}
                  </code>
                ) : (
                  words(part, partIndex)
                ),
              )}
          </p>
        ))}
    </div>
  );
}
