import { useSyncExternalStore } from "react";

/** What the reader asked for. "device" follows the operating system, "story" follows the hour in the game. */
export type ThemeChoice = "light" | "dark" | "device" | "story";
export type Light = "light" | "dark";
export interface ThemeSettings {
  readonly choice: ThemeChoice;
  /** Null until the reader decides: then the device does. */
  readonly contrast: boolean | null;
  /** The light of the story when it was last seen, so that the next visit starts in it. */
  readonly story: Light | null;
}
export interface ThemeState extends ThemeSettings {
  /** What is on the screen now. */
  readonly light: Light;
  readonly highContrast: boolean;
}

export const THEME_KEY = "velvet.theme.v1";
/** Before there was a key of its own, the theme was one of the play screen's preferences. */
const OLD_KEY = "velvet.campaign-workbench.v1";
const CHOICES: readonly unknown[] = ["light", "dark", "device", "story"];
const DARK = "(prefers-color-scheme: dark)";
const MORE_CONTRAST = "(prefers-contrast: more)";

const matches = (query: string): boolean =>
  typeof window.matchMedia === "function" && Boolean(window.matchMedia(query)?.matches);

/**
 * index.html has the same reading and resolving in a few lines of its own, because it must be done before the first
 * paint. theme.test.ts runs both on the same cases.
 */
export function readTheme(): ThemeSettings {
  const read = (key: string): Record<string, unknown> | null => {
    try {
      const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
      return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  const stored = read(THEME_KEY);
  if (stored)
    return {
      choice: CHOICES.includes(stored.choice) ? (stored.choice as ThemeChoice) : "device",
      contrast: typeof stored.contrast === "boolean" ? stored.contrast : null,
      story: stored.story === "light" || stored.story === "dark" ? stored.story : null,
    };
  const old = read(OLD_KEY)?.theme;
  // The old high contrast was always dark.
  if (old === "contrast") return { choice: "dark", contrast: true, story: null };
  return { choice: old === "light" || old === "dark" ? old : "device", contrast: null, story: null };
}

function resolve(settings: ThemeSettings): ThemeState {
  const device: Light = matches(DARK) ? "dark" : "light";
  return {
    ...settings,
    light:
      settings.choice === "device"
        ? device
        : settings.choice === "story"
          ? (settings.story ?? device)
          : settings.choice,
    highContrast: settings.contrast ?? matches(MORE_CONTRAST),
  };
}

let state: ThemeState | null = null;
const listeners = new Set<() => void>();
const current = (): ThemeState => (state ??= resolve(readTheme()));

function paint({ light, highContrast }: ThemeState): void {
  const root = document.documentElement;
  root.dataset.theme = light;
  if (highContrast) root.dataset.contrast = "more";
  else delete root.dataset.contrast;
  // The colours of the browser's own frame stand on the element itself, in index.html.
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  const color = meta?.dataset[highContrast ? `${light}Contrast` : light];
  if (meta && color) meta.content = color;
}

/** Shows the settings. With `softly`, one theme fades into the other where the browser can do that. */
function show(settings: ThemeSettings, softly = false): void {
  const before = current();
  state = resolve(settings);
  const changed = before.light !== state.light || before.highContrast !== state.highContrast;
  const doc = document as Document & { startViewTransition?: (change: () => void) => { finished?: Promise<void> } };
  if (
    softly &&
    changed &&
    doc.startViewTransition &&
    !matches("(prefers-reduced-motion: reduce)") &&
    document.visibilityState === "visible"
  ) {
    const next = state;
    document.documentElement.dataset.themeFade = "true";
    const done = () => delete document.documentElement.dataset.themeFade;
    void doc.startViewTransition(() => paint(next)).finished?.then(done, done);
  } else paint(state);
  listeners.forEach((listener) => listener());
}

function save(settings: ThemeSettings): void {
  try {
    const { choice, contrast, story } = settings;
    localStorage.setItem(THEME_KEY, JSON.stringify({ choice, contrast, story }));
  } catch {
    /* It holds until the page is left. */
  }
}

export function setTheme(change: Partial<Pick<ThemeSettings, "choice" | "contrast">>): void {
  const next = { ...current(), ...change };
  save(next);
  show(next);
}

/** Tells what hour it is in the story: light by day, dark after dusk. Shown only if the reader asked for that. */
export function setStoryPhase(phase: "dawn" | "day" | "evening" | "night"): void {
  const story: Light = phase === "dawn" || phase === "day" ? "light" : "dark";
  if (current().story === story) return;
  const next = { ...current(), story };
  save(next);
  show(next, true);
}

/** Reads what is stored, shows it, and follows the device and the other tabs from then on. */
export function startTheme(): () => void {
  state = null;
  const settings = readTheme();
  save(settings);
  show(settings);
  const again = () => show(current());
  const elsewhere = (event: StorageEvent) => {
    if (event.key === THEME_KEY || event.key === null) show(readTheme());
  };
  const queries = typeof window.matchMedia === "function" ? [DARK, MORE_CONTRAST].map((q) => window.matchMedia(q)) : [];
  queries.forEach((query) => query?.addEventListener?.("change", again));
  window.addEventListener("storage", elsewhere);
  return () => {
    queries.forEach((query) => query?.removeEventListener?.("change", again));
    window.removeEventListener("storage", elsewhere);
  };
}

export function useTheme(): ThemeState {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, current);
}
