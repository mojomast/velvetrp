import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FrameToken, MapFrame, MapRenderer, MapRendererOptions, TokenMotion } from "../types";
import type { LayerUpdate, PixiLayerContext } from "./layer";

const pixi = vi.hoisted(() => {
  const log: string[] = [];
  const state = {
    log,
    apps: [] as { init: unknown; options: Record<string, unknown>; renderer?: Record<string, unknown> }[],
    initError: null as Error | null,
    factoryError: null as Error | null,
    updates: [] as { poses: Map<string, unknown>; update: unknown }[],
    contexts: [] as unknown[],
    ticker: { autoStart: true, stop: vi.fn() },
    release: vi.fn(),
    lost: false,
  };
  return state;
});

vi.mock("pixi.js/filters", () => ({}));
vi.mock("pixi.js", () => {
  class Container {
    children: unknown[] = [];
    position = { set: vi.fn() };
    scale = { set: vi.fn() };
    addChild(child: unknown) {
      this.children.push(child);
    }
    destroy() {}
  }
  class Application {
    stage = new Container();
    renderer?: Record<string, unknown>;
    options: Record<string, unknown> = {};
    init = vi.fn(async (options: Record<string, unknown>) => {
      this.options = options;
      if (pixi.initError) throw pixi.initError;
      this.renderer = {
        resolution: options.resolution,
        background: { color: options.background },
        context: { isLost: pixi.lost },
        resize: vi.fn((width: number, height: number, ratio: number) => {
          this.renderer!.resolution = ratio;
          pixi.log.push(`resize ${width}x${height}@${ratio}`);
        }),
      };
    });
    render = vi.fn(() => void pixi.log.push("render"));
    destroy = vi.fn(() => {
      pixi.log.push("app.destroy");
      // Pixi loses the context on purpose.
      (this.options.canvas as HTMLCanvasElement).dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    });
    constructor() {
      pixi.apps.push(this);
    }
  }
  return { Application, Container, Ticker: { system: pixi.ticker }, GlobalResourceRegistry: { release: pixi.release } };
});

const layerMock = vi.hoisted(() => (name: string) => (context: PixiLayerContext) => {
  if (pixi.factoryError && name === "path") throw pixi.factoryError;
  pixi.contexts.push(context);
  return {
    root: { name },
    update: (update: LayerUpdate) => {
      pixi.log.push(`update ${name}`);
      if (name === "tokens") pixi.updates.push({ update, poses: new Map(update.poses) });
    },
    setTheme: (theme: string) => void pixi.log.push(`theme ${name} ${theme}`),
    destroy: () => void pixi.log.push(`destroy ${name}`),
  };
});
vi.mock("./terrain", () => ({ createTerrainLayer: layerMock("terrain") }));
vi.mock("./fog", () => ({ createFogLayer: layerMock("fog") }));
vi.mock("./tokens", () => ({ createTokenLayer: layerMock("tokens") }));
vi.mock("./overlays", () => ({
  createGridLayer: layerMock("grid"),
  createReachableLayer: layerMock("reachable"),
  createPathLayer: layerMock("path"),
  createCursorLayer: layerMock("cursor"),
}));
// Other tasks implement these two; the stand-ins follow their documented contracts.
vi.mock("../motion", () => ({
  sampleMotion: (motion: TokenMotion, token: FrameToken, elapsedMs: number) => ({
    x: token.x,
    y: token.y,
    alpha: Math.min(1, elapsedMs / motion.durationMs),
    done: elapsedMs >= motion.durationMs,
  }),
}));
vi.mock("../camera", async (original) => ({
  ...(await original<typeof import("../camera")>()),
  backingSize: (size: { width: number; height: number; devicePixelRatio: number }) => {
    const ratio = Math.min(2, Math.max(1, size.devicePixelRatio));
    return { width: Math.round(size.width * ratio), height: Math.round(size.height * ratio), ratio };
  },
}));

import { createPixiRenderer } from "./index";
import { LAYER_ORDER } from "./layer";

const token = (tokenId: string): FrameToken => ({
  tokenId,
  label: tokenId,
  monogram: "T",
  x: 2,
  y: 3,
  width: 1,
  height: 1,
  disposition: "friendly",
  controlled: true,
});
const frame = (mapId = "map-1", tokens: FrameToken[] = [token("hero")]): MapFrame => ({
  mapId,
  width: 8,
  height: 8,
  cells: [],
  tokens,
  reachable: [],
  path: [],
});
const appear = (tokenId = "hero", durationMs = 160): TokenMotion => ({ kind: "appear", tokenId, durationMs });
const size = { width: 640, height: 360, devicePixelRatio: 1 };

const renderers: { destroy(): void }[] = [];
async function create(overrides: Partial<MapRendererOptions> = {}) {
  const canvas = document.createElement("canvas");
  const onContextLost = vi.fn();
  const renderer = await createPixiRenderer({ canvas, size, theme: "default", onContextLost, ...overrides });
  renderers.push(renderer);
  const app = pixi.apps.at(-1)!;
  return { canvas, onContextLost, renderer, app };
}
const nextFrame = () => vi.advanceTimersByTime(16);
const draws = () => pixi.log.filter((entry) => entry === "render").length;
const lastPoses = () => pixi.updates.at(-1)!.poses;
const lose = (canvas: HTMLCanvasElement) => {
  const event = new Event("webglcontextlost", { cancelable: true });
  canvas.dispatchEvent(event);
  return event;
};
const restore = (canvas: HTMLCanvasElement) => canvas.dispatchEvent(new Event("webglcontextrestored"));
const setHidden = (hidden: boolean) => {
  vi.spyOn(document, "hidden", "get").mockReturnValue(hidden);
  document.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(() => {
  vi.useFakeTimers();
  pixi.log.length = pixi.apps.length = pixi.updates.length = pixi.contexts.length = 0;
  pixi.initError = pixi.factoryError = null;
  pixi.lost = false;
  pixi.release.mockClear();
});
afterEach(() => {
  for (const renderer of renderers.splice(0)) renderer.destroy();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("createPixiRenderer", () => {
  it("R-MAP-12: initialises WebGL only, with no ticker, inline size, events or focus targets", async () => {
    const before = document.body.innerHTML;
    const { canvas, app } = await create({ size: { ...size, devicePixelRatio: 3 } });
    expect(app.options).toMatchObject({
      canvas,
      width: 640,
      height: 360,
      resolution: 2,
      autoDensity: false,
      preference: ["webgl"],
      autoStart: false,
      sharedTicker: false,
      manageImports: false,
      eventFeatures: { move: false, globalMove: false, click: false, wheel: false },
      accessibilityOptions: { activateOnTab: false },
    });
    expect(pixi.ticker.autoStart).toBe(false);
    expect(pixi.ticker.stop).toHaveBeenCalled();
    expect(document.body.innerHTML).toBe(before);
    expect(canvas.getAttribute("style")).toBeNull();
  });

  it("R-MAP-10: draws nothing before the first frame, then updates layers in order and renders once", async () => {
    const { renderer, canvas } = await create();
    renderer.setCamera({ panX: 1, panY: 2, zoom: 1 });
    expect(vi.getTimerCount()).toBe(0);
    renderer.setFrame(frame(), []);
    nextFrame();
    expect(pixi.log).toEqual([...LAYER_ORDER.map((name) => `update ${name}`), "render"]);
    expect(canvas.getAttribute("data-frame-count")).toBe("1");
  });

  it("R-MAP-10 E1: five camera updates in one tick make one draw", async () => {
    const { renderer } = await create();
    renderer.setFrame(frame(), []);
    nextFrame();
    for (let panX = 1; panX <= 5; panX += 1) renderer.setCamera({ panX, panY: 0, zoom: 1 });
    nextFrame();
    expect(draws()).toBe(2);
  });

  it("R-MAP-10 E2: two idle seconds make no further draws and leave no animation frame pending", async () => {
    const { renderer, canvas } = await create();
    renderer.setFrame(frame(), []);
    nextFrame();
    vi.advanceTimersByTime(2_000);
    expect(canvas.dataset.frameCount).toBe("1");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("R-MAP-10: repeating the current values draws nothing", async () => {
    const { renderer } = await create();
    const current = frame();
    renderer.setFrame(current, []);
    renderer.setCursor({ x: 1, y: 1 });
    nextFrame();
    renderer.setFrame(current, []);
    renderer.setCursor({ x: 1, y: 1 });
    renderer.setCamera({ panX: 0, panY: 0, zoom: 1 });
    renderer.setTheme("default");
    renderer.setSize({ ...size });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("R-MAP-11 E1: 640x360 at ratio 3 resizes at ratio 2, in the same task as the repaint", async () => {
    const { renderer } = await create();
    renderer.setFrame(frame(), []);
    nextFrame();
    pixi.log.length = 0;
    renderer.setSize({ ...size, devicePixelRatio: 3 });
    expect(pixi.log).toEqual([]);
    nextFrame();
    expect(pixi.log[0]).toBe("resize 640x360@2");
    expect(pixi.log.at(-1)).toBe("render");
  });

  it("R-MAP-11 E2: hidden at zero size, then shown at the same size, draws once without a resize", async () => {
    const { renderer } = await create();
    renderer.setFrame(frame(), []);
    nextFrame();
    renderer.setSize({ width: 0, height: 0, devicePixelRatio: 1 });
    renderer.setCamera({ panX: 9, panY: 0, zoom: 1 });
    expect(vi.getTimerCount()).toBe(0);
    renderer.setSize(size);
    vi.advanceTimersByTime(100);
    expect(draws()).toBe(2);
    expect(pixi.log.some((entry) => entry.startsWith("resize"))).toBe(false);
  });

  it("R-MAP-11: starts at 640x360 when created with no size", async () => {
    const { renderer, app } = await create({ size: { width: 0, height: 0, devicePixelRatio: 1 } });
    expect(app.options).toMatchObject({ width: 640, height: 360 });
    renderer.setFrame(frame(), []);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("R-MAP-09: runs a motion to its end, then rests and goes idle", async () => {
    const { renderer } = await create();
    renderer.setFrame(frame(), []);
    nextFrame();
    renderer.setFrame(frame(), [appear()]);
    nextFrame();
    expect(lastPoses().get("hero")).toMatchObject({ alpha: 0 });
    vi.advanceTimersByTime(80);
    expect(lastPoses().size).toBe(1);
    vi.advanceTimersByTime(200);
    expect(lastPoses().size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("R-MAP-09: a new frame finishes the running motion at once", async () => {
    const { renderer } = await create();
    renderer.setFrame(frame(), []);
    renderer.setFrame(frame(), [appear()]);
    nextFrame();
    expect(lastPoses().size).toBe(1);
    renderer.setFrame(frame(), []);
    nextFrame();
    expect(lastPoses().size).toBe(0);
  });

  it("R-MAP-01: never samples a motion for a token missing from the frame", async () => {
    const { renderer } = await create();
    renderer.setFrame(frame(), []);
    renderer.setFrame(frame("map-1", []), [appear("gob")]);
    nextFrame();
    expect(lastPoses().size).toBe(0);
  });

  it("R-MAP-09: zero-length motions and the first frame of a map do not animate", async () => {
    const { renderer } = await create();
    renderer.setFrame(frame(), [appear()]);
    nextFrame();
    expect(lastPoses().size).toBe(0);
    renderer.setFrame(frame(), [appear("hero", 0)]);
    nextFrame();
    expect(lastPoses().size).toBe(0);
    renderer.setCursor({ x: 1, y: 1 });
    renderer.setFrame(frame("map-2"), [appear()]);
    nextFrame();
    expect(lastPoses().size).toBe(0);
    expect(pixi.updates.at(-1)!.update).toMatchObject({ cursor: null, frame: { mapId: "map-2" } });
  });

  it("R-MAP-09: a motion hidden part-way is finished, and one draw shows the final state on return", async () => {
    const { renderer } = await create();
    renderer.setFrame(frame(), []);
    renderer.setFrame(frame(), [appear("hero", 900)]);
    nextFrame();
    setHidden(true);
    renderer.setPaused(true);
    const before = draws();
    vi.advanceTimersByTime(5_000);
    expect(draws()).toBe(before);
    renderer.setPaused(false);
    vi.advanceTimersByTime(100);
    expect(draws()).toBe(before);
    setHidden(false);
    vi.advanceTimersByTime(100);
    expect(draws()).toBe(before + 1);
    expect(lastPoses().size).toBe(0);
  });

  it("R-MAP-10: a theme change reaches every layer and the background before the draw", async () => {
    const { renderer, app } = await create();
    renderer.setFrame(frame(), []);
    nextFrame();
    pixi.log.length = 0;
    renderer.setTheme("contrast");
    nextFrame();
    expect(pixi.log.slice(0, LAYER_ORDER.length)).toEqual(LAYER_ORDER.map((name) => `theme ${name} contrast`));
    expect(app.renderer!.background).toEqual({ color: "#000000" });
  });
});

describe("old pixels after a newer frame", () => {
  const lastFrame = () => pixi.updates.at(-1)!.update as LayerUpdate;
  async function shown() {
    const made = await create();
    made.renderer.setFrame(frame(), []);
    nextFrame();
    expect(draws()).toBe(1);
    return made;
  }
  const zero = { width: 0, height: 0, devicePixelRatio: 1 };

  it.each([
    {
      cause: "zero size",
      hide: (r: MapRenderer) => r.setSize(zero),
      show: (r: MapRenderer) => r.setSize(size),
    },
    {
      cause: "setPaused",
      hide: (r: MapRenderer) => r.setPaused(true),
      show: (r: MapRenderer) => r.setPaused(false),
    },
    { cause: "hidden document", hide: () => setHidden(true), show: () => setHidden(false) },
  ])("R-MAP-01: $cause: a new frame replaces the old pixels at once, and showing draws at once", async (blocked) => {
    const { renderer } = await shown();
    blocked.hide(renderer);
    const next = frame("map-1", []);
    renderer.setFrame(next, [appear()]);
    // No time passes: an animation frame would come after the old picture was presented.
    expect(draws()).toBe(2);
    expect(lastFrame().frame).toBe(next);
    renderer.setCamera({ panX: 7, panY: 0, zoom: 1 });
    vi.advanceTimersByTime(2_000);
    expect(draws()).toBe(2);
    blocked.show(renderer);
    expect(draws()).toBe(3);
    vi.advanceTimersByTime(2_000);
    expect(draws()).toBe(3);
  });

  it("R-MAP-01: hiding before a new frame's draw does not leave the old pixels behind", async () => {
    const { renderer } = await shown();
    const next = frame("map-1", []);
    renderer.setFrame(next, []);
    setHidden(true);
    expect(draws()).toBe(2);
    expect(lastFrame().frame).toBe(next);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("R-MAP-01: a frame given in the same tick as the show is in the first draw", async () => {
    const { renderer } = await shown();
    renderer.setPaused(true);
    const next = frame("map-1", []);
    renderer.setFrame(next, []);
    renderer.setPaused(false);
    expect(lastFrame().frame).toBe(next);
    vi.advanceTimersByTime(100);
    expect(draws()).toBe(3);
  });

  it("R-MAP-01: a renderer that became ready while hidden draws only when shown, and at once", async () => {
    const { renderer } = await create({ size: zero });
    renderer.setFrame(frame(), []);
    const next = frame("map-1", []);
    renderer.setFrame(next, []);
    expect(draws()).toBe(0);
    renderer.setSize(size);
    expect(draws()).toBe(1);
    expect(lastFrame().frame).toBe(next);
    vi.advanceTimersByTime(100);
    expect(draws()).toBe(1);
  });

  it("R-MAP-01: a frame given while the context is lost is drawn within the restore event", async () => {
    const { renderer, canvas } = await shown();
    lose(canvas);
    const next = frame("map-1", []);
    renderer.setFrame(next, []);
    expect(draws()).toBe(1);
    restore(canvas);
    expect(draws()).toBe(2);
    expect(lastFrame().frame).toBe(next);
    vi.advanceTimersByTime(100);
    expect(draws()).toBe(2);
  });

  it("R-MAP-10: hiding and showing with nothing new draws exactly once, on return", async () => {
    await shown();
    setHidden(true);
    vi.advanceTimersByTime(2_000);
    expect(draws()).toBe(1);
    setHidden(false);
    vi.advanceTimersByTime(2_000);
    expect(draws()).toBe(2);
  });
});

describe("context loss", () => {
  it("R-MAP-03 E2: restored at 2,999 ms stays on Pixi, rebuilds textures and redraws once", async () => {
    const { renderer, canvas, onContextLost } = await create();
    renderer.setFrame(frame(), []);
    nextFrame();
    pixi.log.length = 0;
    expect(lose(canvas).defaultPrevented).toBe(true);
    renderer.setCamera({ panX: 5, panY: 5, zoom: 1 });
    vi.advanceTimersByTime(2_999);
    expect(draws()).toBe(0);
    restore(canvas);
    vi.advanceTimersByTime(10_000);
    expect(onContextLost).not.toHaveBeenCalled();
    expect(pixi.log.filter((entry) => entry.startsWith("theme"))).toHaveLength(LAYER_ORDER.length);
    expect(draws()).toBe(1);
  });

  it("R-MAP-03 E2: not restored at 3,000 ms reports the loss once, and a late restore draws nothing", async () => {
    const { renderer, canvas, onContextLost } = await create();
    renderer.setFrame(frame(), []);
    nextFrame();
    lose(canvas);
    vi.advanceTimersByTime(2_999);
    expect(onContextLost).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onContextLost).toHaveBeenCalledOnce();
    restore(canvas);
    vi.advanceTimersByTime(10_000);
    expect(onContextLost).toHaveBeenCalledOnce();
    expect(draws()).toBe(1);
  });

  it("R-MAP-03: a context lost during init is waited for in the same way", async () => {
    pixi.lost = true;
    const { onContextLost } = await create();
    vi.advanceTimersByTime(3_000);
    expect(onContextLost).toHaveBeenCalledOnce();
  });

  it("R-MAP-03: ignores the loss caused by destroy, and one pending when destroyed", async () => {
    const first = await create();
    first.renderer.destroy();
    const second = await create();
    lose(second.canvas);
    second.renderer.destroy();
    vi.advanceTimersByTime(10_000);
    expect(first.onContextLost).not.toHaveBeenCalled();
    expect(second.onContextLost).not.toHaveBeenCalled();
  });
});

describe("lifecycle", () => {
  it("R-MAP-02: never initialises one canvas twice", async () => {
    const { canvas, renderer } = await create();
    await expect(create({ canvas })).rejects.toThrow();
    renderer.destroy();
    await expect(create({ canvas })).rejects.toThrow();
    expect(pixi.apps).toHaveLength(1);
  });

  it("R-MAP-03: a rejected init rejects, releases the context and leaves the canvas spent", async () => {
    pixi.initError = new Error("no context");
    const loseContext = vi.fn();
    const canvas = document.createElement("canvas");
    vi.spyOn(canvas, "getContext").mockReturnValue({ getExtension: () => ({ loseContext }) } as never);
    await expect(create({ canvas })).rejects.toThrow("no context");
    expect(loseContext).toHaveBeenCalledOnce();
    expect(pixi.release).toHaveBeenCalledOnce();
    pixi.initError = null;
    await expect(create({ canvas })).rejects.toThrow();
    expect(pixi.apps).toHaveLength(1);
  });

  it("R-MAP-03: a layer that cannot be created destroys the app and the earlier layers", async () => {
    pixi.factoryError = new Error("no layer");
    await expect(create()).rejects.toThrow("no layer");
    expect(pixi.log).toEqual(["destroy terrain", "destroy fog", "destroy grid", "destroy reachable", "app.destroy"]);
  });

  it("R-MAP-02: destroy is idempotent, releases layers before the app, and later calls do nothing", async () => {
    const { renderer } = await create();
    renderer.setFrame(frame(), []);
    renderer.destroy();
    renderer.destroy();
    renderer.setFrame(frame(), []);
    renderer.setCamera({ panX: 1, panY: 1, zoom: 2 });
    renderer.setSize({ width: 100, height: 100, devicePixelRatio: 1 });
    renderer.setCursor({ x: 0, y: 0 });
    renderer.setTheme("contrast");
    renderer.setPaused(true);
    renderer.setPaused(false);
    setHidden(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(pixi.log).toEqual([...LAYER_ORDER.map((name) => `destroy ${name}`), "app.destroy"]);
  });
});
