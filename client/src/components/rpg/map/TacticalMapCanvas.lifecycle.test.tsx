import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode, useLayoutEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TacticalMapProjection } from "./models";
import type { MapFrame, MapRenderer, MapRendererOptions } from "./render/types";
import { TacticalMapCanvas, type TacticalMapCanvasProps } from "./TacticalMapCanvas";

type Factory = (options: MapRendererOptions) => Promise<MapRenderer>;

const pixi = vi.hoisted(() => ({
  imports: 0,
  importError: null as Error | null,
  factory: null as unknown,
  init: vi.fn(async (_options: { canvas: HTMLCanvasElement }) => {}),
  destroy: vi.fn(),
}));
const registerPixi = () =>
  vi.doMock("./render/pixi/index", () => {
    pixi.imports += 1;
    if (pixi.importError) throw pixi.importError;
    return { createPixiRenderer: (options: MapRendererOptions) => (pixi.factory as Factory)(options) };
  });

// For the tests that run the real render/pixi/index: only the library and the drawing are replaced.
vi.mock("pixi.js/filters", () => ({}));
vi.mock("pixi.js", () => {
  class Container {
    position = { set() {} };
    scale = { set() {} };
    addChild() {}
    destroy() {}
  }
  class Application {
    stage = new Container();
    renderer = { resolution: 1, background: { color: "" }, context: { isLost: false }, resize() {} };
    init = pixi.init;
    render() {}
    destroy = pixi.destroy;
  }
  return {
    Application,
    Container,
    Ticker: { system: { autoStart: true, stop() {} } },
    GlobalResourceRegistry: { release() {} },
  };
});
const layer = vi.hoisted(() => () => ({ root: {}, update() {}, setTheme() {}, destroy() {} }));
vi.mock("./render/pixi/terrain", () => ({ createTerrainLayer: layer }));
vi.mock("./render/pixi/fog", () => ({ createFogLayer: layer }));
vi.mock("./render/pixi/tokens", () => ({ createTokenLayer: layer }));
vi.mock("./render/pixi/overlays", () => ({
  createGridLayer: layer,
  createReachableLayer: layer,
  createPathLayer: layer,
  createCursorLayer: layer,
}));

const row = [0, 1, 2, 3, 4];
const projection: TacticalMapProjection = {
  mapId: "map-1",
  width: 5,
  height: 1,
  grid: { kind: "square", feetPerCell: 5 },
  tiles: row.map((x) => ({ position: { x, y: 0 }, terrain: "floor", visibility: "visible" })),
  tokens: [
    {
      tokenId: "hero",
      label: "Visible Hero",
      position: { x: 0, y: 0 },
      footprint: { width: 1, height: 1 },
      disposition: "friendly",
    },
  ],
  authoritativePath: null,
  reachable: [],
};
const heroAt = (x: number): TacticalMapProjection => ({
  ...projection,
  tokens: [{ ...projection.tokens[0]!, position: { x, y: 0 } }],
});
const preview: TacticalMapProjection = { ...projection, authoritativePath: row.map((x) => ({ x, y: 0 })) };

class FakeWebGL2 {
  getExtension() {
    return null;
  }
}
const context2d = () => ({
  setTransform: vi.fn(),
  clearRect: vi.fn(),
  fillRect: vi.fn(),
  strokeRect: vi.fn(),
  fillText: vi.fn(),
  beginPath: vi.fn(),
  ellipse: vi.fn(),
  fill: vi.fn(),
  stroke: vi.fn(),
  moveTo: vi.fn(),
  lineTo: vi.fn(),
});

let context: ReturnType<typeof context2d>;
let contextCalls: { canvas: HTMLCanvasElement; type: string }[];
let clientSize: { width: number; height: number };
let resizeObservers: { notify: () => void; targets: Element[] }[];
let created: ReturnType<typeof fakeRenderer>[];
const unhandled = vi.fn();

function fakeRenderer(options: MapRendererOptions) {
  const log: string[] = [];
  const record = (name: string) => vi.fn((..._args: unknown[]) => void log.push(name));
  return {
    options,
    log,
    kind: "pixi" as const,
    setFrame: vi.fn((_frame: MapFrame, _motions: readonly unknown[]) => void log.push("setFrame")),
    setCamera: record("setCamera"),
    setSize: record("setSize"),
    setCursor: record("setCursor"),
    setTheme: record("setTheme"),
    setPaused: record("setPaused"),
    destroy: record("destroy"),
  };
}
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
const canvasIn = (container: HTMLElement) => {
  const all = container.querySelectorAll("canvas");
  expect(all).toHaveLength(1);
  return all[0]!;
};
const Hero = (props: Partial<TacticalMapCanvasProps>) => (
  <TacticalMapCanvas projection={projection} controlledTokenId="hero" {...props} />
);
async function renderPixi(props: Partial<TacticalMapCanvasProps> = {}) {
  const view = render(<Hero {...props} />);
  await vi.waitFor(async () => {
    await settle();
    expect(canvasIn(view.container).dataset.renderer).toBe("pixi");
  });
  const update = (next: Partial<TacticalMapCanvasProps>) => view.rerender(<Hero {...props} {...next} />);
  return { ...view, update, renderer: created[0]!, canvas: canvasIn(view.container) };
}

beforeEach(() => {
  pixi.imports = 0;
  pixi.importError = null;
  pixi.init.mockClear();
  pixi.destroy.mockClear();
  created = [];
  pixi.factory = vi.fn<Factory>(async (options) => {
    const renderer = fakeRenderer(options);
    created.push(renderer);
    return renderer;
  });
  vi.resetModules();
  registerPixi();

  context = context2d();
  contextCalls = [];
  vi.stubGlobal("WebGL2RenderingContext", FakeWebGL2);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement,
    type: string,
  ) {
    contextCalls.push({ canvas: this, type });
    return (type === "webgl2" ? new FakeWebGL2() : context) as never;
  });
  clientSize = { width: 800, height: 400 };
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => clientSize.width);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => clientSize.height);
  resizeObservers = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      targets: Element[] = [];
      constructor(readonly notify: () => void) {
        resizeObservers.push(this);
      }
      observe(target: Element) {
        this.targets.push(target);
      }
      disconnect() {
        this.targets = [];
      }
    },
  );
  unhandled.mockClear();
  process.on("unhandledRejection", unhandled);
});
afterEach(() => {
  cleanup();
  process.off("unhandledRejection", unhandled);
  delete document.documentElement.dataset.contrast;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const resizeTo = (width: number, height: number) => {
  clientSize = { width, height };
  act(() => resizeObservers.filter(({ targets }) => targets.length > 0).forEach(({ notify }) => notify()));
};

describe("one canvas, one renderer", () => {
  it("R-MAP-02 E1 StrictMode initialises Pixi exactly once", async () => {
    // The real entry with a mocked library: Vitest gives the second of two overlapping imports of a mocked module the
    // real one, and StrictMode's two mounts do overlap.
    vi.doUnmock("./render/pixi/index");
    const { container } = render(
      <StrictMode>
        <Hero />
      </StrictMode>,
    );
    const canvas = canvasIn(container);
    expect(canvas.dataset.renderer).toBe("pending");
    expect(canvas.className).toBe("tactical-map-canvas");
    expect(canvas.getAttribute("aria-hidden")).toBe("true");
    expect(canvas.getAttribute("style")).toBeNull();
    await vi.waitFor(async () => {
      await settle();
      expect(canvas.dataset.renderer).toBe("pixi");
    });
    expect(pixi.init).toHaveBeenCalledTimes(1);
    expect(pixi.init.mock.calls[0]![0].canvas).toBe(canvas);
    expect(pixi.destroy).not.toHaveBeenCalled();
    expect(canvasIn(container)).toBe(canvas);
  });

  it("R-MAP-02 E2 unmounting before the import resolves initialises nothing and rejects nothing", async () => {
    const { unmount } = render(<Hero />);
    unmount();
    await vi.waitFor(() => expect(pixi.imports).toBe(1));
    await settle();
    expect(pixi.factory).not.toHaveBeenCalled();
    expect(unhandled).not.toHaveBeenCalled();
  });

  it("R-MAP-02 unmounting during init waits for it, then destroys", async () => {
    let finish!: (renderer: MapRenderer) => void;
    pixi.factory = vi.fn<Factory>(() => new Promise((resolve) => (finish = resolve)));
    const { container, unmount } = render(<Hero />);
    const canvas = canvasIn(container);
    await vi.waitFor(() => expect(pixi.factory).toHaveBeenCalledTimes(1));
    unmount();
    const renderer = fakeRenderer({ canvas, size: { ...clientSize, devicePixelRatio: 1 }, theme: "default" });
    finish(renderer);
    await settle();
    expect(renderer.log).toEqual(["destroy"]);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it("R-MAP-02 unmounting during an init that then fails is silent", async () => {
    let fail!: (error: Error) => void;
    pixi.factory = vi.fn<Factory>(() => new Promise((_, reject) => (fail = reject)));
    const { unmount } = render(<Hero />);
    await vi.waitFor(() => expect(pixi.factory).toHaveBeenCalledTimes(1));
    unmount();
    fail(new Error("no context"));
    await settle();
    expect(unhandled).not.toHaveBeenCalled();
    expect(contextCalls.filter(({ type }) => type === "2d")).toHaveLength(0);
  });

  it("R-MAP-02 a renderer that is ready late receives the current state and no motions", async () => {
    let finish!: () => void;
    pixi.factory = vi.fn<Factory>(
      (options) =>
        new Promise((resolve) => {
          finish = () => {
            created.push(fakeRenderer(options));
            resolve(created[0]!);
          };
        }),
    );
    const { container, rerender } = render(<Hero />);
    await vi.waitFor(() => expect(pixi.factory).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    fireEvent.keyDown(screen.getByRole("group", { name: "Map of this place controls" }), { key: "ArrowRight" });
    rerender(<Hero projection={heroAt(3)} />);
    resizeTo(900, 500);
    document.documentElement.dataset.contrast = "more";
    finish();
    await settle();
    const [renderer] = created;
    expect(renderer!.setFrame).toHaveBeenCalledTimes(1);
    expect(renderer!.setFrame.mock.calls[0]![0].tokens[0]!.x).toBe(3);
    expect(renderer!.setFrame.mock.calls[0]![1]).toEqual([]);
    expect(renderer!.setCamera).toHaveBeenCalledWith({ panX: -100, panY: -50, zoom: 1.25 });
    expect(renderer!.setCursor).toHaveBeenCalledWith({ x: 1, y: 0 });
    expect(renderer!.setSize).toHaveBeenCalledWith({ width: 900, height: 500, devicePixelRatio: 1 });
    expect(renderer!.setTheme).toHaveBeenCalledWith("contrast");
    expect(canvasIn(container).dataset.renderer).toBe("pixi");
  });
});

describe("choosing and losing a renderer", () => {
  it("R-MAP-03 E1 without WebGL2 the 2D renderer has drawn as soon as render() returns", async () => {
    vi.stubGlobal("WebGL2RenderingContext", undefined);
    const { container } = render(<Hero />);
    expect(canvasIn(container).dataset.renderer).toBe("canvas2d");
    expect(context.fillText).toHaveBeenCalled();
    await settle();
    expect(pixi.imports).toBe(0);
  });

  it("R-MAP-03 a WebGL2 context of the wrong type means 2D and no Pixi import", async () => {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(context as never);
    const { container } = render(<Hero />);
    expect(canvasIn(container).dataset.renderer).toBe("canvas2d");
    await settle();
    expect(pixi.imports).toBe(0);
  });

  it("R-MAP-03 an import failure falls back on the same canvas", async () => {
    pixi.importError = new Error("chunk missing");
    const { container } = render(<Hero />);
    const canvas = canvasIn(container);
    expect(canvas.dataset.renderer).toBe("pending");
    await vi.waitFor(async () => {
      await settle();
      expect(canvas.dataset.renderer).toBe("canvas2d");
    });
    expect(canvasIn(container)).toBe(canvas);
    expect(contextCalls.filter((call) => call.canvas === canvas).map(({ type }) => type)).toEqual(["2d"]);
    expect(context.fillText).toHaveBeenCalled();
    expect(unhandled).not.toHaveBeenCalled();
  });

  it("R-MAP-03 an init failure replaces the canvas once, then uses 2D", async () => {
    pixi.factory = vi.fn<Factory>(async () => {
      throw new Error("no context");
    });
    const { container } = render(<Hero />);
    const first = canvasIn(container);
    await vi.waitFor(async () => {
      await settle();
      expect(canvasIn(container).dataset.renderer).toBe("canvas2d");
    });
    expect(canvasIn(container)).not.toBe(first);
    expect(first.isConnected).toBe(false);
    expect(contextCalls.some((call) => call.canvas === first)).toBe(false);
    await settle();
    expect(pixi.factory).toHaveBeenCalledTimes(1);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it.each([
    { restoredAt: 2_999, renderer: "pixi" },
    { restoredAt: null, renderer: "canvas2d" },
  ])("R-MAP-03 E2 context lost, restored at $restoredAt ms: $renderer", async ({ restoredAt, renderer }) => {
    const real = await vi.importActual<typeof import("./render/pixi/index")>("./render/pixi/index");
    pixi.factory = vi.fn<Factory>((options) => real.createPixiRenderer(options));
    const { container } = render(<Hero />);
    const canvas = canvasIn(container);
    await vi.waitFor(async () => {
      await settle();
      expect(canvas.dataset.renderer).toBe("pixi");
    });
    vi.useFakeTimers();
    canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    act(() => void vi.advanceTimersByTime(2_999));
    expect(canvasIn(container).dataset.renderer).toBe("pixi");
    if (restoredAt !== null) canvas.dispatchEvent(new Event("webglcontextrestored"));
    act(() => void vi.advanceTimersByTime(1));
    expect(canvasIn(container).dataset.renderer).toBe(renderer);
    expect(canvasIn(container) === canvas).toBe(renderer === "pixi");
    act(() => void vi.advanceTimersByTime(10_000));
    expect(canvasIn(container).dataset.renderer).toBe(renderer);
    expect(pixi.factory).toHaveBeenCalledTimes(1);
  });

  it("R-MAP-03 our own destroy triggers no fallback", async () => {
    const { container, unmount, renderer } = await renderPixi();
    unmount();
    expect(renderer.destroy).toHaveBeenCalledTimes(1);
    renderer.options.onContextLost?.();
    await settle();
    expect(container.querySelector("canvas")).toBeNull();
    expect(contextCalls.filter(({ type }) => type === "2d")).toHaveLength(0);
  });

  it("R-MAP-03 camera, cursor, selection, input and size handling survive the replacement", async () => {
    const onViewChange = vi.fn();
    const { container, renderer, canvas } = await renderPixi({ onViewChange });
    const controls = screen.getByRole("group", { name: "Map of this place controls" });
    fireEvent.keyDown(controls, { key: "ArrowRight" });
    fireEvent.keyDown(controls, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    const camera = screen.getByLabelText("Map camera").textContent;

    act(() => renderer.options.onContextLost?.());
    const next = canvasIn(container);
    expect(next).not.toBe(canvas);
    expect(next.dataset.renderer).toBe("canvas2d");
    expect(renderer.destroy).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Map camera").textContent).toBe(camera);
    expect(screen.getByText(/On square 2, 1/)).toBeTruthy();
    expect(screen.getByLabelText("Selected cell details").textContent).toContain("Square 2, 1");
    // The bracket at zoom 1.25: pan -100,-50 plus one 50px cell, inset by 2px.
    expect(context.strokeRect).toHaveBeenLastCalledWith(-48, -48, 46, 46);

    expect(fireEvent.wheel(next, { deltaY: -1, cancelable: true })).toBe(false);
    expect(onViewChange.mock.calls.at(-1)![0].zoom).toBeCloseTo(1.375);
    onViewChange.mockClear();
    fireEvent.wheel(canvas, { deltaY: -1, cancelable: true });
    expect(onViewChange).not.toHaveBeenCalled();
    expect(resizeObservers.flatMap(({ targets }) => targets)).toEqual([next]);
    resizeTo(1000, 600);
    expect([next.width, next.height]).toEqual([1000, 600]);
    expect(pixi.factory).toHaveBeenCalledTimes(1);
  });

  it("R-MAP-03 a pan drag in progress continues on the replacement canvas", async () => {
    const capture = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "setPointerCapture", { value: capture, configurable: true });
    try {
      const onSelectionChange = vi.fn();
      const { container, renderer, canvas } = await renderPixi({ onSelectionChange });
      fireEvent.pointerDown(canvas, { clientX: 100, clientY: 100, pointerId: 7 });
      fireEvent.pointerMove(canvas, { clientX: 120, clientY: 110, pointerId: 7 });
      capture.mockClear();
      act(() => renderer.options.onContextLost?.());
      const next = canvasIn(container);
      expect(capture).toHaveBeenCalledTimes(1);
      expect(capture.mock.contexts[0]).toBe(next);
      fireEvent.pointerMove(next, { clientX: 150, clientY: 130, pointerId: 7 });
      expect(screen.getByLabelText("Map camera").textContent).toContain("Pan: 50, 30");
      fireEvent.pointerUp(next, { clientX: 150, clientY: 130, pointerId: 7 });
      fireEvent.pointerMove(next, { clientX: 300, clientY: 300, pointerId: 7 });
      expect(screen.getByLabelText("Map camera").textContent).toContain("Pan: 50, 30");
      expect(onSelectionChange).not.toHaveBeenCalled();
    } finally {
      delete (HTMLElement.prototype as Partial<HTMLElement>).setPointerCapture;
    }
  });
});

describe("frames and motion", () => {
  it("R-MAP-09 an identical refresh in a new object reaches the renderer not at all", async () => {
    const { update, renderer } = await renderPixi();
    renderer.log.length = 0;
    update({ projection: structuredClone(projection) });
    update({ projection: structuredClone(projection) });
    expect(renderer.log).toEqual([]);
    // Control: a real change does get through.
    update({ projection: heroAt(1) });
    expect(renderer.log).toEqual(["setFrame"]);
  });

  it("R-MAP-09 preview then confirm passes the path motion", async () => {
    const { update, renderer } = await renderPixi();
    update({ projection: preview });
    expect(renderer.setFrame.mock.lastCall![0].path).toHaveLength(5);
    expect(renderer.setFrame.mock.lastCall![1]).toEqual([]);
    update({ projection: structuredClone(preview) });
    update({ projection: heroAt(4) });
    expect(renderer.setFrame).toHaveBeenCalledTimes(3);
    expect(renderer.setFrame.mock.lastCall![1]).toEqual([
      { kind: "path", tokenId: "hero", points: preview.authoritativePath, durationMs: 440 },
    ]);
  });

  it("R-MAP-09 preview, cancel, then move only appears", async () => {
    const { update, renderer } = await renderPixi();
    update({ projection: preview });
    update({ projection });
    expect(renderer.setFrame.mock.lastCall![1]).toEqual([]);
    update({ projection: heroAt(4) });
    expect(renderer.setFrame.mock.lastCall![1]).toEqual([{ kind: "appear", tokenId: "hero", durationMs: 160 }]);
  });

  it("R-MAP-09 reduced motion is read when the motion is planned", async () => {
    let reduce = false;
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: reduce && query.includes("reduced-motion: reduce") }));
    const { update, renderer } = await renderPixi();
    update({ projection: preview });
    reduce = true;
    update({ projection: heroAt(4) });
    expect(renderer.setFrame.mock.lastCall![1]).toEqual([expect.objectContaining({ kind: "path", durationMs: 0 })]);
  });

  it("R-MAP-08 the cursor is set again after a map change", async () => {
    const { update, renderer } = await renderPixi();
    fireEvent.keyDown(screen.getByRole("group", { name: "Map of this place controls" }), { key: "ArrowRight" });
    renderer.log.length = 0;
    update({ projection: { ...projection, mapId: "map-2" } });
    expect(renderer.log).toEqual(["setFrame", "setCursor"]);
    expect(renderer.setCursor).toHaveBeenLastCalledWith({ x: 1, y: 0 });
  });
});

describe("size, theme and visibility", () => {
  it("R-MAP-11 E2 hidden, then shown at the same size: paused and resumed without a resize", async () => {
    const { renderer } = await renderPixi();
    renderer.log.length = 0;
    resizeTo(0, 0);
    expect(renderer.setPaused).toHaveBeenLastCalledWith(true);
    resizeTo(800, 400);
    expect(renderer.setPaused).toHaveBeenLastCalledWith(false);
    expect(renderer.log).toEqual(["setPaused", "setPaused"]);
    resizeTo(801, 400);
    expect(renderer.setSize).toHaveBeenCalledTimes(1);
  });

  it("R-MAP-11 a map mounted hidden starts at 640x360, paused, and takes the real size when shown", async () => {
    clientSize = { width: 0, height: 0 };
    const { renderer } = await renderPixi();
    expect(renderer.options.size).toMatchObject({ width: 640, height: 360 });
    expect(renderer.log[0]).toBe("setPaused");
    resizeTo(800, 400);
    expect(renderer.setSize).toHaveBeenCalledWith({ width: 800, height: 400, devicePixelRatio: 1 });
    expect(renderer.log.slice(-2)).toEqual(["setSize", "setPaused"]);
  });

  it("R-MAP-11 a pixel ratio change is picked up on window resize", async () => {
    const { renderer } = await renderPixi();
    fireEvent(window, new Event("resize"));
    expect(renderer.setSize).not.toHaveBeenCalled();
    vi.spyOn(window, "devicePixelRatio", "get").mockReturnValue(2);
    fireEvent(window, new Event("resize"));
    expect(renderer.setSize).toHaveBeenCalledWith({ width: 800, height: 400, devicePixelRatio: 2 });
  });

  it("R-MAP-10 pauses while the document is hidden", async () => {
    const { renderer } = await renderPixi();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    fireEvent(document, new Event("visibilitychange"));
    expect(renderer.setPaused).toHaveBeenLastCalledWith(true);
    hidden.mockReturnValue(false);
    fireEvent(document, new Event("visibilitychange"));
    expect(renderer.setPaused).toHaveBeenLastCalledWith(false);
  });

  it("R-MAP-01 a frame committed together with the show reaches the renderer before it resumes", async () => {
    // The browser reports the new size before it paints, which can be ahead of React's passive effects.
    const ReportSize = ({ children }: { children: ReactNode }) => {
      useLayoutEffect(() => resizeObservers.forEach(({ targets, notify }) => targets.length > 0 && notify()));
      return children;
    };
    const { rerender } = render(<Hero />, { wrapper: ReportSize });
    await vi.waitFor(async () => {
      await settle();
      expect(created).toHaveLength(1);
    });
    const renderer = created[0]!;
    resizeTo(0, 0);
    renderer.log.length = 0;
    clientSize = { width: 800, height: 400 };
    rerender(<Hero projection={heroAt(2)} />);
    expect(renderer.log).toEqual(["setFrame", "setPaused"]);
  });

  describe("hidden, given a new projection and shown within one rendering frame", () => {
    let deliver: () => void;
    beforeEach(() => {
      // As in a browser: a target is reported when its size differs from the last one reported, at first 0x0.
      const observers = new Set<{ check: () => void }>();
      vi.stubGlobal(
        "ResizeObserver",
        class {
          reported = new Map<Element, string>();
          constructor(readonly notify: () => void) {
            observers.add(this);
          }
          observe(target: Element) {
            this.reported.set(target, "0x0");
          }
          unobserve(target: Element) {
            this.reported.delete(target);
          }
          disconnect() {
            this.reported.clear();
          }
          check() {
            const now = `${clientSize.width}x${clientSize.height}`;
            const changed = [...this.reported].filter(([, last]) => last !== now);
            for (const [target] of changed) this.reported.set(target, now);
            if (changed.length > 0) this.notify();
          }
        },
      );
      deliver = () => act(() => observers.forEach((observer) => observer.check()));
    });

    it("R-MAP-10 Pixi resumes, without a resize, and animates the next move", async () => {
      const { update, renderer } = await renderPixi();
      deliver();
      renderer.log.length = 0;
      clientSize = { width: 0, height: 0 };
      update({ projection: heroAt(1) });
      // Shown by an ancestor, which need not render the map again.
      clientSize = { width: 800, height: 400 };
      deliver();
      expect(renderer.log).toEqual(["setPaused", "setFrame", "setPaused"]);
      expect(renderer.setPaused).toHaveBeenLastCalledWith(false);
      deliver();
      update({ projection: heroAt(1) });
      expect(renderer.log).toHaveLength(3);
      update({ projection: heroAt(2) });
      expect(renderer.log.slice(3)).toEqual(["setFrame"]);
      expect(renderer.setFrame.mock.lastCall![1]).toHaveLength(1);
    });

    it("R-MAP-01 the 2D canvas shows the new picture and answers the next change", () => {
      vi.stubGlobal("WebGL2RenderingContext", undefined);
      const { rerender } = render(<Hero />);
      deliver();
      context.ellipse.mockClear();
      context.clearRect.mockClear();
      clientSize = { width: 0, height: 0 };
      rerender(<Hero projection={{ ...projection, tokens: [] }} />);
      expect(context.clearRect).toHaveBeenCalledTimes(1);
      clientSize = { width: 800, height: 400 };
      deliver();
      expect(context.clearRect).toHaveBeenCalledTimes(2);
      expect(context.ellipse).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
      expect(context.clearRect).toHaveBeenCalledTimes(3);
    });
  });

  it("R-MAP-01 the 2D canvas replaces its picture while the document is hidden", async () => {
    vi.stubGlobal("WebGL2RenderingContext", undefined);
    const { rerender } = render(<Hero />);
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    fireEvent(document, new Event("visibilitychange"));
    context.clearRect.mockClear();
    context.ellipse.mockClear();
    rerender(<Hero projection={{ ...projection, tokens: [] }} />);
    expect(context.clearRect).toHaveBeenCalledTimes(1);
    expect(context.ellipse).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    fireEvent(document, new Event("visibilitychange"));
    expect(context.ellipse).not.toHaveBeenCalled();
  });

  it("shows the night version on a dark page", async () => {
    document.documentElement.dataset.theme = "dark";
    try {
      const { renderer } = await renderPixi();
      expect(renderer.options.theme).toBe("night");
      document.documentElement.dataset.theme = "light";
      await settle();
      expect(renderer.setTheme).toHaveBeenLastCalledWith("default");
    } finally {
      delete document.documentElement.dataset.theme;
    }
  });

  it("R-MAP-06 follows the contrast theme until unmounted", async () => {
    const { renderer, unmount } = await renderPixi();
    expect(renderer.options.theme).toBe("default");
    document.documentElement.dataset.contrast = "more";
    await settle();
    expect(renderer.setTheme).toHaveBeenLastCalledWith("contrast");
    unmount();
    renderer.setTheme.mockClear();
    delete document.documentElement.dataset.contrast;
    await settle();
    expect(renderer.setTheme).not.toHaveBeenCalled();
  });
});

describe("pressing the canvas", () => {
  const press = (canvas: HTMLCanvasElement, dx: number, dy: number) => {
    const at = { clientX: 150, clientY: 45, pointerId: 1 };
    const end = { clientX: at.clientX + dx, clientY: at.clientY + dy, pointerId: 1 };
    fireEvent.pointerDown(canvas, at);
    fireEvent.pointerMove(canvas, end);
    fireEvent.pointerUp(canvas, end);
  };
  async function pressable() {
    const onSelectionChange = vi.fn();
    const view = await renderPixi({ onSelectionChange });
    // Away from the page's corner, so that a missing offset would pick another cell.
    vi.spyOn(view.canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 30, 800, 400));
    return { ...view, onSelectionChange };
  }

  it.each([
    [0, 0],
    [3, 3],
    [-3, -3],
  ])("R-MAP-04 a press that moves %i,%i px selects the cell under it", async (dx, dy) => {
    const { canvas, renderer, onSelectionChange } = await pressable();
    press(canvas, dx, dy);
    // (150 - 20) / 40 = 3.25 across, (45 - 30) / 40 = 0.375 down.
    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({ x: 3, y: 0 }, projection.tiles[3]);
    expect(renderer.setCursor).toHaveBeenLastCalledWith({ x: 3, y: 0 });
    expect(screen.getByLabelText("Selected cell details").textContent).toContain("Square 4, 1");
  });

  it.each([
    [4, 0],
    [0, 4],
    [-4, 0],
    [0, -4],
  ])("R-MAP-04 a press that moves %i,%i px pans and does not select", async (dx, dy) => {
    const { canvas, renderer, onSelectionChange } = await pressable();
    press(canvas, dx, dy);
    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(renderer.setCamera).toHaveBeenLastCalledWith({ panX: dx, panY: dy, zoom: 1 });
    expect(screen.getByLabelText("Selected cell details").textContent).toBe("No square picked.");
  });
});

describe("a page that scrolls under the map", () => {
  it("R-MAP-04 selects the cell that was under the pointer at press time, even if the page then moves", async () => {
    const onSelectionChange = vi.fn();
    const { canvas } = await renderPixi({ onSelectionChange });
    const rect = vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 30, 800, 400));
    fireEvent.pointerDown(canvas, { clientX: 150, clientY: 45, pointerId: 1 });
    rect.mockReturnValue(new DOMRect(-60, 30, 800, 400));
    fireEvent.pointerUp(canvas, { clientX: 150, clientY: 45, pointerId: 1 });
    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({ x: 3, y: 0 }, projection.tiles[3]);
  });

  it("R-MAP-04 a press focuses the controls without scrolling to them", async () => {
    const { canvas } = await renderPixi();
    const controls = screen.getByRole("group", { name: "Map of this place controls" });
    const focus = vi.spyOn(controls, "focus");
    fireEvent.pointerDown(canvas, { clientX: 150, clientY: 45, pointerId: 1 });
    expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
    expect(document.activeElement).toBe(controls);
  });

  describe("revealing the destination", () => {
    let reveals: { hidden: boolean; style: string }[];
    beforeEach(() => {
      reveals = [];
      // jsdom has no scrollIntoView. The other tests in this file run without it.
      Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
        configurable: true,
        value: vi.fn(function (this: HTMLElement) {
          const { left, top, width, height } = this.style;
          reveals.push({ hidden: this.hidden, style: [left, top, width, height].join(" ") });
        }),
      });
    });
    afterEach(() => {
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
    });

    it("R-MAP-04 a new path reveals its last cell once, instantly and without moving focus", async () => {
      const { update, container } = await renderPixi();
      const zoomIn = screen.getByRole("button", { name: "Zoom in" });
      zoomIn.focus();
      update({ projection: preview });
      expect(reveals).toEqual([{ hidden: false, style: "160px 0px 40px 40px" }]);
      const reveal = vi.mocked(HTMLElement.prototype.scrollIntoView);
      expect(reveal).toHaveBeenCalledWith({ block: "nearest", inline: "nearest", behavior: "instant" });
      expect(document.activeElement).toBe(zoomIn);
      const marker = container.querySelector<HTMLElement>(".tactical-map-destination")!;
      expect(reveal.mock.contexts[0]).toBe(marker);
      expect(marker.hidden).toBe(true);
      expect(marker.getAttribute("aria-hidden")).toBe("true");
      expect(marker.tabIndex).toBe(-1);
      expect(marker.textContent).toBe("");
    });

    it("R-MAP-04 a first frame, a persisting path, a pan, a confirm and a cancel reveal nothing", async () => {
      const { update } = await renderPixi({ projection: preview });
      update({ projection: structuredClone(preview) });
      update({ projection: { ...preview, reachable: [{ x: 1, y: 0 }] } });
      update({ projection: { ...preview, authoritativePath: preview.authoritativePath!.slice(0, 3) } });
      fireEvent.click(screen.getByRole("button", { name: "Pan right", hidden: true }));
      update({ projection: heroAt(2) });
      expect(reveals).toEqual([]);
      // Control: after that, a new preview does.
      update({ projection: preview });
      expect(reveals).toHaveLength(1);
      update({ projection });
      expect(reveals).toHaveLength(1);
    });

    it("R-MAP-12 the clearance follows the Confirm bar's real height while a path is shown", () => {
      vi.stubGlobal("WebGL2RenderingContext", undefined);
      let height = 96.9;
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        return new DOMRect(0, 0, 300, this.className === "tactical-map-confirm" ? height : 0);
      });
      const clearances: string[] = [];
      const Panel = ({ map }: { map: TacticalMapProjection }) => (
        <section className="tactical-map-panel">
          <Hero projection={map} />
          {map.authoritativePath && <div className="tactical-map-confirm" />}
        </section>
      );
      const { container, rerender } = render(<Panel map={projection} />);
      const stage = container.querySelector<HTMLElement>(".tactical-map-stage")!;
      const clearance = () => stage.style.getPropertyValue("--confirm-bar-clearance");
      vi.mocked(HTMLElement.prototype.scrollIntoView).mockImplementation(() => void clearances.push(clearance()));
      expect(clearance()).toBe("");
      rerender(<Panel map={preview} />);
      // Already in place when the destination is scrolled to.
      expect(clearances).toEqual(["calc(98px + var(--confirm-bar-gap, 0.5rem))"]);
      // Another frame of the same preview costs no layout.
      const measured = vi.mocked(HTMLElement.prototype.getBoundingClientRect);
      measured.mockClear();
      rerender(<Panel map={{ ...preview, reachable: [{ x: 1, y: 0 }] }} />);
      expect(measured).not.toHaveBeenCalled();
      expect(clearance()).toBe("calc(98px + var(--confirm-bar-gap, 0.5rem))");
      height = 120;
      resizeTo(800, 400);
      expect(clearance()).toBe("calc(121px + var(--confirm-bar-gap, 0.5rem))");
      // Hidden: the last height still holds.
      height = 0;
      resizeTo(0, 0);
      expect(clearance()).toBe("calc(121px + var(--confirm-bar-gap, 0.5rem))");
      rerender(<Panel map={projection} />);
      expect(clearance()).toBe("");
    });

    it("R-MAP-04 StrictMode reveals a new path once", () => {
      vi.stubGlobal("WebGL2RenderingContext", undefined);
      const { rerender } = render(<Hero />, { wrapper: StrictMode });
      rerender(<Hero projection={preview} />);
      expect(reveals).toHaveLength(1);
    });

    it("R-MAP-04 a hidden map reveals nothing, then or when shown", async () => {
      const { update } = await renderPixi();
      resizeTo(0, 0);
      update({ projection: preview });
      resizeTo(800, 400);
      expect(reveals).toEqual([]);
    });

    it("R-MAP-04 only the part of the destination inside the canvas is revealed, and nothing if there is none", async () => {
      const { update } = await renderPixi();
      const left = screen.getByRole("button", { name: "Pan left", hidden: true });
      const down = screen.getByRole("button", { name: "Pan down", hidden: true });
      clientSize = { width: 180, height: 400 };
      update({ projection: preview });
      expect(reveals).toEqual([{ hidden: false, style: "160px 0px 20px 40px" }]);
      update({ projection });
      fireEvent.click(down);
      update({ projection: preview });
      update({ projection });
      for (let i = 0; i < 3; i++) fireEvent.click(left);
      update({ projection: preview });
      expect(reveals).toHaveLength(1);
    });
  });
});

describe("accessibility", () => {
  it("R-MAP-12 E1 three pans render the real component's table no extra time", async () => {
    let reads = 0;
    const counted = {
      ...projection,
      // Labels are read by the frame builder and the table. Neither may run again for a pan.
      tokens: projection.tokens.map((token) => ({
        ...token,
        get label() {
          reads += 1;
          return "Visible Hero";
        },
      })),
    };
    const { update } = await renderPixi({ projection: counted });
    const before = reads;
    expect(before).toBeGreaterThan(0);
    for (let i = 0; i < 3; i++) {
      fireEvent.click(screen.getByRole("button", { name: "Pan right", hidden: true }));
      // The parent may also pass new callbacks on each of its own renders.
      update({ projection: counted, onSelectionChange: () => {}, onViewChange: () => {} });
    }
    expect(screen.getByLabelText("Map camera").textContent).toContain("Pan: -240, 0");
    expect(reads).toBe(before);
  });

  it("R-MAP-12 the legend names textures for Pixi and symbols for 2D", async () => {
    const { container, renderer } = await renderPixi();
    const legend = () => container.querySelector(".tactical-map-legend")!;
    expect(legend().querySelector("summary")!.textContent).toBe("What the marks mean");
    for (const word of ["flagstones", "raised block", "planks", "ripples", "stones", "stipple", "tufts", "cracks"])
      expect(legend().textContent).toContain(word);
    act(() => renderer.options.onContextLost?.());
    expect(legend().textContent).toContain("# wall");
    expect(legend().textContent).not.toContain("flagstones");
  });
});
