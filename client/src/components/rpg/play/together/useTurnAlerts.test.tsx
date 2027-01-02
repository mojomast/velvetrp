import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TableView } from "@velvet/contracts";
import { member, mira, tableOf } from "./testView";
import { ALERT_SHOWN_MS, HIDDEN_READ_MAX_MS, HIDDEN_READ_MS, useTurnAlerts } from "./useTurnAlerts";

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

  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  it("reads the story now and then while hidden, only when others play", async () => {
    const refresh = vi.fn().mockResolvedValue(true);
    start({ refresh });
    await wait(HIDDEN_READ_MS * 2);
    expect(refresh).not.toHaveBeenCalled();
    setVisibility("hidden");
    await wait(HIDDEN_READ_MS * 2);
    expect(refresh).toHaveBeenCalledTimes(2);
    setVisibility("visible");
    await wait(HIDDEN_READ_MS * 2);
    expect(refresh).toHaveBeenCalledTimes(2);

    const alone = vi.fn();
    start({ view: tableOf(), refresh: alone });
    setVisibility("hidden");
    await wait(HIDDEN_READ_MS * 2);
    expect(alone).not.toHaveBeenCalled();
  });

  it("reads further apart while nothing changes, and starts over on news or when the viewer looks", async () => {
    const refresh = vi.fn().mockResolvedValue(false);
    start({ refresh });
    setVisibility("hidden");
    // 10 s, then 20 s, 40 s and each minute after.
    await wait(HIDDEN_READ_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
    await wait(HIDDEN_READ_MS * 2);
    expect(refresh).toHaveBeenCalledTimes(2);
    await wait(HIDDEN_READ_MS * 4 - 1);
    expect(refresh).toHaveBeenCalledTimes(2);
    await wait(1);
    expect(refresh).toHaveBeenCalledTimes(3);
    await wait(HIDDEN_READ_MAX_MS);
    expect(refresh).toHaveBeenCalledTimes(4);
    await wait(HIDDEN_READ_MAX_MS);
    expect(refresh).toHaveBeenCalledTimes(5);
    // News: back to every 10 s.
    refresh.mockResolvedValueOnce(true);
    await wait(HIDDEN_READ_MAX_MS);
    expect(refresh).toHaveBeenCalledTimes(6);
    await wait(HIDDEN_READ_MS);
    expect(refresh).toHaveBeenCalledTimes(7);
    // Looking again and going away starts over too.
    setVisibility("visible");
    setVisibility("hidden");
    await wait(HIDDEN_READ_MS);
    expect(refresh).toHaveBeenCalledTimes(8);
  });

  it("keeps what it knew through a failed read, so turns landing meanwhile are still news", () => {
    const view = tableOf([mira()]);
    const hook = start({ view, turns: [turn("old")], scope: "c:r:wren" });
    setVisibility("hidden");
    hook.rerender({ view, turns: [turn("old")], ready: false, scope: "c:r:wren" });
    hook.rerender({ view, turns: [turn("old"), turn("new")], ready: true, scope: "c:r:wren" });
    expect(hook.result.current.alert?.words).toBe("Kim’s hero Mira acted");
  });

  it("reads the story afresh for another room or hero", () => {
    const view = tableOf([mira()]);
    const hook = start({ view, turns: [turn("old")], scope: "c:r:wren" });
    setVisibility("hidden");
    hook.rerender({ view, turns: [turn("old")], ready: false, scope: "c:r2:wren" });
    hook.rerender({ view, turns: [turn("there"), turn("there-2")], ready: true, scope: "c:r2:wren" });
    expect(hook.result.current.alert).toBeNull();
  });

  it("never tells a player of their own turns, by any of their heroes", () => {
    // Bren is the viewer's second hero; the table shows it under another name.
    const bren = member({ actorId: "bren", name: "Bren", playedBy: "Samwise" });
    const view = tableOf([mira(), bren]);
    const hook = start({ view, ownHeroIds: ["wren", "bren"] });
    setVisibility("hidden");
    hook.rerender({ view, turns: [turn("a", "wren"), turn("b", "bren")], ready: true, ownHeroIds: ["wren", "bren"] });
    expect(hook.result.current.alert).toBeNull();
    expect(document.title).toBe("Harbor | Velvet");
    hook.rerender({
      view,
      turns: [turn("a", "wren"), turn("b", "bren"), turn("c", "mira")],
      ready: true,
      ownHeroIds: ["wren", "bren"],
    });
    expect(hook.result.current.alert?.words).toBe("Kim’s hero Mira acted");
  });

  it("calls nothing news on the first load or after a reload", () => {
    // The table arrives after the page: a fight already on the viewer's turn is not news.
    const first = start({ view: null, turns: [], ready: false });
    setVisibility("hidden");
    first.rerender({ view: tableOf([mira()], { fight: fight(true) }), turns: [], ready: false });
    first.rerender({ view: tableOf([mira()], { fight: fight(true) }), turns: [turn("old")], ready: true });
    expect(first.result.current.alert).toBeNull();
    first.unmount();

    // A reload in a hidden tab: the story read then is history, and so is an older part of it read in later.
    const again = start({ view: tableOf([mira()]), turns: [turn("older"), turn("old")], ready: true });
    again.rerender({
      view: tableOf([mira()]),
      turns: [turn("oldest"), turn("older"), turn("old")],
      ready: true,
    });
    expect(again.result.current.alert).toBeNull();
    expect(document.title).toBe("Harbor | Velvet");
    // A story with none of the known turns in it is read afresh.
    again.rerender({ view: tableOf([mira()]), turns: [turn("other-1"), turn("other-2")], ready: true });
    expect(again.result.current.alert).toBeNull();
    again.rerender({ view: tableOf([mira()]), turns: [turn("other-1"), turn("other-2"), turn("new")], ready: true });
    expect(again.result.current.alert?.words).toBe("Kim’s hero Mira acted");
  });

  it("does not call a switch to another hero whose turn it is news", () => {
    const hook = start({ view: tableOf([mira()], { fight: fight(false) }) });
    const asMira = tableOf([], {
      fight: fight(true),
      party: [
        member({ actorId: "wren", name: "Wren Tallow", playedBy: "Sam" }),
        member({ actorId: "mira", name: "Mira Vale", you: true, playedBy: "Sam" }),
        member({ actorId: "ash", name: "Ash", playedBy: "Jo" }),
      ],
    });
    hook.rerender({ view: asMira, turns: [], ready: true });
    expect(hook.result.current.alert).toBeNull();
  });

  it("puts up one notice for the same news, while the count still counts each turn", () => {
    const view = tableOf([mira()]);
    const hook = start({ view });
    setVisibility("hidden");
    hook.rerender({ view, turns: [turn("one"), turn("two")], ready: true });
    const first = hook.result.current.alert;
    expect(first?.words).toBe("Kim’s hero Mira acted");
    hook.rerender({ view, turns: [turn("one"), turn("two"), turn("three")], ready: true });
    expect(hook.result.current.alert?.id).toBe(first?.id);
    expect(hook.result.current.announcement?.id).toBe(first?.id);
    expect(document.title).toBe("(3) Harbor | Velvet");
    // Once it has gone, the same news may come again.
    setVisibility("visible");
    act(() => vi.advanceTimersByTime(ALERT_SHOWN_MS));
    expect(hook.result.current.alert).toBeNull();
    setVisibility("hidden");
    hook.rerender({ view, turns: [turn("one"), turn("two"), turn("three"), turn("four")], ready: true });
    expect(hook.result.current.alert?.id).not.toBe(first?.id);
  });

  it("clears the count from the title when the tab is shown again, with no focus event", () => {
    const view = tableOf([mira()]);
    const hook = start({ view });
    setVisibility("hidden");
    hook.rerender({ view, turns: [turn("new")], ready: true });
    expect(document.title).toBe("(1) Harbor | Velvet");
    setVisibility("visible");
    expect(document.title).toBe("Harbor | Velvet");
    // The next time away starts counting from one again.
    setVisibility("hidden");
    hook.rerender({ view, turns: [turn("new"), turn("newer", "ash")], ready: true });
    hook.rerender({
      view: tableOf([mira(), member({ actorId: "ash", name: "Ash", playedBy: "Jo" })]),
      turns: [turn("new"), turn("newer", "ash"), turn("newest", "ash")],
      ready: true,
    });
    expect(document.title).toBe("(1) Harbor | Velvet");
  });
});
