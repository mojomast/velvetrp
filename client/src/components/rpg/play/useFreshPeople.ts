import { useEffect, useRef, useState } from "react";
import type { TableView } from "@velvet/contracts";

export type Fresh = "arrived" | "changed";

const SHOWN_FOR = 8_000;

/**
 * Who has just walked in, or feels differently than a moment ago. Nobody is marked on arrival at a place, or when the
 * viewer changes hero: then everybody is new, and marking them all would say nothing.
 */
export function useFreshPeople(view: TableView | null): ReadonlyMap<string, Fresh> {
  const before = useRef<{ scope: string; feelings: Map<string, string> } | null>(null);
  const [marks, setMarks] = useState<ReadonlyMap<string, Fresh>>(new Map());
  useEffect(() => {
    if (!view) return;
    const scope = `${view.party.find((member) => member.you)?.actorId ?? ""}:${view.scene?.place ?? ""}`;
    const feelings = new Map<string, string>([
      ...view.here.map((person) => [person.name, person.attitude] as const),
      ...view.followers.map((follower) => [follower.name, follower.feeling] as const),
    ]);
    const known = before.current?.scope === scope ? before.current.feelings : null;
    before.current = { scope, feelings };
    if (!known) {
      setMarks((current) => (current.size ? new Map() : current));
      return;
    }
    const found = new Map<string, Fresh>();
    for (const [name, feeling] of feelings)
      if (!known.has(name)) found.set(name, "arrived");
      else if (known.get(name) !== feeling) found.set(name, "changed");
    if (found.size) setMarks(found);
  }, [view]);
  useEffect(() => {
    if (!marks.size) return;
    const timer = window.setTimeout(() => setMarks(new Map()), SHOWN_FOR);
    return () => window.clearTimeout(timer);
  }, [marks]);
  return marks;
}

/** Said once to a screen reader when somebody is marked. */
export function freshWords(marks: ReadonlyMap<string, Fresh>): string {
  return [...marks]
    .map(([name, fresh]) => (fresh === "arrived" ? `${name} is here now.` : `${name} feels differently about you.`))
    .join(" ");
}
