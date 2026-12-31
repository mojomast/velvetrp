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
  const heroes = [{ actorId: "o", name: "Orra Staple", place: "Rolling Furnace" }];
  const view = render(<SceneStrip place="Rolling Furnace" time={time} heroes={heroes} />);
  expect(screen.getByRole("heading", { name: "Rolling Furnace" })).toBeTruthy();
  expect(screen.getByText("Day 1, late afternoon")).toBeTruthy();
  expect(screen.getByText("O")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Hide the scene picture" }));
  expect(screen.queryByText("O")).toBeNull();
  // A slim strip of the picture stays, and still says what it shows.
  expect(screen.getByRole("img", { name: "Rolling Furnace, late afternoon. Orra is here." })).toBeTruthy();
  view.unmount();
  render(<SceneStrip place="Rolling Furnace" time={time} heroes={heroes} />);
  expect(screen.queryByText("O")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show the scene picture" }));
  expect(screen.getByText("O")).toBeTruthy();
});

it("counts heroes that do not fit, and names those who are elsewhere", () => {
  const heroes = ["Ada", "Bo", "Cy", "Dee", "Eve", "Fay", "Gus"].map((name) => ({
    actorId: name,
    name,
    place: "Slake",
  }));
  render(
    <SceneStrip
      place="Slake"
      time={null}
      heroes={[
        ...heroes,
        { actorId: "w", name: "Wren Tallow", place: "Concord Hall" },
        { actorId: "x", name: "Nobody Knows", place: null },
      ]}
    />,
  );
  expect(screen.getByText("+3")).toBeTruthy();
  expect(screen.getByText("Wren, at Concord Hall")).toBeTruthy();
  expect(screen.queryByText(/Nobody/)).toBeNull();
});

it("shows a chosen illustration instead of the painting, and the painting if it cannot be loaded", () => {
  const { container } = render(<SceneStrip place="Slake" time={time} image="/asset/1" />);
  const image = container.querySelector("img")!;
  expect(image.getAttribute("src")).toBe("/asset/1");
  fireEvent.error(image);
  expect(container.querySelector("img")).toBeNull();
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
