import { readFileSync } from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StoryLight, ThemeButton, ThemePicker } from "./ThemeControls";
import { readTheme, setStoryPhase, startTheme, THEME_KEY } from "./theme";

const OLD_KEY = "velvet.campaign-workbench.v1";
const html = readFileSync(path.resolve(process.cwd(), "index.html"), "utf8");
const firstPaint = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
const metaTag = /<meta\s+name="theme-color"[\s\S]*?\/>/.exec(html)![0];

const root = document.documentElement;
const shown = () => `${root.dataset.theme}${root.dataset.contrast ? " more" : ""}`;
const frame = () => document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content;

/** A device whose wishes can change while the page is open. */
let device: { dark: boolean; contrast: boolean };
let heard: Set<() => void>;
let stop = () => {};
const wish = (next: Partial<typeof device>) =>
  act(() => {
    Object.assign(device, next);
    heard.forEach((listener) => listener());
  });

beforeEach(() => {
  device = { dark: false, contrast: false };
  heard = new Set();
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return query.includes("dark") ? device.dark : query.includes("contrast") ? device.contrast : false;
    },
    addEventListener: (_: string, listener: () => void) => heard.add(listener),
    removeEventListener: (_: string, listener: () => void) => heard.delete(listener),
  }));
  document.head.innerHTML = metaTag;
});
afterEach(() => {
  stop();
  stop = () => {};
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  document.head.innerHTML = "";
  delete root.dataset.theme;
  delete root.dataset.contrast;
});
const start = () => {
  stop();
  stop = startTheme();
};

describe("the theme before the first paint", () => {
  const stored: [string, unknown, unknown][] = [
    ["nothing", null, null],
    ...["light", "dark", "device", "story", "velvet"].flatMap((choice) =>
      [true, false, null].map((contrast): [string, unknown, unknown] => [
        `${choice}, contrast ${contrast}`,
        { choice, contrast, story: null },
        null,
      ]),
    ),
    ["story by day", { choice: "story", contrast: null, story: "light" }, null],
    ["story at night", { choice: "story", contrast: null, story: "dark" }, null],
    ...["system", "light", "dark", "contrast"].map((theme): [string, unknown, unknown] => [
      `the old ${theme}`,
      null,
      { theme, density: "compact" },
    ]),
    ["the new one over the old", { choice: "light", contrast: false, story: null }, { theme: "contrast" }],
  ];

  it.each(stored)("is what the app then shows: %s", (_, value, old) => {
    for (const dark of [false, true])
      for (const contrast of [false, true]) {
        localStorage.clear();
        if (value) localStorage.setItem(THEME_KEY, JSON.stringify(value));
        if (old) localStorage.setItem(OLD_KEY, JSON.stringify(old));
        Object.assign(device, { dark, contrast });
        delete root.dataset.theme;
        delete root.dataset.contrast;
        new Function(firstPaint)();
        const early = [shown(), frame()];
        start();
        expect([shown(), frame()]).toEqual(early);
      }
  });

  it("survives a broken store", () => {
    localStorage.setItem(THEME_KEY, "{");
    new Function(firstPaint)();
    expect(shown()).toBe("light");
    start();
    expect(shown()).toBe("light");
  });
});

describe("choosing the theme", () => {
  it("takes over what was chosen before there was a key for it, once", () => {
    localStorage.setItem(OLD_KEY, JSON.stringify({ theme: "contrast", density: "compact" }));
    start();
    expect(shown()).toBe("dark more");
    // The play screen writes its preferences without a theme from now on.
    localStorage.setItem(OLD_KEY, JSON.stringify({ density: "compact" }));
    expect(readTheme()).toMatchObject({ choice: "dark", contrast: true });
  });

  it("offers four choices and high contrast as a switch of its own", () => {
    start();
    render(<ThemePicker />);
    expect(screen.getAllByRole("radio").map((radio) => radio.getAttribute("aria-label"))).toEqual([
      "Light",
      "Dark",
      "Same as device",
      "With the story",
    ]);
    expect((screen.getByRole("radio", { name: "Same as device" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("switch", { name: /High contrast/ }));
    expect(shown()).toBe("light more");
    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(shown()).toBe("dark more");
    fireEvent.click(screen.getByRole("switch", { name: /High contrast/ }));
    expect(shown()).toBe("dark");
    expect(JSON.parse(localStorage.getItem(THEME_KEY)!)).toMatchObject({ choice: "dark", contrast: false });
  });

  it("switches from what is on the screen with the button in the bar", () => {
    device.dark = true;
    start();
    render(<ThemeButton />);
    fireEvent.click(screen.getByRole("button", { name: "Switch to light colours" }));
    expect(shown()).toBe("light");
    fireEvent.click(screen.getByRole("button", { name: "Switch to dark colours" }));
    expect(shown()).toBe("dark");
  });

  it("follows the device live, but only while it was asked to", () => {
    start();
    wish({ dark: true });
    expect(shown()).toBe("dark");
    wish({ contrast: true });
    expect(shown()).toBe("dark more");
    render(<ThemePicker />);
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    wish({ dark: false });
    wish({ dark: true });
    expect(shown()).toBe("light more");
  });

  it("follows the choice made in another tab", () => {
    start();
    localStorage.setItem(THEME_KEY, JSON.stringify({ choice: "dark", contrast: null, story: null }));
    act(() => void window.dispatchEvent(new StorageEvent("storage", { key: THEME_KEY })));
    expect(shown()).toBe("dark");
  });
});

describe("with the story", () => {
  it("is dark after dusk and light by day, and never in the middle of a turn", () => {
    start();
    const { rerender } = render(
      <>
        <ThemePicker />
        <StoryLight phase="day" settled />
      </>,
    );
    fireEvent.click(screen.getByRole("radio", { name: "With the story" }));
    expect(shown()).toBe("light");
    rerender(<StoryLight phase="evening" settled={false} />);
    expect(shown()).toBe("light");
    rerender(<StoryLight phase="evening" settled />);
    expect(shown()).toBe("dark");
    rerender(<StoryLight phase="night" settled />);
    expect(shown()).toBe("dark");
    rerender(<StoryLight phase="dawn" settled />);
    expect(shown()).toBe("light");
  });

  it("starts the next visit in the light the story had", () => {
    localStorage.setItem(THEME_KEY, JSON.stringify({ choice: "story", contrast: null, story: null }));
    start();
    setStoryPhase("night");
    start();
    expect(shown()).toBe("dark");
  });

  it("leaves every other choice alone", () => {
    localStorage.setItem(THEME_KEY, JSON.stringify({ choice: "light", contrast: null, story: null }));
    start();
    setStoryPhase("night");
    expect(shown()).toBe("light");
  });
});
