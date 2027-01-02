import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { IntentHarness, writeWords } from "./intent/testing";
import { TableComposer, type TableComposerProps } from "./TableComposer";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});
const props = (over: Partial<TableComposerProps> = {}): TableComposerProps => ({
  heroes: [{ actorId: "b", name: "Brannoch Oake" }],
  heroId: "b",
  onHero: vi.fn(),
  onSend: vi.fn(),
  blocked: null,
  inputRef: createRef<HTMLElement>(),
  ...over,
});
const composer = (over: Partial<TableComposerProps> = {}) => (
  <IntentHarness ready={!over.blocked}>
    <TableComposer {...props(over)} />
  </IntentHarness>
);
const box = () => screen.getByRole("textbox", { name: "What do you do?" });

it("sends with Send and with Ctrl or Cmd and Enter, but not with Enter alone", () => {
  const onSend = vi.fn();
  render(composer({ onSend }));
  const input = box();
  expect(input.getAttribute("aria-placeholder")).toBe("What does Brannoch do?");
  writeWords(input, "  I listen  ");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onSend).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
  fireEvent.keyDown(input, { key: "Enter", metaKey: true });
  fireEvent.click(screen.getByRole("button", { name: "Send action" }));
  expect(onSend.mock.calls).toEqual([["I listen"], ["I listen"], ["I listen"]]);
});

it("keeps the words and sends nothing while it is blocked", () => {
  const onSend = vi.fn();
  const view = render(composer({ onSend }));
  writeWords(box(), "  I listen  ");
  view.rerender(composer({ onSend, blocked: "Your answer is needed." }));
  const input = box();
  expect(input.textContent).toBe("  I listen  ");
  expect(input.getAttribute("aria-disabled")).toBe("true");
  expect(input.getAttribute("contenteditable")).toBe("false");
  expect(document.getElementById(input.getAttribute("aria-describedby")!)?.textContent).toBe("Your answer is needed.");
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
  expect(onSend).not.toHaveBeenCalled();
});

it("asks who plays only when there is a choice, and counts only near the limit", () => {
  const view = render(composer());
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.queryByText(/8,000/)).toBeNull();
  const heroes = [
    { actorId: "b", name: "Brannoch Oake" },
    { actorId: "o", name: "Orra Staple" },
  ];
  const onHero = vi.fn();
  view.rerender(composer({ heroes, onHero }));
  writeWords(box(), "a".repeat(7_600));
  fireEvent.change(screen.getByRole("combobox", { name: "Acting character" }), { target: { value: "o" } });
  expect(onHero).toHaveBeenCalledWith("o");
  expect(screen.getByText("7,600 of 8,000 characters")).toBeTruthy();
});
