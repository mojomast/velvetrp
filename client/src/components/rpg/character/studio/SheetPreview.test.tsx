import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SHEET_PREVIEW_WORDS, SheetPreview, movedWords, statsOf } from "./SheetPreview";
import { classRef, entry, makeDraft, raceRef } from "./studioFixture.testing";
import type { StudioPreviewEntry } from "./studioTypes";

afterEach(cleanup);

const FINAL = { strength: 15, dexterity: 14, constitution: 15, intelligence: 12, wisdom: 10, charisma: 8 };
const statText = (id: string) =>
  document.querySelector(`[data-stat="${id}"]`)?.textContent?.replace(/\s+/g, " ").trim() ?? null;

describe("SheetPreview", () => {
  it("shows the server's numbers for the hero, with names of the chosen ancestry and calling", () => {
    const draft = makeDraft({ race: raceRef(1), class: classRef(0) });
    render(<SheetPreview draft={draft} entry={entry(12, FINAL)} current={entry(12, FINAL)} heroName="Brannoch" />);
    const sheet = screen.getByRole("region", { name: SHEET_PREVIEW_WORDS.heading });
    expect(within(sheet).getByText("Brannoch")).toBeTruthy();
    expect(within(sheet).getByText("Dwarf Fighter")).toBeTruthy();
    expect(statText("hp")).toBe("Hit points 12");
    expect(statText("armour")).toBe("Armour 10");
    expect(statText("speed")).toBe("Speed 30 ft");
    expect(document.querySelector('[data-ability="constitution"]')?.textContent?.replace(/\s+/g, " ")).toBe(
      "Constitution 15 (+1)",
    );
    // A fighter has no spells to show.
    expect(statText("spell-bonus")).toBeNull();
  });

  it("marks what a looked-at option would change: Hit points 12, up 1", () => {
    const draft = makeDraft({ class: classRef(0) });
    const looked: StudioPreviewEntry = {
      ...entry(12, { ...FINAL, constitution: 15 }),
      normalizedChange: { selections: { race: raceRef(1) } as never },
    };
    render(<SheetPreview draft={draft} entry={looked} current={entry(11, { ...FINAL, constitution: 13 })} highlight />);
    expect(statText("hp")).toBe("Hit points 12, up 1");
    expect(document.querySelector('[data-stat="hp"]')?.getAttribute("data-moved")).toBe("up");
    expect(statText("armour")).toBe("Armour 10");
    expect(document.querySelector('[data-ability="constitution"]')?.textContent?.replace(/\s+/g, " ")).toBe(
      "Constitution 15 (+1), up 2",
    );
    expect(screen.getByText(SHEET_PREVIEW_WORDS.looking)).toBeTruthy();
    expect(screen.getByText("Dwarf Fighter")).toBeTruthy();
  });

  it("asks for an ancestry and a calling before there are numbers, and shows the scores as set", () => {
    render(<SheetPreview draft={makeDraft()} entry={entry(null)} current={entry(null)} />);
    expect(screen.getByText(SHEET_PREVIEW_WORDS.nothingYet)).toBeTruthy();
    expect(document.querySelector('[data-ability="strength"]')?.textContent?.replace(/\s+/g, " ")).toBe("Strength 15");
  });

  it("shows spell numbers for a calling with spells", () => {
    const cleric = makeDraft({ race: raceRef(0), class: classRef(1) });
    render(<SheetPreview draft={cleric} entry={entry(9)} current={entry(9)} />);
    expect(statText("spell-bonus")).toBe("Spell bonus +2");
    expect(statText("spell-resist")).toBe("To resist your spells 10");
  });

  it("says politely what a save changed", () => {
    const draft = makeDraft({ race: raceRef(0), class: classRef(0) });
    const view = render(<SheetPreview draft={draft} entry={entry(11)} current={entry(11)} />);
    const live = document.querySelector('[aria-live="polite"]')!;
    expect(live.textContent).toBe("");
    view.rerender(<SheetPreview draft={draft} entry={entry(13)} current={entry(13)} />);
    expect(live.textContent).toBe("Hit points 13, up 2.");
  });

  it("words changes and never uses rules shorthand", () => {
    expect(movedWords(statsOf(entry(12), false), statsOf(entry(10), false))).toBe("Hit points 10, down 2.");
    const strings = [
      ...Object.values(SHEET_PREVIEW_WORDS.stats),
      SHEET_PREVIEW_WORDS.heading,
      SHEET_PREVIEW_WORDS.nothingYet,
      SHEET_PREVIEW_WORDS.notPossible,
      SHEET_PREVIEW_WORDS.left(2),
    ];
    for (const line of strings) {
      expect(line).not.toMatch(/\b(HP|DC|AC)\b/u);
      expect(line).not.toMatch(/\b(revision|server|draft|payload|SRD|catalog|modifier|proficiency|initiative)\b/iu);
    }
  });
});
