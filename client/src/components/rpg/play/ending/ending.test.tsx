import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
// @ts-expect-error jsdom comes without types; it is used here only as the browser that opens the file.
import { JSDOM, VirtualConsole } from "jsdom";
import type { StoryReplay, StoryReplayTurn } from "@velvet/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { script, style } from "virtual:replay-page";
import { StoryEndingButton } from "./StoryEnding";
import { pageStory, replayFileName, replayHtml } from "./replayFile";
import { digestOf, lastSitting } from "./storyDigest";

const NOW = Date.now();
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
const turn = (minutesAgo: number, more: Partial<StoryReplayTurn> = {}): StoryReplayTurn => ({
  hero: 0,
  say: "I look around.",
  told: "It is quiet.",
  at: at(minutesAgo),
  roll: null,
  changes: [],
  major: false,
  people: [],
  time: { day: 1, clock: "09:00", words: "early morning", phase: "day" },
  heroes: [
    { place: 0, health: { current: 10, max: 10 } },
    { place: 1, health: { current: 8, max: 8 } },
  ],
  fight: null,
  ...more,
});
const unit = (name: string, hero: number | null, out = false) => ({
  name,
  hero,
  foe: hero === null,
  state: out ? "down" : "hurt",
  out,
  at: [hero ?? 2, 0] as [number, number],
});
const story = (): StoryReplay => ({
  title: "The Long Dusk",
  heroes: [
    { actorId: "actor-secret-1", name: "Tessel Venn" },
    { actorId: "actor-secret-2", name: "Orra Staple" },
  ],
  places: [
    { name: "Slake-Head", look: "town", description: "A square with a bell post." },
    { name: "Cold Kiln", look: "works", description: null },
  ],
  maps: [{ fight: 0, rows: ["#.."] }],
  turns: [
    turn(9000, {
      say: "I rest before the long day.",
      changes: [{ text: "Orra finds a ring", kind: "item" }],
      major: true,
    }),
    turn(50, {
      say: 'I bow. "Good evening to the whole of this fine company."',
      roll: { skill: "Persuasion", total: 17, needed: 12, outcome: "success" },
      changes: [
        { text: "Clue found: The well is dry.", kind: "clue" },
        { text: "10 minutes pass", kind: "time" },
      ],
      major: true,
      people: ["Mara Quill", "carter"],
    }),
    turn(40, {
      hero: 1,
      say: "I hit Voss. </script><script>window.pwned=1</script><!-- <img src=x onerror=window.pwned=1>",
      told: "Orra Staple swings. Tessel shouts.\n\nOrra's staff lands.",
      roll: { skill: "Athletics", total: 4, needed: 12, outcome: "failure" },
      fight: {
        id: 0,
        round: 1,
        over: false,
        units: [unit("Tessel Venn", 0), unit("Orra Staple", 1), unit("Voss", null)],
      },
    }),
    turn(30, {
      fight: {
        id: 0,
        round: 2,
        over: true,
        units: [unit("Tessel Venn", 0), unit("Orra Staple", 1), unit("Voss", null, true)],
      },
      time: { day: 1, clock: "22:00", words: "night", phase: "night" },
    }),
  ],
  cut: false,
  aims: [{ hero: "Tessel Venn", title: "Find the water", open: ["Ask the well keeper"] }],
});

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});
afterEach(cleanup);

it("sums up the last sitting from its records only", () => {
  expect(lastSitting(story().turns)).toHaveLength(3);
  const digest = digestOf(story(), NOW);
  expect(digest).toMatchObject({ today: true, turns: 3, people: ["Mara Quill"], won: 1, lost: 1 });
  // Not the turn of days ago, and not how a finished fight began.
  expect(digest.lines).toEqual(["The well is dry.", "The fight with Voss is over."]);
  expect(digest.best).toEqual({ hero: "Tessel Venn", words: "Good evening to the whole of this fine company." });
  expect(digestOf({ ...story(), turns: [] }, NOW).lines).toEqual([]);
});

it("keeps to six lines and lets the end of the day in", () => {
  const turns = Array.from({ length: 12 }, (_, index) =>
    turn(60 - index, { major: true, changes: [{ text: `Clue found: Number ${index}`, kind: "clue" }] }),
  );
  const { lines } = digestOf({ ...story(), turns }, NOW);
  expect(lines).toHaveLength(6);
  expect(lines.at(-1)).toBe("Number 11.");
});

it("writes a file without ids, dates or outside addresses, in which no text becomes markup", () => {
  const html = replayHtml(pageStory(story()), { script, style });
  expect(html).not.toMatch(/actor-secret|@velvet|local-owner/u);
  expect(html).not.toContain(at(40));
  const addresses = (html.match(/https?:\/\/[^\s"'`)]+/gu) ?? []).filter((url) => url !== "http://www.w3.org/2000/svg");
  expect(addresses).toEqual([]);
  expect(html).not.toMatch(/@import|<img|<iframe|importScripts/iu);
  expect(html).toContain("default-src 'none'");
  expect(html.match(/<script/gu)).toHaveLength(2);
  expect(html.length).toBeLessThan(400_000);
  expect(replayFileName("Ünder / the: Hill")).toBe("under-the-hill-replay.html");
  expect(replayFileName("***")).toBe("story-replay.html");
});

it("leaves out turns and names wherever they stand", () => {
  const page = pageStory(story(), { turns: new Set([0]), names: new Set([1]) });
  const text = JSON.stringify(page);
  expect(page.turns).toHaveLength(3);
  expect(text).not.toMatch(/Orra|Staple|long day/u);
  expect(page.turns[1]!.told).toBe("A hero swings. Tessel shouts.\n\nA hero's staff lands.");
  expect(page.heroes.map(({ name }) => name)).toEqual(["Tessel Venn", "A hero"]);
  expect(page.turns[1]!.fight!.units.map(({ name }) => name)).toEqual(["Tessel Venn", "A hero", "Voss"]);
});

it("plays in a browser of its own: forward, back, chapters, and by itself", async () => {
  const errors: unknown[] = [];
  const page = new JSDOM(replayHtml(pageStory(story()), { script, style }), {
    runScripts: "dangerously",
    virtualConsole: new VirtualConsole().on("jsdomError", (error: unknown) => {
      // There is no canvas here, so the plain sky stays, as in a browser that cannot paint.
      if (!/getContext|scrollTo|scrollBy/u.test(String(error))) errors.push(error);
    }),
    beforeParse(window: Window & typeof globalThis) {
      window.matchMedia = () => ({ matches: true }) as MediaQueryList;
      window.Element.prototype.scrollTo = () => {};
      window.scrollBy = () => {};
    },
  });
  const { document } = page.window;
  const press = (name: string) =>
    [...document.querySelectorAll("button")].find((button) => button.textContent === name)!.click();
  const turnText = () => document.querySelector(".turn")!.textContent!;
  expect(turnText()).toContain("I rest before the long day.");
  press("Next");
  expect(turnText()).toContain("Persuasion: rolled 17, needed 12");
  expect(document.querySelector("aside")!.textContent).toContain("The well is dry.");
  press("Next");
  // What a player typed is shown as they typed it.
  expect(turnText()).toContain("</script><script>window.pwned=1</script>");
  expect((page.window as unknown as { pwned?: number }).pwned).toBeUndefined();
  expect(document.querySelectorAll(".fight rect")).toHaveLength(3);
  press("Slake-Head by night");
  expect(document.querySelector(".where")!.textContent).toBe("4 of 4");
  expect(document.querySelector(".fight")!.textContent).toContain("The fight is over");
  press("Back");
  expect(document.querySelector(".where")!.textContent).toBe("3 of 4");
  press("Play");
  expect(document.querySelector(".play")!.textContent).toBe("Pause");
  press("Pause");
  expect(errors).toEqual([]);
  page.window.close();
});

it("shows a story without clock, places or aims, as a game master's table has it", () => {
  const plain = story();
  plain.aims = [];
  plain.places = [];
  plain.turns = plain.turns.map((one) => ({
    ...one,
    time: null,
    fight: null,
    heroes: one.heroes.map(() => ({ place: null, health: null })),
  }));
  expect(pageStory(plain)).toMatchObject({ chapters: [], places: [] });
  expect(digestOf(plain, NOW).open).toEqual([]);
});

it("ends the day, says what the file holds before saving, and goes back to the game", async () => {
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  let saved: Blob | undefined;
  URL.createObjectURL = (file) => {
    saved = file as Blob;
    return "blob:replay";
  };
  URL.revokeObjectURL = () => {};
  render(<StoryEndingButton campaignId="campaign" sessionId="room" getStoryReplay={async () => story()} />);
  fireEvent.click(screen.getByRole("button", { name: "End for today" }));
  const page = await screen.findByRole("dialog", { name: "End for today" });
  await within(page).findByText("The well is dry.");
  expect(page.textContent).toContain("1 won, 1 lost");
  expect(page.textContent).toContain("Find the water: ask the well keeper");
  fireEvent.click(within(page).getByRole("button", { name: "Save the replay" }));
  expect(page.textContent).toContain("It holds the players’ own words");
  fireEvent.click(within(page).getByRole("checkbox", { name: /instead of Orra Staple/ }));
  fireEvent.click(within(page).getByRole("button", { name: "Save the file" }));
  await within(page).findByText(/Saved as the-long-dusk-replay\.html/);
  expect(click).toHaveBeenCalledTimes(1);
  const text = await new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(saved!);
  });
  expect(text).toContain("Tessel Venn");
  expect(text).not.toContain("Orra");
  fireEvent.click(within(page).getByRole("button", { name: "Keep playing" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  click.mockRestore();
});

it("says so when the story cannot be read, and tries again", async () => {
  const read = vi
    .fn()
    .mockRejectedValueOnce(new Error("down"))
    .mockResolvedValue({ ...story(), turns: [] });
  render(<StoryEndingButton campaignId="campaign" sessionId="room" getStoryReplay={read} />);
  fireEvent.click(screen.getByRole("button", { name: "End for today" }));
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(await screen.findByText(/Nothing has happened yet/)).toBeTruthy();
});
