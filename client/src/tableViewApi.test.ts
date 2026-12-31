import { afterEach, describe, expect, it, vi } from "vitest";
import { getTableView } from "./api";

const response = (value: unknown) =>
  new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });
const view = {
  scene: { place: "Slake-Head", description: null, look: "town" as const },
  time: null,
  here: [],
  followers: [],
  party: [],
  aims: [],
  clocks: [],
  wanted: [],
  fight: null,
  ideas: [],
  at: "2030-01-01T00:00:00.000Z",
};

afterEach(() => vi.unstubAllGlobals());

describe("table view API", () => {
  it("reads one hero's view of a room without a body or cache", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(response(view));
    vi.stubGlobal("fetch", fetch);
    await expect(getTableView("campaign", "room", "hero")).resolves.toEqual(view);
    expect(fetch.mock.calls[0]![0]).toBe("/api/rpg/v1/campaigns/campaign/rooms/room/actors/hero/table-view");
    expect(fetch.mock.calls[0]![1]).toMatchObject({ method: "GET", cache: "no-store" });
    expect(fetch.mock.calls[0]![1]).not.toHaveProperty("body");
  });

  it("rejects a view carrying anything undeclared", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response({ ...view, gmNotes: "secret" })));
    await expect(getTableView("campaign", "room", "hero")).rejects.toThrow();
  });
});
