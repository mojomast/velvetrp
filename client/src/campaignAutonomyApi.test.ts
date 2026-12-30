import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, getCampaignAutonomy, getCampaignWorldState, setCampaignAutonomy } from "./api";

const response = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

const autonomy = {
  campaignId: "campaign",
  level: "autopilot" as const,
  maxBeatsPerTurn: 2,
  revision: 3,
  updatedAt: "2030-01-01T00:00:00.000Z",
};
const world = {
  facts: [{ subject: "Harbor", predicate: "status", value: "closed" }],
  statuses: [{ entity: "Mara", kind: "npc" as const, status: "active" }],
  clocks: [{ name: "Tide", segments: 6, filled: 2, status: "active" as const }],
  recentSummaries: [],
};

afterEach(() => vi.unstubAllGlobals());

describe("campaign autonomy and world state API", () => {
  it("reads autonomy from the exact campaign path without a body or cache", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(response(autonomy));
    vi.stubGlobal("fetch", fetch);
    await expect(getCampaignAutonomy("campaign")).resolves.toEqual(autonomy);
    expect(fetch.mock.calls[0]![0]).toBe("/api/rpg/v1/campaigns/campaign/autonomy");
    expect(fetch.mock.calls[0]![1]).toMatchObject({ method: "GET", cache: "no-store" });
    expect(fetch.mock.calls[0]![1]).not.toHaveProperty("body");
  });

  it("rejects an autonomy response for another campaign", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response({ ...autonomy, campaignId: "other" })));
    await expect(getCampaignAutonomy("campaign")).rejects.toThrow("did not match this campaign");
  });

  it("rejects a malformed autonomy response instead of trusting it", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response({ ...autonomy, level: "godmode" })));
    await expect(getCampaignAutonomy("campaign")).rejects.toThrow();
  });

  it("sends the exact PUT body with expectedRevision and JSON media type", async () => {
    const saved = { ...autonomy, level: "full" as const, maxBeatsPerTurn: 0, revision: 4 };
    const fetch = vi.fn().mockResolvedValueOnce(response(saved));
    vi.stubGlobal("fetch", fetch);
    await expect(
      setCampaignAutonomy("campaign", { level: "full", maxBeatsPerTurn: 0, expectedRevision: 3 }),
    ).resolves.toEqual(saved);
    const [path, init] = fetch.mock.calls[0]!;
    expect(path).toBe("/api/rpg/v1/campaigns/campaign/autonomy");
    expect(init.method).toBe("PUT");
    expect(new Headers(init.headers).get("Content-Type")).toBe("application/json");
    expect(JSON.parse(init.body)).toEqual({ level: "full", maxBeatsPerTurn: 0, expectedRevision: 3 });
  });

  it("refuses invented fields before any request is sent", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(
      setCampaignAutonomy("campaign", {
        level: "full",
        maxBeatsPerTurn: 9,
        expectedRevision: 3,
      } as unknown as Parameters<typeof setCampaignAutonomy>[1]),
    ).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("surfaces a stale-revision conflict as a 409 ApiError without retrying", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ code: "RPG_AUTONOMY_STALE" }), {
        status: 409,
        headers: { "Content-Type": "application/problem+json" },
      }),
    );
    vi.stubGlobal("fetch", fetch);
    const failure = await setCampaignAutonomy("campaign", {
      level: "autopilot",
      maxBeatsPerTurn: 1,
      expectedRevision: 1,
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).status).toBe(409);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("reads the strict player-safe world state for one room", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(response(world));
    vi.stubGlobal("fetch", fetch);
    await expect(getCampaignWorldState("campaign", "room")).resolves.toEqual(world);
    expect(fetch.mock.calls[0]![0]).toBe("/api/rpg/v1/campaigns/campaign/rooms/room/world-state");
    expect(fetch.mock.calls[0]![1]).toMatchObject({ method: "GET", cache: "no-store" });
  });

  it("rejects world state carrying undeclared identifiers", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response({ ...world, npcId: "secret-npc" })));
    await expect(getCampaignWorldState("campaign", "room")).rejects.toThrow();
  });
});
