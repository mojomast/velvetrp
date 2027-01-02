import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { WREN, YARD, YARD_FIGHT } from "../../../../dev/intentFixtureData";
import { ConversationText } from "../ConversationText";
import { TableComposer } from "../TableComposer";
import { PressableNames } from "./StoryWords";
import { IntentHarness, writeWords } from "./testing";
import { useIntent } from "./useIntent";
import type { SentenceBuilder } from "./useSentenceBuilder";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
});

function Beside() {
  const intent = useIntent();
  return (
    <>
      <button {...intent.bind(intent.person("Rennick Voss"))}>the man</button>
      <button {...intent.bind(WREN.weapons[0]!)}>the sword</button>
      <button {...intent.bind(WREN.things[0]!)}>the potion</button>
      <button {...intent.bind(WREN.skills[0]!)}>the skill</button>
    </>
  );
}
function show({ onSend = vi.fn(), view = YARD, ready = true, sheet = WREN } = {}) {
  let builder!: SentenceBuilder;
  const tree = (over: { view?: typeof YARD; ready?: boolean; sheet?: typeof WREN } = {}) => (
    <IntentHarness
      view={over.view ?? view}
      sheet={over.sheet ?? sheet}
      ready={over.ready ?? ready}
      onBuilder={(value) => {
        builder = value;
      }}
    >
      <PressableNames stops>
        <ConversationText kind="narration" text="Rennick Voss falls, and Rennick swears at the shortsword." />
      </PressableNames>
      <Beside />
      <TableComposer
        heroes={[{ actorId: "wren", name: "Wren Tallow" }]}
        heroId="wren"
        onHero={() => {}}
        onSend={(words) => {
          onSend(
            words,
            builder.draft.sheetContext.map(({ reference }) => reference.key),
          );
          builder.rememberSent();
          builder.draft.clearDraft();
        }}
        blocked={(over.ready ?? ready) ? null : "Wait."}
        inputRef={createRef<HTMLElement>()}
      />
    </IntentHarness>
  );
  const rendered = render(tree());
  return { onSend, again: (over: Parameters<typeof tree>[0]) => rendered.rerender(tree(over)), builder: () => builder };
}
const press = (name: string | RegExp, role = "button") => fireEvent.click(screen.getByRole(role, { name }));
const input = () => screen.getByRole("textbox", { name: "What do you do?" });

it("sends what was pressed as plain words with exact references", () => {
  const { onSend } = show();
  press("the sword");
  press(/Threaten someone/, "menuitem");
  expect(input().textContent).toMatch(/my Shortsword/u);
  expect(input().textContent).toContain("Rennick Voss");
  press("Send action");
  expect(onSend).toHaveBeenCalledWith(
    expect.stringMatching(/^I .*Shortsword/u),
    expect.arrayContaining(["item:sword"]),
  );
  expect(onSend.mock.calls[0]![1]).toContain("Rennick Voss");
  expect(input().textContent).toBe("");
});

it("fills the gap with the next press and opens a menu only without one", () => {
  show();
  press("the potion");
  press(/Give it away/, "menuitem");
  expect(input().textContent).toContain("someone");
  press("the man");
  expect(screen.queryByRole("menu")).toBeNull();
  expect(input().textContent).toContain("Rennick Voss");
  press("the man");
  expect(screen.getByRole("menu", { name: /Rennick Voss/ })).toBeTruthy();
});

it("adds a skill to a sentence that is there, and never replaces words", () => {
  show();
  writeWords(input(), "I roll under his arm");
  press("the skill");
  press(/Try something/, "menuitem");
  expect(input().textContent).toBe("I roll under his arm with Acrobatics ");
  expect(document.querySelector('[data-kind="skill"]')?.getAttribute("data-mark")).toBe("+6");
});

it("opens the lists by @ and /, and leaves the sign alone when the list is waved away", () => {
  show();
  writeWords(input(), "I look at @ren");
  expect(screen.getAllByRole("option")).toHaveLength(1);
  fireEvent.keyDown(input(), { key: "Escape" });
  expect(screen.queryByRole("listbox")).toBeNull();
  writeWords(input(), "I look at @renn");
  expect(screen.queryByRole("listbox")).toBeNull();
  writeWords(input(), "I use /heal");
  fireEvent.keyDown(input(), { key: "Enter" });
  expect(input().textContent).toBe("I use Healing potion ");
});

it("makes a piece pale when it is no longer true, and does not send its reference", () => {
  const { again, onSend } = show();
  press("the sword");
  press("Only mention it", "menuitem");
  again({ sheet: { ...WREN, weapons: [] } });
  expect(document.querySelector('[data-stale="true"]')?.textContent).toBe("Shortsword");
  expect(screen.getByText(/no longer with you/)).toBeTruthy();
  press("Send action");
  expect(onSend).toHaveBeenCalledWith("Shortsword", []);
});

it("makes names in the story pressable, the first of each as a button", () => {
  show();
  expect(screen.getAllByRole("button", { name: "Rennick Voss" })).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Rennick" })).toBeNull();
  fireEvent.click(screen.getByText("Rennick"));
  press("Talk to them", "menuitem");
  expect(input().textContent).toMatch(/Rennick Voss: ""$/u);
});

it("offers the last act again in a fight, and not when something in it is gone", () => {
  const { again } = show({ view: YARD_FIGHT });
  press("Attack");
  const words = input().textContent;
  press("Send action");
  press(/^Again/);
  expect(input().textContent).toBe(words);
  fireEvent.keyDown(input(), { key: "z", ctrlKey: true });
  again({ view: { ...YARD_FIGHT, here: [] } });
  expect(screen.queryByRole("button", { name: /^Again/ })).toBeNull();
});

it("can put the row away and bring it back", () => {
  show();
  press("Hide the ways to begin");
  expect(screen.queryByRole("toolbar")).toBeNull();
  press("Add a person or a thing");
  press("Show the ways to begin again");
  expect(screen.getByRole("toolbar", { name: "Ways to begin" })).toBeTruthy();
});

it("writes nothing while a turn is running", () => {
  const { builder } = show({ ready: false });
  press("the sword");
  expect(screen.queryByRole("menu")).toBeNull();
  act(() => builder().writeAct("attack"));
  expect(input().textContent).toBe("");
});
