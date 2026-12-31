import { createContext, useContext, type ReactNode } from "react";
import { splitByNames, type StoryName } from "./pickables";
import { useIntentContext, type IntentContextValue } from "./useIntent";

interface Names {
  intent: IntentContextValue;
  names: readonly StoryName[];
  /** Whether the Tab key stops at the names here. */
  stops: boolean;
}
const NamesContext = createContext<Names | null>(null);

/**
 * Makes the names in a finished turn pressable. Only the newest turn puts them in the way of the Tab key, and there
 * only the first of each name; everywhere else they are reached with the pointer, and the same people stand beside
 * the story and behind "@".
 */
export function PressableNames({
  stops = false,
  off = false,
  children,
}: {
  stops?: boolean;
  /** While it is still being told. */
  off?: boolean;
  children: ReactNode;
}) {
  const intent = useIntentContext();
  const names = intent?.builder.actorId ? intent.builder.names : [];
  return (
    <NamesContext.Provider value={intent && !off && names.length ? { intent, names, stops } : null}>
      {children}
    </NamesContext.Provider>
  );
}

/** A paragraph's plain words, with the names in them. `seen` holds the names this text has had already. */
export function StoryWords({ text, seen }: { text: string; seen: Set<string> }) {
  const known = useContext(NamesContext);
  if (!known) return <>{text}</>;
  const { intent, names, stops } = known;
  return (
    <>
      {splitByNames(text, names).map((part, index) => {
        if (typeof part === "string") return part;
        const first = !seen.has(part.target.name);
        seen.add(part.target.name);
        const { "aria-haspopup": popup, ...press } = intent.bind(part.target);
        return first ? (
          <button
            type="button"
            className="story-name"
            key={index}
            aria-haspopup={popup}
            aria-disabled={!intent.ready || undefined}
            {...press}
            tabIndex={stops ? 0 : -1}
          >
            {part.said}
          </button>
        ) : (
          <span className="story-name" key={index} {...press} tabIndex={-1}>
            {part.said}
          </span>
        );
      })}
    </>
  );
}
