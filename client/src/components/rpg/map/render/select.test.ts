import { afterEach, describe, expect, it, vi } from "vitest";
import { supportsWebGL2 } from "./select";

class FakeWebGL2 {
  readonly loseContext = vi.fn();
  getExtension() {
    return { loseContext: this.loseContext };
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const mockContext = (value: unknown) =>
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(value as never);

describe("supportsWebGL2", () => {
  it("R-MAP-03 E1: is false in jsdom, which has no WebGL2RenderingContext, without probing a canvas", () => {
    const getContext = mockContext({});
    expect(supportsWebGL2()).toBe(false);
    expect(getContext).not.toHaveBeenCalled();
  });

  it("R-MAP-03: is false when getContext returns a truthy object of another type", () => {
    vi.stubGlobal("WebGL2RenderingContext", FakeWebGL2);
    mockContext({ fillRect: vi.fn() });
    expect(supportsWebGL2()).toBe(false);
  });

  it("R-MAP-03: is false when getContext returns null or throws", () => {
    vi.stubGlobal("WebGL2RenderingContext", FakeWebGL2);
    const getContext = mockContext(null);
    expect(supportsWebGL2()).toBe(false);
    getContext.mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(supportsWebGL2()).toBe(false);
  });

  it("R-MAP-03: is true for a real context, and gives that context back", () => {
    vi.stubGlobal("WebGL2RenderingContext", FakeWebGL2);
    const context = new FakeWebGL2();
    mockContext(context);
    expect(supportsWebGL2()).toBe(true);
    expect(context.loseContext).toHaveBeenCalledOnce();
  });

  it("R-MAP-03: probes a throwaway canvas, never one in the page", () => {
    vi.stubGlobal("WebGL2RenderingContext", FakeWebGL2);
    const live = document.body.appendChild(document.createElement("canvas"));
    const getContext = mockContext(null);
    supportsWebGL2();
    expect(getContext.mock.contexts).toHaveLength(1);
    expect(getContext.mock.contexts[0]).not.toBe(live);
    live.remove();
  });
});
