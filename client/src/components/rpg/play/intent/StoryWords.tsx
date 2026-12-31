import { createContext, useContext, useMemo, type ReactNode } from "react";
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

/** Some of a text's plain words, with the names in them. `before` is what the text said up to here. */
export function StoryWords({ text, before }: { text: string; before: string }) {
  const known = useContext(NamesContext);
  const names = known?.names;
  const parts = useMemo(() => {
    if (!names) return [];
    const seen = new Set(splitByNames(before, names).map((part) => (typeof part === "string" ? "" : part.target.name)));
    return splitByNames(text, names).map((part) => {
      if (typeof part === "string") return { said: part, target: null, first: false };
      const first = !seen.has(part.target.name);
      seen.add(part.target.name);
      return { said: part.said, target: part.target, first };
    });
  }, [text, before, names]);
  if (!known) return <>{text}</>;
  const { intent, stops } = known;
  return (
    <>
      {parts.map(({ said, target, first }, index) => {
        if (!target) return said;
        const { "aria-haspopup": popup, "aria-disabled": disabled, ...press } = intent.bind(target);
        return first ? (
          <button
            type="button"
            className="story-name"
            key={index}
            aria-haspopup={popup}
            aria-disabled={disabled}
            {...press}
            tabIndex={stops ? 0 : -1}
          >
            {said}
          </button>
        ) : (
          <span className="story-name" key={index} {...press} tabIndex={-1}>
            {said}
          </span>
        );
      })}
    </>
  );
}
