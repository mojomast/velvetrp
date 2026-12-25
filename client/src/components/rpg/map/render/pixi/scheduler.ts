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
  /** Pausing cancels any pending frame. Resuming always requests exactly one draw. Repeating a state does nothing. */
  setPaused(paused: boolean): void;
  /** Idempotent. Nothing is drawn afterwards. */
  destroy(): void;
}

export function createDrawScheduler(_options: DrawSchedulerOptions): DrawScheduler {
  throw new Error("not implemented: createDrawScheduler");
}
