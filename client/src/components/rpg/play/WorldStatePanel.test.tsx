import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorldStatePanel, type WorldStatePanelApi } from "./WorldStatePanel";

const world = {
  facts: [{ subject: "Harbor", predicate: "is", value: "closed to ships" }],
  statuses: [
    { entity: "Mara", kind: "npc" as const, status: "wounded" },
    { entity: "Dock Road", kind: "route" as const, status: "flooded" },
  ],
  clocks: [{ name: "Tide", segments: 6, filled: 2, status: "active" as const }],
  recentSummaries: [],
};

function api(getCampaignWorldState: WorldStatePanelApi["getCampaignWorldState"]): WorldStatePanelApi {
  return { getCampaignWorldState };
}

describe("WorldStatePanel", () => {
  afterEach(cleanup);

  it("lists facts, notable statuses and clocks with progress as 2 of 6", async () => {
    render(
      <WorldStatePanel
        campaignId="campaign"
        sessionId="room"
        refreshKey="a"
        api={api(vi.fn().mockResolvedValue(world))}
      />,
    );
    expect(await screen.findByText("Harbor")).toBeTruthy();
    expect(screen.getByText(/closed to ships/)).toBeTruthy();
    expect(screen.getByText("Mara", { exact: false })).toBeTruthy();
    expect(screen.getByText("flooded", { exact: false })).toBeTruthy();
    expect(screen.getByText("Tide")).toBeTruthy();
    expect(screen.getByText("2 of 6")).toBeTruthy();
  });

  it("shows each companion's voiced principles and a word for how they feel, without numbers", async () => {
    const companions = [
      { name: "Orra", feeling: "close to leaving" as const, principles: ["will not have you rob the poor"] },
      { name: "Brann", feeling: "devoted" as const, principles: [] },
    ];
    render(
      <WorldStatePanel
        campaignId="campaign"
        sessionId="room"
        refreshKey="a"
        api={api(vi.fn().mockResolvedValue({ ...world, facts: [], statuses: [], clocks: [], companions }))}
      />,
    );
    expect(await screen.findByText("Orra")).toBeTruthy();
    expect(screen.getByText("(close to leaving)")).toBeTruthy();
    expect(screen.getByText("will not have you rob the poor")).toBeTruthy();
    expect(screen.getByText("(devoted)")).toBeTruthy();
    expect(screen.queryByText(/Nothing has been settled/)).toBeNull();
    expect(screen.getByRole("region").textContent).not.toMatch(/\d/);
  });

  it("shows a calm empty state when nothing has been settled", async () => {
    render(
      <WorldStatePanel
        campaignId="campaign"
        sessionId="room"
        refreshKey="a"
        api={api(vi.fn().mockResolvedValue({ ...world, facts: [], statuses: [], clocks: [] }))}
      />,
    );
    expect(await screen.findByText(/Nothing has been settled in the world yet/)).toBeTruthy();
  });

  it("shows loading first and an alert on failure", async () => {
    render(
      <WorldStatePanel
        campaignId="campaign"
        sessionId="room"
        refreshKey="a"
        api={api(vi.fn().mockRejectedValue(new Error("down")))}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain("Loading world state");
    expect((await screen.findByRole("alert")).textContent).toContain("could not be loaded");
  });

  it("reloads when the refresh key changes and not on unrelated re-renders", async () => {
    const read = vi.fn().mockResolvedValue(world);
    const client = api(read);
    const view = render(<WorldStatePanel campaignId="campaign" sessionId="room" refreshKey="turn-1" api={client} />);
    await screen.findByText("Tide");
    view.rerender(<WorldStatePanel campaignId="campaign" sessionId="room" refreshKey="turn-1" api={client} />);
    expect(read).toHaveBeenCalledTimes(1);
    view.rerender(<WorldStatePanel campaignId="campaign" sessionId="room" refreshKey="turn-2" api={client} />);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(read).toHaveBeenLastCalledWith("campaign", "room");
  });
});
