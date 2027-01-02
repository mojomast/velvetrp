import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type {
  AdventureTurnGetResponse,
  AdventureTurnStreamEvent,
  AdventureTurnTranscriptEntry,
} from "@velvet/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { CampaignConversation, type CampaignConversationProps } from "./CampaignConversation";
import { heroHues } from "./heroColors";
import type { MechanicReceiptApi } from "./MechanicReceiptCard";
import { sharedReceipts } from "./turnReceipts";

afterEach(cleanup);
const at = "2030-01-01T12:00:00.000Z";
const turn = {
  turnId: "live",
  campaignId: "campaign",
  sessionId: "session",
  actorId: "wren",
  mode: "original" as const,
  priorTurnId: null,
  declaration: "I slip past the guard.",
  state: "declared" as const,
  revision: 1,
  createdAt: at,
  updatedAt: at,
};
const link = (commandId: string) => ({ commandId, proposalId: null, linkedAt: at });
const attempt = {
  kind: "attempt",
  summary: "Slip past",
  ruling: "check",
  check: { ability: "dexterity", skill: "sleight of hand", difficulty: "hard", dc: 15, total: 9, outcome: "failure" },
  effects: [],
  occurredAt: at,
};
const sale = {
  kind: "commerce",
  action: "buy",
  quantity: 1,
  itemLabel: "Rope",
  vendorLabel: "Tam",
  balanceBefore: 10,
  balanceAfter: 9,
  currencyLabel: "gold",
};
const reader = (receipt: unknown) =>
  ({ getCampaignCommandReceipt: vi.fn().mockResolvedValue({ receipt }) }) as unknown as MechanicReceiptApi;
const event = (sequence: number, type: string, payload: unknown) =>
  ({ sequence, type, timestamp: at, payload }) as AdventureTurnStreamEvent;
const entry = (over: Partial<AdventureTurnTranscriptEntry> = {}): AdventureTurnTranscriptEntry => ({
  turnId: "one",
  actorId: "wren",
  declaration: "I listen.",
  narration: "Nothing stirs.",
  completedAt: at,
  ...over,
});
const story = (over: Partial<CampaignConversationProps> = {}) => (
  <CampaignConversation
    transcript={[]}
    transcriptState="ready"
    legacyMessages={[]}
    legacyParticipants={[]}
    current={null}
    liveEvents={[]}
    actorNames={new Map([["wren", "Wren Tallow"]])}
    onPrefillChoice={vi.fn()}
    canPrefill
    storyMode
    {...over}
  />
);

it("tells a turn's roll in words and what it changed, with the kinds or without them", () => {
  render(
    story({
      transcript: [
        entry({
          roll: { skill: "Acrobatics", total: 13, needed: 15, outcome: "partial" },
          changes: ["Two carters may tell the law", "Ice covers the yard"],
          changeKinds: ["law"],
        }),
      ],
    }),
  );
  const article = screen.getByRole("article");
  expect(within(article).getByText("It works, at a price")).toBeTruthy();
  expect(article.textContent).toContain("Acrobatics, rolled 13, needed 15");
  const changes = within(article).getByRole("list", { name: "What changed" });
  expect(within(changes).getAllByRole("listitem")).toHaveLength(2);
  expect(screen.queryByRole("group", { name: "Details" })).toBeNull();
});

it("marks only a new day of play", () => {
  const { container } = render(
    story({
      transcript: [
        entry(),
        entry({ turnId: "two" }),
        entry({ turnId: "three", completedAt: "2030-01-03T12:00:00.000Z" }),
      ],
    }),
  );
  expect([...container.querySelectorAll("time")].map((time) => time.dateTime)).toEqual(["2030-01-03T12:00:00.000Z"]);
});

it("shows the roll before the words, and keeps it when the history takes over", async () => {
  const api = sharedReceipts(reader(attempt));
  const receipts = { campaignId: "campaign", api };
  const events = [event(0, "turn_started", { turn }), event(1, "mechanics_committed", { receipts: [link("c")] })];
  const view = render(story({ liveEvents: events, receipts }));
  expect(await screen.findByText("It goes wrong")).toBeTruthy();
  expect(screen.getByRole("article").textContent).toContain("Sleight of Hand");
  expect(screen.getByText(/Working out what happens/)).toBeTruthy();
  const article = screen.getByRole("article");
  view.rerender(
    story({
      liveEvents: events,
      receipts,
      transcript: [entry({ turnId: "live", declaration: turn.declaration, narration: "The slate slides." })],
    }),
  );
  expect(screen.getByText("The slate slides.")).toBeTruthy();
  // The same turn, not a second one in its place.
  expect(screen.getByRole("article")).toBe(article);
  expect(screen.getByText("It goes wrong")).toBeTruthy();
});

it("does not answer a new turn with the last one's reply", () => {
  const current = {
    turn: { ...turn, turnId: "earlier", state: "completed" },
    proposals: [],
    confirmation: { state: "none" },
    receipts: [],
    narrationStatus: { status: "completed", text: "An old reply.", source: "provider-assisted" },
  } as AdventureTurnGetResponse;
  render(story({ current, liveEvents: [event(0, "turn_started", { turn })] }));
  expect(screen.queryByText("An old reply.")).toBeNull();
});

it("offers the numbers only where there are more than the roll tells, and reads them once", async () => {
  const source = reader(sale);
  const receipts = { campaignId: "campaign", api: sharedReceipts(source) };
  const current = {
    turn: { ...turn, state: "completed" },
    proposals: [],
    confirmation: { state: "none" },
    receipts: [link("buy")],
    narrationStatus: { status: "completed", text: "Tam counts the coin.", source: "provider-assisted" },
  } as AdventureTurnGetResponse;
  render(story({ current, receipts }));
  fireEvent.click(await screen.findByText("Details"));
  await waitFor(() => expect(screen.getByRole("region", { name: "The numbers" }).textContent).toContain("Rope"));
  expect(source.getCampaignCommandReceipt).toHaveBeenCalledTimes(1);
});

it("leaves a reader where they are when somebody else's turn arrives", () => {
  const view = render(story({ transcript: [entry()] }));
  const log = screen.getByRole("log");
  Object.defineProperties(log, { clientHeight: { value: 300 }, scrollHeight: { value: 1000 } });
  log.scrollTop = 100;
  fireEvent.scroll(log);
  view.rerender(story({ transcript: [entry(), entry({ turnId: "two" })] }));
  expect(log.scrollTop).toBe(100);
  fireEvent.click(screen.getByRole("button", { name: "Jump to latest" }));
  expect(log.scrollTop).toBe(1000);
  expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
});

it("gives the heroes of one party colours that differ, whatever the order", () => {
  const ids = ["a", "b", "c", "d", "e"];
  const hues = heroHues(ids);
  expect([...heroHues([...ids].reverse())].sort()).toEqual([...hues].sort());
  const sorted = [...hues.values()].sort((x, y) => x - y);
  sorted.forEach((hue, index) => {
    const next = index + 1 < sorted.length ? sorted[index + 1]! : sorted[0]! + 360;
    expect(next - hue).toBeGreaterThanOrEqual(40);
  });
});

it("tags a turn told somewhere other than where the viewer's hero was, only when others play", () => {
  const names = new Map([
    ["wren", "Wren Tallow"],
    ["mira", "Mira Vale"],
  ]);
  const turns = [
    entry({ turnId: "a", actorId: "mira", place: "Harbor Docks", completedAt: "2030-01-01T12:00:00.000Z" }),
    entry({ turnId: "b", actorId: "wren", place: "Harbor Docks", completedAt: "2030-01-01T12:01:00.000Z" }),
    entry({ turnId: "c", actorId: "mira", place: "Old Mill", completedAt: "2030-01-01T12:02:00.000Z" }),
    entry({ turnId: "d", actorId: "mira", completedAt: "2030-01-01T12:03:00.000Z" }),
  ];
  const { container, rerender } = render(
    story({ transcript: turns, actorNames: names, viewer: { actorId: "wren", place: "Old Mill" } }),
  );
  const tags = () => [...container.querySelectorAll(".story-place-tag")].map((tag) => tag.textContent);
  // Before Wren's own turn, the table's word for where Wren is now stands in; a turn with no place gets no tag.
  expect(tags()).toEqual(["Elsewhere, At Harbor Docks", "Elsewhere, At Old Mill"]);
  rerender(story({ transcript: turns, actorNames: names, viewer: null }));
  expect(tags()).toEqual([]);
});
