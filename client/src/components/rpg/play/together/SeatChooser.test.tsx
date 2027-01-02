import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ApiProblem, RoomSeats } from "@velvet/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError } from "../../../../api";
import { SeatChooser, type SeatChooserProps } from "./SeatChooser";

const problem = (status: number, code: string) =>
  new ApiError(status, code, [], false, { code } as unknown as ApiProblem);
const seats = (over: Partial<RoomSeats> = {}): RoomSeats => ({
  choosing: true,
  heroes: [
    { actorId: "wren", name: "Wren Ashdown", about: "A quiet scout" },
    { actorId: "bran", name: "Bran", about: "A loud smith" },
  ],
  room: true,
  fighting: false,
  ...over,
});
afterEach(cleanup);
const props = (over: Partial<SeatChooserProps> = {}): SeatChooserProps => ({
  campaignId: "campaign-1",
  sessionId: "room-1",
  api: {
    getRoomSeats: vi.fn().mockResolvedValue(seats()),
    takeRoomSeat: vi.fn().mockResolvedValue({ actorId: "wren" }),
  },
  onSeated: vi.fn(),
  ...over,
});

it("shows the free heroes with what they are, and plays the one picked", async () => {
  const given = props({ creator: () => null });
  render(<SeatChooser {...given} />);
  expect(await screen.findByRole("heading", { name: "Choose your hero" })).toBeTruthy();
  expect(screen.getByText("A quiet scout")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Make my own hero" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Play this hero: Wren Ashdown" }));
  await waitFor(() => expect(given.onSeated).toHaveBeenCalledWith("wren"));
  expect(given.api.takeRoomSeat).toHaveBeenCalledWith("campaign-1", "room-1", { actorId: "wren" });
});

it("reads the list again and says so when somebody else took the hero first", async () => {
  const getRoomSeats = vi
    .fn()
    .mockResolvedValueOnce(seats())
    .mockResolvedValueOnce(seats({ heroes: [seats().heroes[1]!] }));
  const given = props({
    api: { getRoomSeats, takeRoomSeat: vi.fn().mockRejectedValue(problem(409, "RPG_SEAT_TAKEN")) },
  });
  render(<SeatChooser {...given} />);
  fireEvent.click(await screen.findByRole("button", { name: "Play this hero: Wren Ashdown" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Someone else just took that hero. Pick another one.");
  expect(screen.queryByText("Wren Ashdown")).toBeNull();
  expect(screen.getByText("Bran")).toBeTruthy();
  expect(given.onSeated).not.toHaveBeenCalled();
});

it("asks them to wait out a fight", async () => {
  render(
    <SeatChooser
      {...props({ api: { getRoomSeats: vi.fn().mockResolvedValue(seats({ fighting: true })), takeRoomSeat: vi.fn() } })}
    />,
  );
  expect(await screen.findByText(/join in as soon as it ends/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Play this hero/ })).toBeNull();
  expect(screen.getByRole("button", { name: "Look again" })).toBeTruthy();
});

it("offers to make a hero only when there is room and a maker", async () => {
  const api = { getRoomSeats: vi.fn().mockResolvedValue(seats({ heroes: [], room: false })), takeRoomSeat: vi.fn() };
  render(<SeatChooser {...props({ api, creator: () => null })} />);
  expect(await screen.findByText(/the table is full/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Make my own hero" })).toBeNull();
});

it("brings a hero they made with its campaign character", async () => {
  const takeRoomSeat = vi.fn().mockResolvedValue({ actorId: "mine" });
  const onSeated = vi.fn();
  const creator = vi.fn((bring: (id: string) => Promise<unknown>, close: () => void) => (
    <div>
      <button type="button" onClick={() => void bring("made-1")}>
        Finish
      </button>
      <button type="button" onClick={close}>
        Close maker
      </button>
    </div>
  ));
  render(
    <SeatChooser
      {...props({
        api: { getRoomSeats: vi.fn().mockResolvedValue(seats({ heroes: [] })), takeRoomSeat },
        creator,
        onSeated,
      })}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Make my own hero" }));
  fireEvent.click(screen.getByRole("button", { name: "Finish" }));
  await waitFor(() => expect(onSeated).toHaveBeenCalledWith("mine"));
  expect(takeRoomSeat).toHaveBeenCalledWith("campaign-1", "room-1", { campaignCharacterId: "made-1" });
});

it("lets them bring a finished hero in again when joining failed", async () => {
  const takeRoomSeat = vi
    .fn()
    .mockRejectedValueOnce(problem(409, "RPG_SEAT_TAKEN"))
    .mockResolvedValueOnce({ actorId: "mine" });
  const onSeated = vi.fn();
  render(
    <SeatChooser
      {...props({
        api: { getRoomSeats: vi.fn().mockResolvedValue(seats({ heroes: [] })), takeRoomSeat },
        onSeated,
        creator: (bring, close) => (
          <button type="button" onClick={() => void bring("made-1").catch(close)}>
            Finish
          </button>
        ),
      })}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Make my own hero" }));
  fireEvent.click(screen.getByRole("button", { name: "Finish" }));
  fireEvent.click(await screen.findByRole("button", { name: "Bring in the hero you made" }));
  await waitFor(() => expect(onSeated).toHaveBeenCalledWith("mine"));
  expect(takeRoomSeat).toHaveBeenLastCalledWith("campaign-1", "room-1", { campaignCharacterId: "made-1" });
});

it("gives way to the composer when there is nothing to choose", async () => {
  render(
    <SeatChooser
      {...props({
        api: { getRoomSeats: vi.fn().mockResolvedValue(seats({ choosing: false, heroes: [] })), takeRoomSeat: vi.fn() },
      })}
    >
      <p>Composer</p>
    </SeatChooser>,
  );
  expect(await screen.findByText("Composer")).toBeTruthy();
});

it("offers to look again when the heroes could not be read", async () => {
  const getRoomSeats = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(seats());
  render(<SeatChooser {...props({ api: { getRoomSeats, takeRoomSeat: vi.fn() } })} />);
  fireEvent.click(await screen.findByRole("button", { name: "Look again" }));
  expect(await screen.findByRole("heading", { name: "Choose your hero" })).toBeTruthy();
});

it("keeps the free heroes playable after the hero maker is closed", async () => {
  const given = props({
    creator: (_bring, close) => (
      <button type="button" onClick={close}>
        Back to the free heroes
      </button>
    ),
  });
  render(<SeatChooser {...given} />);
  fireEvent.click(await screen.findByRole("button", { name: "Make my own hero" }));
  fireEvent.click(screen.getByRole("button", { name: "Back to the free heroes" }));
  fireEvent.click(screen.getByRole("button", { name: "Play this hero: Wren Ashdown" }));
  await waitFor(() => expect(given.onSeated).toHaveBeenCalledWith("wren"));
});
