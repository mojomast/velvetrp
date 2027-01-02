import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorldStateProjection } from "@velvet/contracts";
import { useDayTime } from "./DayTime";
import { SceneStrip } from "./SceneStrip";

const state = (time?: WorldStateProjection["time"]): WorldStateProjection => ({
  facts: [],
  statuses: [],
  clocks: [],
  recentSummaries: [],
  ...(time ? { time } : {}),
});

afterEach(cleanup);

function DayTime(props: Parameters<typeof useDayTime>[0]) {
  return <SceneStrip place={null} time={useDayTime(props)} />;
}

describe("the day and time of day", () => {
  it("shows the day and the time of day, and follows the turns", async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(state({ day: 2, clock: "20:15", words: "late evening", phase: "evening" }))
      .mockResolvedValueOnce(state({ day: 3, clock: "07:00", words: "early morning", phase: "day" }));
    const view = render(<DayTime campaignId="c" sessionId="s" getCampaignWorldState={read} refreshKey="1" />);
    expect(await screen.findByText("Day 2, late evening")).toBeTruthy();
    view.rerender(<DayTime campaignId="c" sessionId="s" getCampaignWorldState={read} refreshKey="2" />);
    expect(await screen.findByText("Day 3, early morning")).toBeTruthy();
  });

  it("shows nothing for a room without a time of day, or when it cannot be read", async () => {
    const assisted = vi.fn().mockResolvedValue(state());
    const view = render(<DayTime campaignId="c" sessionId="s" getCampaignWorldState={assisted} refreshKey="1" />);
    await waitFor(() => expect(assisted).toHaveBeenCalled());
    expect(view.container.textContent).toBe("");
    const broken = vi.fn().mockRejectedValue(new Error("offline"));
    view.rerender(<DayTime campaignId="c" sessionId="s" getCampaignWorldState={broken} refreshKey="1" />);
    await waitFor(() => expect(broken).toHaveBeenCalled());
    expect(view.container.textContent).toBe("");
  });
});
