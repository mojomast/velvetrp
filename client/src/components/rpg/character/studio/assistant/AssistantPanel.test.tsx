import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AssistantPanel } from "./AssistantPanel";
import type {
  CharacterBuildAssistantRequest,
  CharacterBuildAssistantResponse,
  CharacterBuildProposal,
} from "./assistantTypes";
import { threadStorageKey, type ThreadTurn } from "./useAssistantThread";

const BANNED = /\b(server|revision|proposal|payload|model|token|DC|HP|idempoten\w*|draft|request|error|status)\b/i;

const tougher: CharacterBuildProposal = {
  proposalId: "a".repeat(64),
  title: "Make your hero a Dwarf",
  why: "Dwarves are sturdy, so your hero keeps going longer in a fight.",
  change: {
    selections: { race: { kind: "race", packId: "srd-starter", packVersion: "1.0.0", definitionId: "race.dwarf" } },
  },
  diff: [
    { path: "selections.race", label: "Ancestry", before: "Human", after: "Dwarf" },
    { path: "derived.hitPoints", label: "Hit points", before: "10", after: "11" },
  ],
};

const answer = (over: Partial<CharacterBuildAssistantResponse> = {}): CharacterBuildAssistantResponse => ({
  basedOnRevision: 3,
  source: "model",
  answer: "A Rogue is quick and sneaky.",
  proposals: [],
  droppedProposals: 0,
  ...over,
});

function setup(options: { revision?: number; ask?: (input: CharacterBuildAssistantRequest) => Promise<unknown> } = {}) {
  const ask = vi.fn(options.ask ?? (async () => answer()));
  const onApply = vi.fn(async () => undefined);
  const view = render(
    <AssistantPanel
      ask={ask as never}
      campaignId="camp_1"
      draft={{ id: "draft_1", revision: options.revision ?? 3 }}
      onApply={onApply}
    />,
  );
  const rerender = (revision: number) =>
    view.rerender(
      <AssistantPanel ask={ask as never} campaignId="camp_1" draft={{ id: "draft_1", revision }} onApply={onApply} />,
    );
  return { ask, onApply, view, rerender };
}

const box = () => screen.getByRole("textbox", { name: "Ask your guide" });
function type(text: string) {
  fireEvent.change(box(), { target: { value: text } });
  fireEvent.keyDown(box(), { key: "Enter" });
}
const failure = (status: number, extra: object = {}) => Object.assign(new Error("nope"), { status, ...extra });

beforeEach(() => sessionStorage.clear());
afterEach(cleanup);

describe("AssistantPanel", () => {
  it("sends a question with Enter and shows the answer in the log", async () => {
    const { ask } = setup();
    type("  What does a Rogue do?  ");
    const log = screen.getByRole("log", { name: "Talk with your guide" });
    expect(within(log).getByText("What does a Rogue do?")).toBeTruthy();
    expect(screen.getByText("Your guide is thinking…")).toBeTruthy();
    expect(await within(log).findByText("A Rogue is quick and sneaky.")).toBeTruthy();
    expect(ask).toHaveBeenCalledTimes(1);
    const input = ask.mock.calls[0]![0];
    expect(input).toMatchObject({ basedOnRevision: 3, message: "What does a Rogue do?", history: [] });
    expect(input.idempotencyKey).toMatch(/^[A-Za-z0-9._:-]{1,128}$/);
    expect((box() as HTMLTextAreaElement).value).toBe("");
    expect(screen.queryByText("Your guide is thinking…")).toBeNull();
  });

  it("keeps Shift and Enter as a new line and shows what's left near the limit", () => {
    const { ask } = setup();
    fireEvent.change(box(), { target: { value: "line one" } });
    fireEvent.keyDown(box(), { key: "Enter", shiftKey: true });
    expect(ask).not.toHaveBeenCalled();
    expect(screen.queryByText(/characters left/)).toBeNull();
    fireEvent.change(box(), { target: { value: "x".repeat(760) } });
    expect(screen.getByText("40 characters left")).toBeTruthy();
    expect(box().getAttribute("maxLength")).toBe("800");
  });

  it("sends a suggested question with one press", async () => {
    const { ask } = setup();
    const suggestions = screen.getByRole("list", { name: "Questions to try" });
    expect(within(suggestions).getAllByRole("button").length).toBeGreaterThanOrEqual(4);
    fireEvent.click(screen.getByRole("button", { name: "Make my hero tougher" }));
    await screen.findByText("A Rogue is quick and sneaky.");
    expect(ask.mock.calls[0]![0].message).toBe("Make my hero tougher");
    expect(screen.queryByRole("list", { name: "Questions to try" })).toBeNull();
  });

  it("shows each suggestion's changes in a captioned table", async () => {
    setup({ ask: async () => answer({ proposals: [tougher] }) });
    type("Make my hero tougher");
    const card = await screen.findByRole("article", { name: "Make your hero a Dwarf" });
    expect(within(card).getByText(tougher.why)).toBeTruthy();
    const table = within(card).getByRole("table", { name: "What changes" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map((row) => row.textContent)).toEqual(["AncestryHuman→ Dwarf", "Hit points10→ 11"]);
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent),
    ).toEqual(["What", "Now", "After"]);
  });

  it("applies once, even on a double press, then says it can be undone", async () => {
    let finish: () => void = () => undefined;
    const { onApply } = setup({ ask: async () => answer({ proposals: [tougher] }) });
    onApply.mockImplementation(() => new Promise<undefined>((resolve) => (finish = () => resolve(undefined))));
    type("Make my hero tougher");
    const card = await screen.findByRole("article", { name: "Make your hero a Dwarf" });
    const apply = within(card).getByRole("button", { name: "Apply" });
    fireEvent.click(apply);
    fireEvent.click(apply);
    expect(within(card).getByRole("button", { name: "Applying…" }).getAttribute("aria-busy")).toBe("true");
    await act(async () => finish());
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply).toHaveBeenCalledWith(tougher.change, tougher.title);
    expect(within(card).getByText("Applied — you can undo it.")).toBeTruthy();
    expect(within(card).queryByRole("button", { name: "Apply" })).toBeNull();
  });

  it("lets the player set a suggestion aside", async () => {
    const { onApply } = setup({ ask: async () => answer({ proposals: [tougher] }) });
    type("Make my hero tougher");
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("article", { name: "Make your hero a Dwarf" })).toBeNull();
    expect(screen.getByText("You set this idea aside.")).toBeTruthy();
    expect(onApply).not.toHaveBeenCalled();
  });

  it("turns a suggestion off once the hero changes", async () => {
    const { onApply, rerender } = setup({ ask: async () => answer({ proposals: [tougher] }) });
    type("Make my hero tougher");
    await screen.findByRole("article", { name: "Make your hero a Dwarf" });
    rerender(4);
    const card = screen.getByRole("article", { name: "Make your hero a Dwarf" });
    const apply = within(card).getByRole("button", { name: "Apply" }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    expect(within(card).getByText("Your hero changed since — ask again.")).toBeTruthy();
    fireEvent.click(apply);
    expect(onApply).not.toHaveBeenCalled();
  });

  it("says when answers come from the built-in guide, and when ideas were left out", async () => {
    setup({ ask: async () => answer({ source: "guide", droppedProposals: 2 }) });
    expect(screen.queryByText(/built-in guide/)).toBeNull();
    type("What should I pick if I'm new?");
    expect(await screen.findByText(/come from the built-in guide, because no AI helper is set up/)).toBeTruthy();
    expect(screen.getByText(/2 more ideas that don't fit your hero/)).toBeTruthy();
  });

  it("asks the player to wait calmly when the guide is busy, with when to try again", async () => {
    setup({ ask: async () => Promise.reject(failure(429, { retryAfterSeconds: 42 })) });
    type("Pick something for me");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Your guide needs a short breather. You can ask again in about 45 seconds.");
  });

  it("reads the wait from a Retry-After header too", async () => {
    setup({ ask: async () => Promise.reject(failure(429, { headers: new Headers({ "Retry-After": "600" }) })) });
    type("Pick something for me");
    expect((await screen.findByRole("alert")).textContent).toMatch(/in about 10 minutes/);
  });

  it("on a changed hero, asks the same question again about the hero as it is now", async () => {
    const replies = [
      Promise.reject(failure(409, { code: "CHARACTER_DRAFT_STALE" })),
      Promise.resolve(answer({ basedOnRevision: 5 })),
    ];
    replies[0]!.catch(() => undefined);
    const { ask, rerender } = setup({ ask: () => replies.shift()! });
    type("What does a Rogue do?");
    expect((await screen.findByRole("alert")).textContent).toMatch(/Your hero changed since you asked/);
    rerender(5);
    fireEvent.click(screen.getByRole("button", { name: "Ask again" }));
    await screen.findByText("A Rogue is quick and sneaky.");
    const [first, second] = ask.mock.calls.map(([input]) => input);
    expect(second).toMatchObject({ basedOnRevision: 5, message: "What does a Rogue do?", history: [] });
    expect(second!.idempotencyKey).not.toBe(first!.idempotencyKey);
    expect(screen.getAllByText("What does a Rogue do?")).toHaveLength(1);
  });

  it("offers a retry when the question didn't get through, with the same key", async () => {
    const replies = [Promise.reject(new TypeError("Failed to fetch")), Promise.resolve(answer())];
    replies[0]!.catch(() => undefined);
    const { ask } = setup({ ask: () => replies.shift()! });
    type("What does a Rogue do?");
    expect((await screen.findByRole("alert")).textContent).toMatch(/didn't reach your guide/);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("A Rogue is quick and sneaky.");
    expect(ask).toHaveBeenCalledTimes(2);
    expect(ask.mock.calls[1]![0]).toEqual(ask.mock.calls[0]![0]);
  });

  it("keeps the conversation in this tab for the draft and brings it back", async () => {
    setup({ ask: async () => answer({ proposals: [tougher] }) });
    type("Make my hero tougher");
    fireEvent.click(await screen.findByRole("button", { name: "Apply" }));
    await screen.findByText("Applied — you can undo it.");
    cleanup();
    setup();
    expect(screen.getByText("Make my hero tougher")).toBeTruthy();
    expect(screen.getByText("A Rogue is quick and sneaky.")).toBeTruthy();
    expect(screen.getByText("Applied — you can undo it.")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Questions to try" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear this conversation" }));
    expect(sessionStorage.getItem(threadStorageKey("draft_1"))).toBeNull();
    expect(screen.getByRole("list", { name: "Questions to try" })).toBeTruthy();
  });

  it("sends only the last eight turns along with a question", async () => {
    const turns: ThreadTurn[] = Array.from({ length: 10 }, (_, index) =>
      index % 2 === 0
        ? { id: `p${index}`, role: "player", text: `question ${index}` }
        : {
            id: `g${index}`,
            role: "guide",
            text: `answer ${index}`,
            response: { basedOnRevision: 3, source: "model", proposals: [], droppedProposals: 0 },
            marks: {},
          },
    );
    sessionStorage.setItem(threadStorageKey("draft_1"), JSON.stringify({ version: 1, turns }));
    const { ask } = setup();
    type("one more");
    await waitFor(() => expect(ask).toHaveBeenCalled());
    const { history } = ask.mock.calls[0]![0];
    expect(history).toHaveLength(8);
    expect(history[0]).toEqual({ role: "player", text: "question 2" });
    expect(history[7]).toEqual({ role: "guide", text: "answer 9" });
  });

  it("speaks plainly in every state", async () => {
    const replies = [
      Promise.resolve(answer({ source: "guide", proposals: [tougher], droppedProposals: 1 })),
      Promise.reject(failure(429, { retryAfterSeconds: 5 })),
    ];
    replies[1]!.catch(() => undefined);
    const { view, rerender } = setup({ ask: () => replies.shift()! });
    const seen = [view.container.textContent ?? ""];
    type("Make my hero tougher");
    await screen.findByRole("article");
    rerender(9);
    seen.push(view.container.textContent ?? "");
    type("Pick something for me");
    await screen.findByRole("alert");
    seen.push(view.container.textContent ?? "");
    // Server-made labels are the guide's own; only our words are checked here.
    for (const text of seen) expect(text.replaceAll(tougher.why, "")).not.toMatch(BANNED);
  });
});
