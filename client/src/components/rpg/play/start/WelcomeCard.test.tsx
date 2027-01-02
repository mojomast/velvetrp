import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import type { StorySoFar } from "@velvet/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FIRST_MOVES } from "./firstMoves";
import { useWelcomeSeen } from "./useWelcomeSeen";
import { WelcomeCard, welcomeLine } from "./WelcomeCard";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const props = {
  heroName: "Orra Staple",
  campaignId: "campaign",
  sessionId: "room",
  place: "Slake-Head",
  description: "The busiest crossing. Road-worn.",
  moves: FIRST_MOVES,
  disabled: false,
};
const story: StorySoFar = {
  lastPlayedAt: "2030-01-01T00:00:00.000Z",
  chapters: [{ text: "The bell fell silent. Nobody knows who cut the rope.", createdAt: "2030-01-01T00:00:00.000Z" }],
  latest: [],
  heroes: [],
  companions: [],
  clocks: [],
};

it("says who you play, what is going on and how to play, with moves that only fill the composer", () => {
  const onPick = vi.fn();
  const onDismiss = vi.fn();
  render(<WelcomeCard {...props} onPick={onPick} onDismiss={onDismiss} onHelp={vi.fn()} />);
  expect(screen.getByRole("heading", { name: "You are playing Orra" })).toBeTruthy();
  expect(screen.getByText("You are at Slake-Head. The busiest crossing.")).toBeTruthy();
  expect(screen.getByRole("list", { name: "How to play" }).textContent).toContain(
    "Say what your hero does, in your own words.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Look around" }));
  expect(onPick).toHaveBeenCalledWith(FIRST_MOVES[0]!.text);
  expect(onDismiss).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Got it" }));
  expect(onDismiss).toHaveBeenCalledOnce();
});

it("tells the story so far in one sentence where there is one", async () => {
  const getStorySoFar = vi.fn().mockResolvedValue(story);
  render(
    <WelcomeCard {...props} getStorySoFar={getStorySoFar} onPick={vi.fn()} onDismiss={vi.fn()} onHelp={vi.fn()} />,
  );
  expect(await screen.findByText("So far: Nobody knows who cut the rope.")).toBeTruthy();
  expect(getStorySoFar).toHaveBeenCalledWith("campaign", "room");
  expect(welcomeLine({})).toBe("The story is about to begin.");
  expect(welcomeLine({ place: "Cold Kiln" })).toBe("You are at Cold Kiln. The story is about to begin.");
});

it("remembers a put-away welcome for this hero in this campaign, and puts it away once play starts", () => {
  const first = renderHook(() => useWelcomeSeen("campaign", "orra", false));
  expect(first.result.current[0]).toBe(false);
  act(() => first.result.current[1]());
  expect(first.result.current[0]).toBe(true);
  first.unmount();
  expect(renderHook(() => useWelcomeSeen("campaign", "orra", false)).result.current[0]).toBe(true);
  expect(renderHook(() => useWelcomeSeen("campaign", "wren", false)).result.current[0]).toBe(false);
  expect(renderHook(() => useWelcomeSeen("other", "orra", false)).result.current[0]).toBe(false);
  const playing = renderHook(({ on }) => useWelcomeSeen("campaign", "tessel", on), { initialProps: { on: false } });
  playing.rerender({ on: true });
  expect(playing.result.current[0]).toBe(true);
  expect(localStorage.getItem("velvet.welcome-seen.v1:campaign:tessel")).toBe("1");
});
