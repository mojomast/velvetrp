import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, ApiInputError } from "./api";
import { madeInviteHere } from "./roleplay/JoinLink";
import { createPlayerInvite, getRoomSeats, redeemInvite, takeRoomSeat } from "./togetherApi";

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
const problem = (status: number, code: string) =>
  json(
    {
      type: "https://velvet.invalid/problems/x",
      title: "x",
      status,
      detail: "x",
      code,
      requestId: "req-1",
      error: code,
    },
    status,
  );
const invite = {
  inviteId: "invite-1",
  role: "player",
  expiresAt: "2030-01-01T00:00:00.000Z",
  token: "abc-DEF_123",
};
const seats = {
  choosing: true,
  heroes: [{ actorId: "hero-1", name: "Wren", about: "Scout" }],
  room: true,
  fighting: false,
};

afterEach(() => vi.unstubAllGlobals());

describe("playing together API", () => {
  it("makes a player invite against the game's revision", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json(invite));
    vi.stubGlobal("fetch", fetch);
    await expect(createPlayerInvite("campaign-1", 7, "invite-key-1")).resolves.toEqual(invite);
    const [path, init] = fetch.mock.calls[0]!;
    expect(path).toBe("/api/rpg/v1/campaigns/campaign-1/invites");
    expect(init).toMatchObject({ method: "POST", cache: "no-store" });
    expect(JSON.parse(init.body)).toEqual({ role: "player", expectedRevision: 7, idempotencyKey: "invite-key-1" });
    expect(new Headers(init.headers).get("content-type")).toBe("application/json");
  });

  it("remembers on this device that it made an invite to the game, and only once one was made", async () => {
    localStorage.clear();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(problem(409, "RPG_INVITES_NOT_SET_UP")));
    await createPlayerInvite("campaign-1", 7).catch(() => undefined);
    expect(madeInviteHere("campaign-1")).toBe(false);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json(invite)));
    await createPlayerInvite("campaign-1", 7);
    expect(madeInviteHere("campaign-1")).toBe(true);
    expect(madeInviteHere("campaign-2")).toBe(false);
  });

  it("passes on why an invite could not be made", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(problem(409, "RPG_INVITES_NOT_SET_UP")));
    const failure = await createPlayerInvite("campaign-1", 7).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).code).toBe("RPG_INVITES_NOT_SET_UP");
  });

  it("redeems with the name in the body, never in the address", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ principalId: "player-1", role: "player" }));
    vi.stubGlobal("fetch", fetch);
    await expect(redeemInvite("abc-DEF_123", "Sam")).resolves.toEqual({ principalId: "player-1", role: "player" });
    const [path, init] = fetch.mock.calls[0]!;
    expect(path).toBe("/api/rpg/v1/invites/redeem");
    expect(JSON.parse(init.body)).toEqual({ token: "abc-DEF_123", name: "Sam" });
  });

  it("refuses a broken token or a long name before sending anything", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(redeemInvite("not a token")).rejects.toBeInstanceOf(ApiInputError);
    await expect(redeemInvite("abc", "x".repeat(41))).rejects.toBeInstanceOf(ApiInputError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reads the seats and takes one", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json(seats))
      .mockResolvedValueOnce(json({ actorId: "hero-1" }));
    vi.stubGlobal("fetch", fetch);
    await expect(getRoomSeats("campaign-1", "room-1")).resolves.toEqual(seats);
    expect(fetch.mock.calls[0]![0]).toBe("/api/rpg/v1/campaigns/campaign-1/rooms/room-1/seats");
    await expect(takeRoomSeat("campaign-1", "room-1", { actorId: "hero-1" })).resolves.toEqual({ actorId: "hero-1" });
    expect(fetch.mock.calls[1]![0]).toBe("/api/rpg/v1/campaigns/campaign-1/rooms/room-1/seat-commands");
    expect(JSON.parse(fetch.mock.calls[1]![1].body)).toEqual({ actorId: "hero-1" });
  });

  it("rejects seats carrying anything undeclared", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json({ ...seats, secret: 1 })));
    await expect(getRoomSeats("campaign-1", "room-1")).rejects.toThrow();
  });
});
