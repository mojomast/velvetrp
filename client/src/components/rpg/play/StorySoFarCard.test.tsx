import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { StorySoFar } from "@velvet/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StorySoFarCard } from "./StorySoFarCard";

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const story = (hours: number): StorySoFar => ({
  lastPlayedAt: hoursAgo(hours),
  chapters: [
    { text: "They reached the harbour.", createdAt: hoursAgo(90) },
    { text: "They crossed the dock boss.", createdAt: hoursAgo(80) },
  ],
  latest: [{ hero: "Tessel", declaration: "I win over the dockhands", changes: ["Tessel takes a step"] }],
  heroes: [
    { name: "Tessel", place: "The Docks", aims: [{ title: "Take over the docks", open: ["Drive out the boss"] }] },
  ],
  companions: ["Mara"],
  clocks: [{ name: "The watch closes in", segments: 4, filled: 1 }],
});
const base = { campaignId: "campaign", sessionId: "room" };
/** This device has shown the room before. */
const knownDevice = () => localStorage.setItem("velvet.story-opened.v1:room", "1");
beforeEach(() => localStorage.clear());
afterEach(cleanup);

it("welcomes a returning player with the recap and lets them go on", async () => {
  render(<StorySoFarCard {...base} returning getStorySoFar={vi.fn().mockResolvedValue(story(72))} />);
  expect(await screen.findByText(/You last played 3 days ago/)).toBeTruthy();
  expect(screen.getByText("They crossed the dock boss.")).toBeTruthy();
  expect(screen.getByText(/I win over the dockhands/)).toBeTruthy();
  // One page to pick the story up from: the older chapter is in the Journal.
  expect(screen.queryByText("They reached the harbour.")).toBeNull();
  expect(screen.getByText(/Tessel is at The Docks/).textContent).toContain("Travelling with you: Mara");
  expect(screen.getByText(/Drive out the boss/)).toBeTruthy();
  expect(screen.getByText(/The watch closes in: 1 of 4/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Go on" }));
  expect(screen.queryByRole("region", { name: "Previously" })).toBeNull();
});

it("stays away from somebody who was just playing, or has started again", async () => {
  knownDevice();
  const read = vi.fn().mockResolvedValue(story(1));
  const view = render(<StorySoFarCard {...base} returning getStorySoFar={read} />);
  await waitFor(() => expect(read).toHaveBeenCalled());
  await Promise.resolve();
  expect(view.container.textContent).toBe("");
  cleanup();
  const later = vi.fn().mockResolvedValue(story(72));
  const again = render(<StorySoFarCard {...base} returning getStorySoFar={later} />);
  await screen.findByText(/You last played/);
  again.rerender(<StorySoFarCard {...base} returning playing getStorySoFar={later} />);
  expect(again.container.textContent).toBe("");
});

it("is always in the Journal, follows the turns, and never gets in the way of a failure", async () => {
  const read = vi.fn().mockResolvedValue(story(0));
  const view = render(<StorySoFarCard {...base} getStorySoFar={read} refreshKey="1" />);
  await screen.findByText("They crossed the dock boss.");
  expect(screen.queryByRole("button", { name: "Go on" })).toBeNull();
  view.rerender(<StorySoFarCard {...base} getStorySoFar={read} refreshKey="2" />);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  cleanup();
  const broken = render(<StorySoFarCard {...base} getStorySoFar={vi.fn().mockRejectedValue(new Error("down"))} />);
  await Promise.resolve();
  expect(broken.container.textContent).toBe("");
});

it("also tells the story on a device that has not shown it before, but not after one turn", async () => {
  const long = { ...story(0), latest: [1, 2, 3].map((n) => ({ ...story(0).latest[0]!, declaration: `Turn ${n}` })) };
  render(<StorySoFarCard {...base} returning getStorySoFar={vi.fn().mockResolvedValue(long)} />);
  await screen.findByRole("region", { name: "Previously" });
  expect(screen.queryByText(/You last played/)).toBeNull();
  cleanup();
  localStorage.clear();
  const read = vi.fn().mockResolvedValue(story(0));
  const early = render(<StorySoFarCard {...base} returning getStorySoFar={read} />);
  await waitFor(() => expect(read).toHaveBeenCalled());
  await Promise.resolve();
  expect(early.container.textContent).toBe("");
});

it("keeps the reminder to five sentences, and makes do with what changed", async () => {
  const text = [1, 2, 3, 4, 5, 6, 7].map((n) => `Thing ${n} happened.`).join(" ");
  const read = vi.fn().mockResolvedValue({ ...story(72), chapters: [{ text, createdAt: hoursAgo(80) }] });
  render(<StorySoFarCard {...base} returning getStorySoFar={read} />);
  expect((await screen.findByText(/Thing 7/)).textContent).toBe(text.slice(text.indexOf("Thing 3")));
  cleanup();
  const bare = vi.fn().mockResolvedValue({ ...story(72), chapters: [] });
  render(<StorySoFarCard {...base} returning getStorySoFar={bare} />);
  expect(await screen.findByText("Tessel takes a step.")).toBeTruthy();
});
