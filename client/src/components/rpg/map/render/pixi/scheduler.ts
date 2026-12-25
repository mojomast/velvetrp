export interface DrawSchedulerOptions {
  /** Performs one draw. Returns true while a motion is running, which requests another animation frame. */
  readonly draw: (nowMs: number) => boolean;
  /** Default to the window's functions; injected by tests. */
  readonly requestFrame?: (callback: (nowMs: number) => void) => number;
  readonly cancelFrame?: (handle: number) => void;
}

/** Draws on demand: there is no permanent ticker (R-MAP-10). */
export interface DrawScheduler {
  /** Asks for one draw in the next animation frame. Repeated calls before it combine. */
  invalidate(): void;
  /** Draws before returning, in place of any pending frame, even while paused. */
  drawNow(): void;
  /** Pausing cancels any pending frame. Resuming always requests exactly one draw. Repeating a state does nothing. */
  setPaused(paused: boolean): void;
  /** Idempotent. Nothing is drawn afterwards. */
  destroy(): void;
}

export function createDrawScheduler(options: DrawSchedulerOptions): DrawScheduler {
  const requestFrame = options.requestFrame ?? ((callback) => window.requestAnimationFrame(callback));
  const cancelFrame = options.cancelFrame ?? ((handle) => window.cancelAnimationFrame(handle));
  let pending: number | null = null;
  let paused = false;
  let destroyed = false;

  const run = (nowMs: number) => {
    // Cleared first, so that an invalidation made while drawing asks for a further frame.
    pending = null;
    if (options.draw(nowMs)) invalidate();
  };
  const invalidate = () => {
    if (pending !== null || paused || destroyed) return;
    pending = requestFrame(run);
  };
  const cancel = () => {
    if (pending === null) return;
    cancelFrame(pending);
    pending = null;
  };

  return {
    invalidate,
    drawNow() {
      if (destroyed) return;
      cancel();
      run(performance.now());
    },
    setPaused(next) {
      if (next === paused || destroyed) return;
      paused = next;
      if (paused) cancel();
      else invalidate();
    },
    destroy() {
      destroyed = true;
      cancel();
    },
  };
}
