import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDrawScheduler } from "./scheduler";

function setup(draw: (nowMs: number) => boolean = () => false) {
  const frames = new Map<number, (nowMs: number) => void>();
  let handle = 0;
  const spy = vi.fn(draw);
  const scheduler = createDrawScheduler({
    draw: spy,
    requestFrame: (callback) => {
      frames.set((handle += 1), callback);
      return handle;
    },
    cancelFrame: (id) => void frames.delete(id),
  });
  const tick = (nowMs = 0) => {
    const due = [...frames.values()];
    frames.clear();
    for (const callback of due) callback(nowMs);
  };
  return { scheduler, frames, draw: spy, tick };
}

describe("createDrawScheduler", () => {
  it("R-MAP-10 E1: five invalidations in one tick make one draw", () => {
    const { scheduler, frames, draw, tick } = setup();
    for (let index = 0; index < 5; index += 1) scheduler.invalidate();
    expect(frames.size).toBe(1);
    tick(16);
    expect(draw).toHaveBeenCalledExactlyOnceWith(16);
    expect(frames.size).toBe(0);
  });

  it("R-MAP-10: keeps drawing while a motion runs, then goes idle", () => {
    let remaining = 3;
    const { scheduler, frames, draw, tick } = setup(() => (remaining -= 1) > 0);
    scheduler.invalidate();
    for (let index = 0; index < 10; index += 1) tick(index);
    expect(draw).toHaveBeenCalledTimes(3);
    expect(frames.size).toBe(0);
  });

  it("R-MAP-10: an invalidation made while drawing gets one further draw", () => {
    let first = true;
    const { scheduler, draw, tick, frames } = setup(() => {
      if (!first) return false;
      first = false;
      scheduler.invalidate();
      return true;
    });
    scheduler.invalidate();
    tick();
    expect(frames.size).toBe(1);
    tick();
    tick();
    expect(draw).toHaveBeenCalledTimes(2);
  });

  it("R-MAP-10: pausing cancels the pending frame, and resuming draws exactly once", () => {
    const { scheduler, frames, draw, tick } = setup();
    scheduler.invalidate();
    scheduler.setPaused(true);
    expect(frames.size).toBe(0);
    scheduler.invalidate();
    scheduler.setPaused(true);
    expect(frames.size).toBe(0);
    scheduler.setPaused(false);
    scheduler.setPaused(false);
    scheduler.invalidate();
    expect(frames.size).toBe(1);
    tick();
    tick();
    expect(draw).toHaveBeenCalledOnce();
  });

  it("R-MAP-10: pausing during a draw stops a running motion", () => {
    const { scheduler, frames, tick } = setup(() => {
      scheduler.setPaused(true);
      return true;
    });
    scheduler.invalidate();
    tick();
    expect(frames.size).toBe(0);
  });

  it("R-MAP-01: drawNow draws at once in place of the pending frame, also while paused", () => {
    const { scheduler, frames, draw } = setup();
    scheduler.invalidate();
    scheduler.drawNow();
    expect(draw).toHaveBeenCalledOnce();
    expect(frames.size).toBe(0);
    scheduler.setPaused(true);
    scheduler.drawNow();
    expect(draw).toHaveBeenCalledTimes(2);
    expect(frames.size).toBe(0);
    scheduler.destroy();
    scheduler.drawNow();
    expect(draw).toHaveBeenCalledTimes(2);
  });

  it("R-MAP-10: drawNow continues a running motion, but not while paused", () => {
    const { scheduler, frames } = setup(() => true);
    scheduler.drawNow();
    expect(frames.size).toBe(1);
    scheduler.setPaused(true);
    scheduler.drawNow();
    expect(frames.size).toBe(0);
  });

  it("R-MAP-10: draws nothing after destroy", () => {
    const { scheduler, frames } = setup();
    scheduler.invalidate();
    scheduler.destroy();
    scheduler.destroy();
    scheduler.invalidate();
    scheduler.setPaused(true);
    scheduler.setPaused(false);
    expect(frames.size).toBe(0);
  });

  describe("with the window's animation frames", () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it("R-MAP-10 E2: two idle seconds make no further draws", () => {
      const draw = vi.fn(() => false);
      const scheduler = createDrawScheduler({ draw });
      scheduler.invalidate();
      vi.advanceTimersByTime(20);
      expect(draw).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(2_000);
      expect(draw).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
