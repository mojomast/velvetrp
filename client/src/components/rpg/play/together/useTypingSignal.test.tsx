import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TYPING_EVERY_MS, useTypingSignal } from "./useTypingSignal";

type Props = Parameters<typeof useTypingSignal>[0];

describe("useTypingSignal", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const start = (over: Partial<Props> = {}) => {
    const tell = vi.fn().mockResolvedValue(undefined);
    const props: Props = { campaignId: "c", sessionId: "s", actorId: "wren", draft: "", active: true, tell, ...over };
    const hook = renderHook((value: Props) => useTypingSignal(value), { initialProps: props });
    const type = (draft: string, more: Partial<Props> = {}) => hook.rerender({ ...props, ...more, draft });
    return { tell, type, hook };
  };

  it("says so at once, then at most once every few seconds while keys go on", () => {
    const { tell, type } = start();
    type("I");
    expect(tell).toHaveBeenCalledTimes(1);
    expect(tell).toHaveBeenCalledWith("c", "s", "wren");
    type("I l");
    type("I lo");
    vi.advanceTimersByTime(TYPING_EVERY_MS - 1);
    expect(tell).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(tell).toHaveBeenCalledTimes(2);
    // No more keys, no more calls.
    vi.advanceTimersByTime(TYPING_EVERY_MS * 3);
    expect(tell).toHaveBeenCalledTimes(2);
  });

  it("stops once the words are empty or sent", () => {
    const { tell, type } = start();
    type("I");
    type("I l");
    type("");
    vi.advanceTimersByTime(TYPING_EVERY_MS * 2);
    expect(tell).toHaveBeenCalledTimes(1);
  });

  it("says nothing for a draft brought back, a game alone, or while a turn is under way", () => {
    const restored = start({ draft: "I wait" });
    vi.advanceTimersByTime(TYPING_EVERY_MS);
    expect(restored.tell).not.toHaveBeenCalled();

    const alone = start({ active: false });
    alone.type("I", { active: false });
    expect(alone.tell).not.toHaveBeenCalled();

    const busy = start();
    busy.type("I");
    busy.type("I l");
    busy.type("I l", { active: false });
    vi.advanceTimersByTime(TYPING_EVERY_MS * 2);
    expect(busy.tell).toHaveBeenCalledTimes(1);
  });

  it("keeps quiet when the call fails", async () => {
    const tell = vi.fn().mockRejectedValue(new Error("429"));
    const { type } = start({ tell });
    type("I");
    await vi.runAllTimersAsync();
    expect(tell).toHaveBeenCalledTimes(1);
  });

  it("starts afresh for another hero", () => {
    const { tell, type } = start();
    type("I");
    type("I l", { actorId: "bren", draft: "I l" });
    expect(tell).toHaveBeenCalledTimes(1);
    type("I lo", { actorId: "bren" });
    expect(tell).toHaveBeenLastCalledWith("c", "s", "bren");
  });
});
