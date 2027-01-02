import { describe, expect, it } from "vitest";
import { isJoinRoute, joinLinkFor, parseJoinLink, roomAddressFor } from "./JoinLink";
import { navigationFromRoute } from "./route";

const token = "Zm9vYmFyLWJhei1xdXV4LXRva2VuLXZhbHVlLTEyMzQ1Njc4";
const base = { origin: "https://table.example", pathname: "/" };

describe("join links", () => {
  it("keeps the whole invite after the #, and reads it back", () => {
    const link = joinLinkFor(base, { campaignId: "campaign-1", sessionId: "room-1", token });
    expect(link).toBe(`https://table.example/#/join/campaign-1/room-1/${token}`);
    const url = new URL(link);
    // Nothing of the invite is in the part a browser sends to the server.
    expect(`${url.pathname}${url.search}`).toBe("/");
    expect(parseJoinLink(url.hash)).toEqual({ campaignId: "campaign-1", sessionId: "room-1", token });
  });

  it("refuses a link with a part missing, too many parts, or a wrong token", () => {
    expect(parseJoinLink("#/join/campaign-1/room-1")).toBeNull();
    expect(parseJoinLink(`#/join/campaign-1/room-1/${token}/more`)).toBeNull();
    expect(parseJoinLink("#/join/campaign-1/room-1/not a token")).toBeNull();
    expect(parseJoinLink(`#/join/${"x".repeat(300)}/room-1/${token}`)).toBeNull();
    expect(parseJoinLink("#/join/campaign-1/room-1/%E0%A4%A")).toBeNull();
    expect(parseJoinLink(`#/campaign/campaign-1/play/room-1`)).toBeNull();
  });

  it("knows a broken invite address from an ordinary one", () => {
    expect(isJoinRoute("#/join")).toBe(true);
    expect(isJoinRoute("#/join/campaign-1")).toBe(true);
    expect(isJoinRoute("#/campaign/campaign-1")).toBe(false);
    expect(isJoinRoute("")).toBe(false);
  });

  it("is never taken for one of the app's own places, so the token is never saved as one", () => {
    expect(navigationFromRoute(`#/join/campaign-1/room-1/${token}`)).toBeNull();
  });

  it("leads on to the room it was made for", () => {
    const address = roomAddressFor("/", { campaignId: "campaign-1", sessionId: "room-1" });
    expect(address).toBe("/?deepLink#/campaign/campaign-1/play/room-1");
    expect(navigationFromRoute(new URL(address, base.origin).hash)).toEqual({
      view: "campaign-play",
      campaignId: "campaign-1",
      sessionId: "room-1",
    });
  });
});
