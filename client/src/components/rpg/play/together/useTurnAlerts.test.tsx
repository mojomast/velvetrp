import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TableView } from "@velvet/contracts";
import { mira, tableOf } from "./testView";
import { ALERT_SHOWN_MS, HIDDEN_READ_MS, useTurnAlerts } from "./useTurnAlerts";

type Props = Parameters<typeof useTurnAlerts>[0];

let state: DocumentVisibilityState = "visible";
const setVisibility = (next: DocumentVisibilityState) =>
  act(() => {
    state = next;
    document.dispatchEvent(new Event("visibilitychange"));
  });

const fight = (yourTurn: boolean): TableView["fight"] => ({ round: 1, turnOf: null, yourTurn, goal: null });
const turn = (turnId: string, actorId = "mira") => ({ turnId, actorId });

describe("useTurnAlerts", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    state = "visible";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
    document.title = "Harbor | Velvet";
  });
  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(document, "visibilityState");
  });

  const start = (over: Partial<Props> = {}) =>
    renderHook((value: Props) => useTurnAlerts(value), {
      initialProps: { view: tableOf([mira()]), turns: [], ready: true, ...over },
    });

  it("says when the viewer's turn comes in a fight, and lets the notice go after a while", () => {
    const hook = start({ view: tableOf([mira()], { fight: fight(false) }) });
    expect(hook.result.current.alert).toBeNull();
    hook.rerender({ view: tableOf([mira()], { fight: fight(true) }), turns: [], ready: true });
    expect(hook.result.current.alert?.words).toBe("Your turn");
    expect(hook.result.current.announcement?.words).toBe("Your turn");
    // Seen at once, so the title stays as it was.
    expect(document.title).toBe("Harbor | Velvet");
    act(() => vi.advanceTimersByTime(ALERT_SHOWN_MS));
    expect(hook.result.current.alert).toBeNull();
    expect(hook.result.current.announcement?.words).toBe("Your turn");
  });

  it("does not call a fight that opens on the viewer's turn news, nor one seen the first time", () => {
    const hook = start({ view: tableOf([mira()], { fight: fight(true) }) });
    expect(hook.result.current.alert).toBeNull();
  });

  it("tells of another player's turn while the tab is hidden, with a count before the title until they look", () => {
    const view = tableOf([mira()]);
    const hook = start({ view, turns: [turn("old")] });
    setVisibility("hidden");
    hook.rerender({ view, turns: [turn("old"), turn("new")], ready: true });
    expect(hook.result.current.alert?.words).toBe("Kim’s hero Mira acted");
    expect(document.title).toBe("(1) Harbor | Velvet");
    hook.rerender({ view, turns: [turn("old"), turn("new"), turn("newer")], ready: true });
    expect(document.title).toBe("(2) Harbor | Velvet");
    // The notice waits for them while hidden.
    act(() => vi.advanceTimersByTime(ALERT_SHOWN_MS * 2));
    expect(hook.result.current.alert).not.toBeNull();
    setVisibility("visible");
    expect(document.title).toBe("Harbor | Velvet");
    act(() => vi.advanceTimersByTime(ALERT_SHOWN_MS));
    expect(hook.result.current.alert).toBeNull();
  });

  it("clears the count on focus too", () => {
    const view = tableOf([mira()]);
    const hook = start({ view });
    setVisibility("hidden");
    hook.rerender({ view, turns: [turn("new")], ready: true });
    expect(document.title).toBe("(1) Harbor | Velvet");
    act(() => {
      state = "visible";
      window.dispatchEvent(new Event("focus"));
    });
    expect(document.title).toBe("Harbor | Velvet");
  });

  it("says nothing of the viewer's own turns, of turns seen while looking, or of the story already there", () => {
    const view = tableOf([mira()]);
    const hook = start({ view, turns: [], ready: false });
    hook.rerender({ view, turns: [turn("history")], ready: true });
    hook.rerender({ view, turns: [turn("history"), turn("seen")], ready: true });
    setVisibility("hidden");
    hook.rerender({ view, turns: [turn("history"), turn("seen"), turn("mine", "wren")], ready: true });
    expect(hook.result.current.alert).toBeNull();
    expect(document.title).toBe("Harbor | Velvet");
  });

  it("does nothing at all in a game alone", () => {
    const hook = start({ view: tableOf([], { fight: fight(false) }) });
    setVisibility("hidden");
    hook.rerender({ view: tableOf([], { fight: fight(true) }), turns: [turn("one", "wren")], ready: true });
    expect(hook.result.current.alert).toBeNull();
    expect(hook.result.current.announcement).toBeNull();
    expect(document.title).toBe("Harbor | Velvet");
  });

  it("reads the story now and then while hidden, only when others play", () => {
    const refresh = vi.fn();
    start({ refresh });
    act(() => vi.advanceTimersByTime(HIDDEN_READ_MS * 2));
    expect(refresh).not.toHaveBeenCalled();
    setVisibility("hidden");
    act(() => vi.advanceTimersByTime(HIDDEN_READ_MS * 2));
    expect(refresh).toHaveBeenCalledTimes(2);
    setVisibility("visible");
    act(() => vi.advanceTimersByTime(HIDDEN_READ_MS * 2));
    expect(refresh).toHaveBeenCalledTimes(2);

    const alone = vi.fn();
    start({ view: tableOf(), refresh: alone });
    setVisibility("hidden");
    act(() => vi.advanceTimersByTime(HIDDEN_READ_MS * 2));
    expect(alone).not.toHaveBeenCalled();
  });
});
