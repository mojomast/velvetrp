import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ApiProblem } from "@velvet/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, getCampaignPlayBootstrap } from "../api";
import { rememberInviteMade } from "./JoinLink";
import { JoinGate, JoinPage, partHere } from "./JoinPage";

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  getCampaignPlayBootstrap: vi.fn().mockRejectedValue(new Error("no game here")),
}));

const problem = (status: number, code: string) =>
  new ApiError(status, code, [], false, { code } as unknown as ApiProblem);
const token = "abc-DEF_123";
const link = { campaignId: "campaign-1", sessionId: "room-1", token };

beforeEach(() => window.history.replaceState(null, "", `/#/join/campaign-1/room-1/${token}`));
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});
const nameBox = () => screen.getByRole("textbox", { name: "What should the others call you?" });

it("takes the token off the address bar at once, asks for a name, joins and goes to the room", async () => {
  const redeem = vi.fn().mockResolvedValue({ principalId: "player-1", role: "player" });
  const onJoined = vi.fn();
  render(<JoinPage link={link} redeem={redeem} onJoined={onJoined} />);
  expect(window.location.href).not.toContain(token);
  expect(screen.getByRole("button", { name: "Join the game" })).toHaveProperty("disabled", true);
  fireEvent.change(nameBox(), { target: { value: "  Sam  " } });
  fireEvent.click(screen.getByRole("button", { name: "Join the game" }));
  await vi.waitFor(() => expect(onJoined).toHaveBeenCalledWith(link));
  expect(redeem).toHaveBeenCalledWith(token, "Sam");
  expect(`${window.location.pathname}${window.location.search}${window.location.hash}`).toBe(
    "/?deepLink#/campaign/campaign-1/play/room-1",
  );
});

it("keeps a name to 40 letters", () => {
  render(<JoinPage link={link} redeem={vi.fn()} onJoined={vi.fn()} />);
  fireEvent.change(nameBox(), { target: { value: "x".repeat(60) } });
  expect((nameBox() as HTMLInputElement).value).toHaveLength(40);
  expect(nameBox().getAttribute("maxlength")).toBe("40");
});

it("says plainly when the link was used or has run out, and offers no retry", async () => {
  render(
    <JoinPage link={link} redeem={vi.fn().mockRejectedValue(problem(400, "RPG_INVITE_INVALID"))} onJoined={vi.fn()} />,
  );
  fireEvent.change(nameBox(), { target: { value: "Sam" } });
  fireEvent.click(screen.getByRole("button", { name: "Join the game" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/used already or has run out/);
  expect(screen.queryByRole("button")).toBeNull();
});

it("says when the game cannot let others join yet", async () => {
  render(
    <JoinPage
      link={link}
      redeem={vi.fn().mockRejectedValue(problem(409, "RPG_INVITES_NOT_SET_UP"))}
      onJoined={vi.fn()}
    />,
  );
  fireEvent.change(nameBox(), { target: { value: "Sam" } });
  fireEvent.click(screen.getByRole("button", { name: "Join the game" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/can’t let other people join yet/);
});

it("lets them try again when the game could not be reached", async () => {
  const redeem = vi.fn().mockRejectedValueOnce(new TypeError("offline")).mockResolvedValueOnce({});
  const onJoined = vi.fn();
  render(<JoinPage link={link} redeem={redeem} onJoined={onJoined} />);
  fireEvent.change(nameBox(), { target: { value: "Sam" } });
  fireEvent.click(screen.getByRole("button", { name: "Join the game" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/couldn’t be reached/);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await vi.waitFor(() => expect(onJoined).toHaveBeenCalled());
  expect(redeem).toHaveBeenLastCalledWith(token, "Sam");
});

it("shows the join page instead of the app for an invite link, and the app once joined", async () => {
  const redeem = vi.fn().mockResolvedValue({ principalId: "player-1", role: "player" });
  render(
    <JoinGate redeem={redeem}>
      <p>The app</p>
    </JoinGate>,
  );
  expect(screen.queryByText("The app")).toBeNull();
  fireEvent.change(nameBox(), { target: { value: "Sam" } });
  fireEvent.click(screen.getByRole("button", { name: "Join the game" }));
  await screen.findByText("The app");
});

it("says a broken link is broken, and leaves every other address to the app", () => {
  window.history.replaceState(null, "", "/#/join/campaign-1");
  render(
    <JoinGate redeem={vi.fn()}>
      <p>The app</p>
    </JoinGate>,
  );
  expect(screen.getByRole("alert").textContent).toMatch(/doesn’t look right/);
  cleanup();
  window.history.replaceState(null, "", "/#/campaign/campaign-1");
  render(
    <JoinGate redeem={vi.fn()}>
      <p>The app</p>
    </JoinGate>,
  );
  expect(screen.getByText("The app")).toBeTruthy();
});

describe("a browser that is already in the game", () => {
  const owner = () => vi.fn().mockResolvedValue("owner");

  it("warns before the owner becomes the new player, and goes back to the game without using the invite", async () => {
    const redeem = vi.fn();
    const onJoined = vi.fn();
    const onBack = vi.fn();
    render(<JoinPage link={link} redeem={redeem} onJoined={onJoined} onBack={onBack} part={owner()} />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/already runs this game.*becomes the new player/);
    fireEvent.click(screen.getByRole("button", { name: "Go back to the game" }));
    expect(onBack).toHaveBeenCalledWith(link);
    expect(redeem).not.toHaveBeenCalled();
    expect(onJoined).not.toHaveBeenCalled();
    expect(`${window.location.pathname}${window.location.search}${window.location.hash}`).toBe(
      "/?deepLink#/campaign/campaign-1/play/room-1",
    );
  });

  it("joins anyway when asked", async () => {
    const redeem = vi.fn().mockResolvedValue({});
    const onJoined = vi.fn();
    render(<JoinPage link={link} redeem={redeem} onJoined={onJoined} part={owner()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Join anyway" }));
    fireEvent.change(nameBox(), { target: { value: "Sam" } });
    fireEvent.click(screen.getByRole("button", { name: "Join the game" }));
    await vi.waitFor(() => expect(onJoined).toHaveBeenCalledWith(link));
    expect(redeem).toHaveBeenCalledWith(token, "Sam");
  });

  it("waits for the check before using the invite up, even when Join is pressed at once", async () => {
    let answer!: (role: string | null) => void;
    const part = vi.fn(() => new Promise<string | null>((done) => (answer = done)));
    const redeem = vi.fn();
    render(<JoinPage link={link} redeem={redeem} onJoined={vi.fn()} part={part} />);
    fireEvent.change(nameBox(), { target: { value: "Sam" } });
    fireEvent.click(screen.getByRole("button", { name: "Join the game" }));
    answer("player");
    expect((await screen.findByRole("alert")).textContent).toMatch(/already plays in this game/);
    expect(redeem).not.toHaveBeenCalled();
    expect(part).toHaveBeenCalledWith("campaign-1", "room-1");
  });

  it("reads the owner only in a browser that made an invite, since any browser without a session reads as the owner", async () => {
    localStorage.clear();
    const bootstrap = (role: string) => ({ principal: { role } }) as never;
    vi.mocked(getCampaignPlayBootstrap).mockResolvedValue(bootstrap("owner"));
    expect(await partHere("campaign-1", "room-1")).toBeNull();
    rememberInviteMade("campaign-1");
    expect(await partHere("campaign-1", "room-1")).toBe("owner");
    expect(await partHere("campaign-2", "room-1")).toBeNull();
    vi.mocked(getCampaignPlayBootstrap).mockResolvedValue(bootstrap("player"));
    expect(await partHere("campaign-2", "room-1")).toBe("player");
    vi.mocked(getCampaignPlayBootstrap).mockRejectedValue(new Error("signed out"));
    expect(await partHere("campaign-1", "room-1")).toBeNull();
    localStorage.clear();
  });
});

describe("an invite pasted into a tab that is already open", () => {
  it("switches to the join page when only the hash changes, and takes the token off the address bar", async () => {
    window.history.replaceState(null, "", "/#/campaign/campaign-1");
    const redeem = vi.fn().mockResolvedValue({ principalId: "player-1", role: "player" });
    render(
      <JoinGate redeem={redeem}>
        <p>The app</p>
      </JoinGate>,
    );
    expect(screen.getByText("The app")).toBeTruthy();
    window.history.pushState(null, "", `/#/join/campaign-1/room-1/${token}`);
    window.dispatchEvent(new PopStateEvent("popstate"));
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await screen.findByRole("textbox", { name: "What should the others call you?" });
    expect(screen.queryByText("The app")).toBeNull();
    expect(window.location.href).not.toContain(token);
    // The second event for the same change does not turn the page into a broken-link page.
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.change(nameBox(), { target: { value: "Sam" } });
    fireEvent.click(screen.getByRole("button", { name: "Join the game" }));
    await screen.findByText("The app");
    expect(redeem).toHaveBeenCalledWith(token, "Sam");
  });

  it("goes back to the app when they leave the join page before joining", async () => {
    window.history.replaceState(null, "", "/#/campaign/campaign-1");
    render(
      <JoinGate redeem={vi.fn()}>
        <p>The app</p>
      </JoinGate>,
    );
    window.history.pushState(null, "", `/#/join/campaign-1/room-1/${token}`);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await screen.findByRole("textbox", { name: "What should the others call you?" });
    window.history.replaceState(null, "", "/#/campaign/campaign-1");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await screen.findByText("The app");
  });
});
