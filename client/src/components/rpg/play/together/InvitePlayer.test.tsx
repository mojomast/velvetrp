import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ApiProblem } from "@velvet/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError } from "../../../../api";
import { parseJoinLink } from "../../../../roleplay/JoinLink";
import { InvitePlayer, NOT_SET_UP, NOT_SET_UP_HELP, OPEN_SERVER_WARNING, type InvitePlayerProps } from "./InvitePlayer";

const problem = (status: number, code: string) =>
  new ApiError(status, code, [], false, { code } as unknown as ApiProblem);
const token = "abc-DEF_123";
const invite = { inviteId: "invite-1", role: "player" as const, expiresAt: "2030-01-05T14:05:00.000Z", token };
const seats = { choosing: false, heroes: [], room: false, fighting: false, invites: true };
const base = { origin: "https://table.example", pathname: "/" };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const props = (over: Partial<InvitePlayerProps> = {}): InvitePlayerProps => ({
  campaignId: "campaign-1",
  sessionId: "room-1",
  api: { createPlayerInvite: vi.fn().mockResolvedValue(invite), getRoomSeats: vi.fn().mockResolvedValue(seats) },
  readRevision: vi.fn().mockResolvedValue(4),
  base,
  ...over,
});

it("makes a link to copy, with its token after the #, when it stops working, and who can use it", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const given = props();
  render(<InvitePlayer {...given} />);
  fireEvent.click(screen.getByRole("button", { name: "Invite a player" }));
  const box = (await screen.findByLabelText("Send this link to a friend")) as HTMLInputElement;
  expect(given.api.createPlayerInvite).toHaveBeenCalledWith("campaign-1", 4);
  const url = new URL(box.value);
  expect(url.search).toBe("");
  expect(url.pathname).toBe("/");
  expect(parseJoinLink(url.hash)).toEqual({ campaignId: "campaign-1", sessionId: "room-1", token });
  expect(screen.getByText(/It stops working on .* at /)).toBeTruthy();
  expect(screen.getByText(/Anyone with this link can join as a player/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
  await screen.findByText(/Copied/);
  expect(writeText).toHaveBeenCalledWith(box.value);
});

it("selects the link when it cannot be copied for them", async () => {
  vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(new Error("no")) } });
  render(<InvitePlayer {...props()} />);
  fireEvent.click(screen.getByRole("button", { name: "Invite a player" }));
  await screen.findByLabelText("Send this link to a friend");
  fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
  await screen.findByText("The link is selected: copy it from there.");
});

it("says plainly when this server cannot let anybody else sign in, without making a link", async () => {
  const given = props({
    api: {
      createPlayerInvite: vi.fn(),
      getRoomSeats: vi.fn().mockResolvedValue({ ...seats, invites: false }),
    },
  });
  render(<InvitePlayer {...given} />);
  fireEvent.click(screen.getByRole("button", { name: "Invite a player" }));
  await screen.findByText(NOT_SET_UP);
  expect(screen.getByText(NOT_SET_UP_HELP).textContent).toContain("docs/operations.md");
  expect(given.api.createPlayerInvite).not.toHaveBeenCalled();
});

it("says the same when the server answers that invites are not set up", async () => {
  render(
    <InvitePlayer
      {...props({ api: { createPlayerInvite: vi.fn().mockRejectedValue(problem(409, "RPG_INVITES_NOT_SET_UP")) } })}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Invite a player" }));
  await screen.findByText(NOT_SET_UP);
});

it("tries once more with the latest revision when the game changed a moment ago", async () => {
  const createPlayerInvite = vi
    .fn()
    .mockRejectedValueOnce(problem(409, "RPG_CAMPAIGN_STALE"))
    .mockResolvedValueOnce(invite);
  const readRevision = vi.fn().mockResolvedValueOnce(4).mockResolvedValueOnce(5);
  render(<InvitePlayer {...props({ api: { createPlayerInvite }, readRevision })} />);
  fireEvent.click(screen.getByRole("button", { name: "Invite a player" }));
  await screen.findByLabelText("Send this link to a friend");
  expect(createPlayerInvite.mock.calls).toEqual([
    ["campaign-1", 4],
    ["campaign-1", 5],
  ]);
});

it("asks to try again when the link could not be made", async () => {
  const createPlayerInvite = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(invite);
  render(<InvitePlayer {...props({ api: { createPlayerInvite } })} />);
  fireEvent.click(screen.getByRole("button", { name: "Invite a player" }));
  expect((await screen.findByRole("alert")).textContent).toBe("The link couldn’t be made. Try again in a moment.");
  fireEvent.click(screen.getByRole("button", { name: "Invite a player" }));
  await waitFor(() => expect(screen.getByLabelText("Send this link to a friend")).toBeTruthy());
});

it("keeps focus with the invite while the link is made, then puts it on the new link and says it is ready", async () => {
  let done: (value: typeof invite) => void = () => {};
  const createPlayerInvite = vi
    .fn()
    .mockImplementation(() => new Promise<typeof invite>((resolve) => (done = resolve)));
  render(<InvitePlayer {...props({ api: { createPlayerInvite, getRoomSeats: vi.fn().mockResolvedValue(seats) } })} />);
  const button = screen.getByRole("button", { name: "Invite a player" });
  button.focus();
  fireEvent.click(button);
  const making = await screen.findByRole("button", { name: "Making a link…" });
  expect(document.activeElement).toBe(making);
  await waitFor(() => expect(createPlayerInvite).toHaveBeenCalled());
  done(invite);
  const box = await screen.findByLabelText("Send this link to a friend");
  await waitFor(() => expect(document.activeElement).toBe(box));
  expect(screen.getByRole("status").textContent).toBe("Your invite link is ready.");

  // Again for someone else: the button goes away, and focus comes back to the new link, not the page.
  screen.getByRole("button", { name: "Invite someone else" }).focus();
  fireEvent.click(screen.getByRole("button", { name: "Invite someone else" }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Making a link…" })));
  await waitFor(() => expect(createPlayerInvite).toHaveBeenCalledTimes(2));
  done({ ...invite, token: "second-token" });
  await waitFor(() => expect((document.activeElement as HTMLInputElement | null)?.value).toMatch(/second-token$/));
});

it("warns that the server lets anyone in as the owner unless everybody must sign in there", async () => {
  render(<InvitePlayer {...props()} />);
  fireEvent.click(screen.getByRole("button", { name: "Invite a player" }));
  await screen.findByLabelText("Send this link to a friend");
  expect(screen.getByText(OPEN_SERVER_WARNING).textContent).toContain("docs/operations.md");
  cleanup();
  render(
    <InvitePlayer
      {...props({
        api: {
          createPlayerInvite: vi.fn().mockResolvedValue(invite),
          getRoomSeats: vi.fn().mockResolvedValue({ ...seats, invitesSafe: true }),
        },
      })}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Invite a player" }));
  await screen.findByLabelText("Send this link to a friend");
  expect(screen.queryByText(OPEN_SERVER_WARNING)).toBeNull();
});
