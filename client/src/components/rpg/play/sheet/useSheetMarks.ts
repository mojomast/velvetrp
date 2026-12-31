import { useEffect, useRef, useState } from "react";
import { sheetReferenceKey, type PlaySheet } from "@velvet/contracts";
import type { SheetEntry } from "../intent/pickables";
import { nameOf, signed } from "./sheetWords";

export type SheetTab = "do" | "skills" | "things" | "magic" | "story";
export interface Mark {
  /** What stands beside it: "New", "−3". */
  word: string;
  /** What a screen reader says once. */
  said: string;
  /** The page where it has to be seen; "head" is always in sight. */
  tab: SheetTab | "head";
}
export type Marks = ReadonlyMap<string, Mark>;

export const keyOf = (entry: SheetEntry): string => sheetReferenceKey(entry.pick.reference);
const SEEN_AFTER = 8_000;

/** What is different from the last time the sheet was read. */
export function sheetChanges(before: PlaySheet, now: PlaySheet): Marks {
  const marks = new Map<string, Mark>();
  const lost = (now.health?.current ?? 0) - (before.health?.current ?? 0);
  if (now.health && before.health && lost)
    marks.set("health", {
      word: signed(lost),
      said: `Health ${now.health.current} of ${now.health.max}.`,
      tab: "head",
    });
  const paid = (now.money?.amount ?? 0) - (before.money?.amount ?? 0);
  if (now.money && before.money && paid)
    marks.set("money", { word: signed(paid), said: `Money ${now.money.amount}.`, tab: "things" });
  for (const slot of now.magic?.slots ?? []) {
    const old = before.magic?.slots.find(({ level }) => level === slot.level);
    if (old && old.left !== slot.left)
      marks.set(`slot:${slot.level}`, {
        word: slot.left < old.left ? "Spent" : "Back",
        said: `Level ${slot.level} magic: ${slot.left} of ${slot.max} left.`,
        tab: "magic",
      });
  }
  const arrivals = (
    tab: Mark["tab"],
    read: (sheet: PlaySheet) => readonly (SheetEntry & { name: string; quantity?: number })[],
  ) => {
    const known = new Map(read(before).map((entry) => [keyOf(entry), entry.quantity ?? 1]));
    for (const entry of read(now)) {
      const more = (entry.quantity ?? 1) - (known.get(keyOf(entry)) ?? 0);
      if (!known.has(keyOf(entry))) marks.set(keyOf(entry), { word: "New", said: `New: ${nameOf(entry)}.`, tab });
      else if (more) marks.set(keyOf(entry), { word: signed(more), said: `${nameOf(entry)}, ${entry.quantity}.`, tab });
    }
  };
  arrivals("things", (sheet) => [...sheet.weapons, ...sheet.things]);
  arrivals("magic", (sheet) => sheet.magic?.spells ?? []);
  arrivals("skills", (sheet) => sheet.features);
  arrivals("head", (sheet) => sheet.conditions);
  return marks;
}

/** Each change stands out once: until it has been on the screen for a moment. Another hero starts afresh. */
export function useSheetMarks(sheet: PlaySheet | null, seeing: SheetTab | null): Marks {
  const before = useRef<PlaySheet | null>(null);
  const [marks, setMarks] = useState<Marks>(new Map());
  useEffect(() => {
    if (!sheet || before.current === sheet) return;
    const old = before.current;
    before.current = sheet;
    if (old?.who.actorId !== sheet.who.actorId) {
      setMarks(new Map());
      return;
    }
    const found = sheetChanges(old, sheet);
    if (found.size) setMarks((current) => new Map([...current, ...found]));
  }, [sheet]);
  useEffect(() => {
    const seen = (mark: Mark) => mark.tab === "head" || mark.tab === seeing;
    if (!seeing || ![...marks.values()].some(seen)) return;
    const timer = window.setTimeout(
      () => setMarks((current) => new Map([...current].filter(([, mark]) => !seen(mark)))),
      SEEN_AFTER,
    );
    return () => window.clearTimeout(timer);
  }, [marks, seeing]);
  return marks;
}
