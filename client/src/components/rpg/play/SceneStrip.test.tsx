import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SceneStrip } from "./SceneStrip";

const time = { day: 1, clock: "17:00", words: "late afternoon", phase: "evening" as const };
beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("names the place and the time, and remembers that the picture was folded away", () => {
  const view = render(<SceneStrip place="Rolling Furnace" time={time} picture={<i>picture</i>} />);
  expect(screen.getByRole("heading", { name: "Rolling Furnace" })).toBeTruthy();
  expect(screen.getByText("Day 1, late afternoon")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Hide the scene picture" }));
  expect(screen.queryByText("picture")).toBeNull();
  view.unmount();
  render(<SceneStrip place="Rolling Furnace" time={time} picture={<i>picture</i>} />);
  expect(screen.queryByText("picture")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show the scene picture" }));
  expect(screen.getByText("picture")).toBeTruthy();
});

it("folds without browser storage too", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  render(<SceneStrip place="Rolling Furnace" time={null} />);
  fireEvent.click(screen.getByRole("button", { name: "Hide the scene picture" }));
  expect(screen.getByRole("button", { name: "Show the scene picture" })).toBeTruthy();
});
