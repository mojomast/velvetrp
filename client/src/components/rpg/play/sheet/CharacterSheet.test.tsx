import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FIGHTER_SHEET, PLAIN_SHEET, SHEET_VIEW, THIEF_SHEET, WIZARD_SHEET } from "../../../../dev/sheetFixtureData";
import { IntentHarness } from "../intent/testing";
import type { SentenceBuilder } from "../intent/useSentenceBuilder";
import { CharacterSheet } from "./CharacterSheet";

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  vi.useRealTimers();
});

function show(first = THIEF_SHEET, ready = true) {
  let builder!: SentenceBuilder;
  const onFull = vi.fn();
  const tree = (sheet: typeof first) => (
    <IntentHarness sheet={sheet} view={SHEET_VIEW} ready={ready} onBuilder={(value) => (builder = value)}>
      <CharacterSheet sheet={sheet} view={SHEET_VIEW} open onClose={vi.fn()} onFull={onFull} />
    </IntentHarness>
  );
  const { rerender } = render(tree(first));
  return { onFull, words: () => builder.draft.declaration, again: (sheet: typeof first) => rerender(tree(sheet)) };
}
const row = (name: RegExp) => screen.getByRole("button", { name });
const page = (name: string) => fireEvent.click(screen.getByRole("tab", { name }));

it("opens one row at a time and writes the sentence that is chosen", () => {
  const { words } = show();
  fireEvent.click(row(/^Dagger/));
  fireEvent.click(row(/^Shortsword/));
  expect(row(/^Dagger/).getAttribute("aria-expanded")).toBe("false");
  const open = screen.getByRole("group", { name: "About Shortsword" });
  expect(within(open).getAllByRole("button")[0]!.textContent).toContain("Attack someone");
  expect(open.textContent).toContain("reaches 5 feet".replace("r", "R"));
  fireEvent.click(within(open).getByRole("button", { name: /Attack someone/ }));
  expect(words()).toMatch(/Shortsword/);
  expect(screen.queryByRole("group", { name: "About Shortsword" })).toBeNull();
});

it("survives a browser that answers scrolling with a promise", () => {
  const scroll = vi.fn(() => Promise.resolve());
  Object.assign(Element.prototype, { scrollIntoView: scroll });
  try {
    show();
    fireEvent.click(row(/^Shortsword/));
    fireEvent.click(row(/^Shortsword/));
    expect(scroll).toHaveBeenCalled();
    expect(row(/^Shortsword/)).toBeTruthy();
  } finally {
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  }
});

it("writes nothing while a turn is being told", () => {
  const { words } = show(THIEF_SHEET, false);
  fireEvent.click(row(/^Shortsword/));
  fireEvent.click(screen.getByRole("button", { name: /Attack someone/ }));
  expect(words()).toBe("");
});

it("says what hurts and what each number means", () => {
  show(FIGHTER_SHEET);
  expect(row(/^Poisoned/).textContent).toContain("Harder: every roll");
  fireEvent.click(row(/^Health 6 of 28, and 5 extra/));
  expect(screen.getByText(/The extra 5 is lost first/)).toBeTruthy();
  expect(row(/^Strength \+4, harder now/)).toBeTruthy();
});

it("shows spell slots once, with the magic, and why a spell must wait", () => {
  show(WIZARD_SHEET);
  page("Magic");
  expect(screen.getByText("3 of 4 left")).toBeTruthy();
  expect(row(/^Web/).textContent).toContain("No spell slot left");
  page("Skills");
  expect(screen.queryByText(/slot/i)).toBeNull();
});

it("leaves out what a hero does not have", () => {
  show(PLAIN_SHEET);
  expect(screen.queryByRole("tab", { name: "Magic" })).toBeNull();
  expect(screen.queryByRole("tab", { name: "Skills" })).toBeNull();
  expect(screen.queryByRole("group", { name: "Abilities" })).toBeNull();
  expect(screen.getByText(/in your own words/)).toBeTruthy();
});

it("finds things by name once there are many", () => {
  show(WIZARD_SHEET);
  page("Things");
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "hooded lan" } });
  expect(row(/^Hooded Lantern/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Spellbook/ })).toBeNull();
});

it("goes by the keyboard, and Escape closes the row before the sheet", () => {
  show();
  const tab = screen.getByRole("tab", { name: "Do" });
  tab.focus();
  fireEvent.keyDown(tab, { key: "ArrowDown" });
  expect(document.activeElement).toBe(row(/^Shortsword/));
  fireEvent.click(row(/^Shortsword/));
  fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
  expect(document.activeElement!.textContent).toContain("Attack someone");
  expect(fireEvent.keyDown(document.activeElement!, { key: "Escape" })).toBe(false);
  expect(document.activeElement).toBe(row(/^Shortsword/));
  expect(fireEvent.keyDown(document.activeElement!, { key: "Escape" })).toBe(true);
});

it("remembers the page of each hero", () => {
  show();
  page("Story");
  cleanup();
  show();
  expect(screen.getByRole("tab", { name: "Story" }).getAttribute("aria-selected")).toBe("true");
});

it("marks what has changed, for a while", () => {
  vi.useFakeTimers();
  const { again } = show();
  again({ ...THIEF_SHEET, health: { current: 14, max: 19 } });
  expect(row(/^Health 14/).textContent).toContain("\u22123");
  act(() => void vi.advanceTimersByTime(9_000));
  expect(row(/^Health 14/).textContent).not.toContain("\u22123");
});
