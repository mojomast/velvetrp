import type { WorldStateProjection } from "@velvet/contracts";

type Fact = WorldStateProjection["facts"][number];
type Status = WorldStateProjection["statuses"][number];

export interface Subject {
  name: string;
  /** "dead", "burned", "flooded": what has become of them or it. */
  states: string[];
  lines: string[];
}

export interface Group {
  title: "People" | "Places" | "The wider world";
  subjects: Subject[];
}

const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/**
 * A settled fact as something to read. Most are written as sentences and stand alone; a bare word is given the little
 * the world knows about what it answers.
 */
export function factLine({ predicate, value }: Pick<Fact, "predicate" | "value">): string {
  const words = value.trim();
  const about = predicate.replaceAll("-", " ").trim();
  if (/^(yes|true)$/i.test(words)) return capital(about);
  if (predicate === "is" || words.split(/\s+/u).length >= 3 || /[.!?]$/u.test(words)) return capital(words);
  return `${capital(words)} (${about})`;
}

/** People and places, each once, with what has become of them and what is known. The order given is kept. */
export function groupWorld(facts: readonly Fact[], statuses: readonly Status[]): Group[] {
  const groups: Record<Group["title"], Map<string, Subject>> = {
    People: new Map(),
    Places: new Map(),
    "The wider world": new Map(),
  };
  const titles = Object.keys(groups) as Group["title"][];
  const find = (title: Group["title"], name: string) => {
    let found = groups[title].get(name);
    if (!found) groups[title].set(name, (found = { name, states: [], lines: [] }));
    return found;
  };
  for (const status of statuses)
    find(status.kind === "npc" ? "People" : "Places", status.entity).states.push(status.status);
  for (const fact of facts) {
    const named = titles.find((title) => groups[title].has(fact.subject));
    const title = fact.about === "person" ? "People" : fact.about === "place" ? "Places" : (named ?? "The wider world");
    find(title, fact.subject).lines.push(factLine(fact));
  }
  return titles.flatMap((title) => (groups[title].size ? [{ title, subjects: [...groups[title].values()] }] : []));
}

/** Keeps the subjects whose name, state or news holds every word searched for. */
export function searchWorld(groups: readonly Group[], query: string): Group[] {
  const wanted = query.toLowerCase().split(/\s+/u).filter(Boolean);
  if (!wanted.length) return [...groups];
  return groups.flatMap((group) => {
    const subjects = group.subjects.flatMap((subject) => {
      const heading = `${subject.name} ${subject.states.join(" ")}`.toLowerCase();
      if (wanted.every((word) => heading.includes(word))) return [subject];
      const lines = subject.lines.filter((line) =>
        wanted.every((word) => `${heading} ${line.toLowerCase()}`.includes(word)),
      );
      return lines.length ? [{ ...subject, lines }] : [];
    });
    return subjects.length ? [{ ...group, subjects }] : [];
  });
}
