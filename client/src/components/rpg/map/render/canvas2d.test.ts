import { afterEach, describe, expect, it, vi } from "vitest";
import { createCanvas2dRenderer } from "./canvas2d";
import type { MapFrame } from "./types";

// Hand-written frame for the same data. Tokens are listed in the original draw order.
const frame: MapFrame = {
  mapId: "fixture",
  width: 3,
  height: 2,
  cells: [
    { x: 0, y: 0, terrain: "floor", visibility: "visible", variant: 0, fogEdges: 0, wallEdges: 0 },
    { x: 1, y: 0, terrain: "water", visibility: "visible", variant: 0, fogEdges: 0, wallEdges: 0 },
    { x: 2, y: 0, terrain: "door", visibility: "explored", variant: 0, fogEdges: 0, wallEdges: 0 },
    { x: 0, y: 1, terrain: "wall", visibility: "visible", variant: 0, fogEdges: 0, wallEdges: 0 },
    { x: 1, y: 1, terrain: "grass", visibility: "explored", variant: 0, fogEdges: 0, wallEdges: 0 },
    { x: 2, y: 1, terrain: "stone", visibility: "visible", variant: 0, fogEdges: 0, wallEdges: 0 },
  ],
  tokens: [
    {
      tokenId: "hero",
      label: "Hero",
      monogram: "H",
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      disposition: "friendly",
      controlled: true,
    },
    {
      tokenId: "ox",
      label: "Ox",
      monogram: "O",
      x: 1,
      y: 1,
      width: 1,
      height: 1,
      disposition: "neutral",
      controlled: false,
    },
    {
      tokenId: "gob",
      label: "Goblin Scout",
      monogram: "G",
      x: 2,
      y: 1,
      width: 1,
      height: 1,
      disposition: "hostile",
      controlled: false,
    },
  ],
  reachable: [
    { x: 0, y: 1, outline: 0 },
    { x: 1, y: 0, outline: 0 },
  ],
  path: [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 2, y: 0 },
  ],
};

/** Records method calls and property writes, in order. Reads of unset properties return a logging method. */
function recordingContext() {
  const log: string[] = [];
  const props = new Map<string, unknown>();
  const format = (value: unknown) => (typeof value === "string" ? JSON.stringify(value) : String(value));
  const ctx = new Proxy({} as Record<string, unknown>, {
    get(_target, key) {
      if (typeof key !== "string") return undefined;
      if (props.has(key)) return props.get(key);
      return (...args: unknown[]) => {
        log.push(`${key}(${args.map(format).join(", ")})`);
      };
    },
    set(_target, key, value) {
      props.set(String(key), value);
      log.push(`${String(key)} = ${format(value)}`);
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, log };
}

afterEach(() => {
  vi.restoreAllMocks();
});

const EXPECTED_DRAW_CALLS: string[] = [
  "setTransform(1, 0, 0, 1, 0, 0)",
  "clearRect(0, 0, 640, 360)",
  'fillStyle = "#11151a"',
  "fillRect(0, 0, 640, 360)",
  'fillStyle = "#b4a58e"',
  "globalAlpha = 1",
  "fillRect(0, 0, 40, 40)",
  'fillStyle = "#101820"',
  'font = "bold 16px monospace"',
  'textAlign = "center"',
  'fillText(".", 20, 26)',
  'strokeStyle = "rgba(255,255,255,.22)"',
  "strokeRect(0, 0, 40, 40)",
  'fillStyle = "#39779b"',
  "globalAlpha = 1",
  "fillRect(40, 0, 40, 40)",
  'fillStyle = "#101820"',
  'font = "bold 16px monospace"',
  'textAlign = "center"',
  'fillText("~", 60, 26)',
  'strokeStyle = "rgba(255,255,255,.22)"',
  "strokeRect(40, 0, 40, 40)",
  'fillStyle = "#775335"',
  "globalAlpha = 0.55",
  "fillRect(80, 0, 40, 40)",
  'fillStyle = "#101820"',
  'font = "bold 16px monospace"',
  'textAlign = "center"',
  'fillText("=", 100, 26)',
  'strokeStyle = "#abb2bb"',
  "beginPath()",
  "moveTo(80, 40)",
  "lineTo(120, 0)",
  "stroke()",
  'strokeStyle = "rgba(255,255,255,.22)"',
  "strokeRect(80, 0, 40, 40)",
  'fillStyle = "#474c54"',
  "globalAlpha = 1",
  "fillRect(0, 40, 40, 40)",
  'fillStyle = "#101820"',
  'font = "bold 16px monospace"',
  'textAlign = "center"',
  'fillText("#", 20, 66)',
  'strokeStyle = "rgba(255,255,255,.22)"',
  "strokeRect(0, 40, 40, 40)",
  'fillStyle = "#65894d"',
  "globalAlpha = 0.55",
  "fillRect(40, 40, 40, 40)",
  'fillStyle = "#101820"',
  'font = "bold 16px monospace"',
  'textAlign = "center"',
  'fillText("\\"", 60, 66)',
  'strokeStyle = "#abb2bb"',
  "beginPath()",
  "moveTo(40, 80)",
  "lineTo(80, 40)",
  "stroke()",
  'strokeStyle = "rgba(255,255,255,.22)"',
  "strokeRect(40, 40, 40, 40)",
  'fillStyle = "#888681"',
  "globalAlpha = 1",
  "fillRect(80, 40, 40, 40)",
  'fillStyle = "#101820"',
  'font = "bold 16px monospace"',
  'textAlign = "center"',
  'fillText("+", 100, 66)',
  'strokeStyle = "rgba(255,255,255,.22)"',
  "strokeRect(80, 40, 40, 40)",
  "globalAlpha = 1",
  'fillStyle = "rgba(83, 201, 135, .3)"',
  "fillRect(0, 40, 40, 40)",
  "fillRect(40, 0, 40, 40)",
  "beginPath()",
  'strokeStyle = "#f6d365"',
  "lineWidth = 3",
  "moveTo(20, 20)",
  "lineTo(60, 20)",
  "lineTo(100, 20)",
  "stroke()",
  'fillStyle = "#45a7e8"',
  "beginPath()",
  "ellipse(20, 20, 15.2, 15.2, 0, 0, 6.283185307179586)",
  "fill()",
  'strokeStyle = "#fff2ad"',
  "lineWidth = 3",
  "strokeRect(3, 3, 34, 34)",
  'fillStyle = "#fff"',
  'font = "bold 10px sans-serif"',
  'textAlign = "center"',
  'fillText("Her", 20, 23.2)',
  'fillStyle = "#d1a64d"',
  "beginPath()",
  "ellipse(60, 60, 15.2, 15.2, 0, 0, 6.283185307179586)",
  "fill()",
  'fillStyle = "#fff"',
  'font = "bold 10px sans-serif"',
  'textAlign = "center"',
  'fillText("Ox", 60, 63.2)',
  'fillStyle = "#d55252"',
  "beginPath()",
  "ellipse(100, 60, 15.2, 15.2, 0, 0, 6.283185307179586)",
  "fill()",
  'fillStyle = "#fff"',
  'font = "bold 10px sans-serif"',
  'textAlign = "center"',
  'fillText("Gob", 100, 63.2)',
];

describe("createCanvas2dRenderer", () => {
  const size = { width: 640, height: 360, devicePixelRatio: 1 };
  const create = (ctx: CanvasRenderingContext2D | null) => {
    // The spy is typed for every context kind; the cast is only for that overload.
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
    return createCanvas2dRenderer({ canvas: document.createElement("canvas"), size, theme: "default" });
  };

  // Recorded once from the original TacticalMapCanvas drawing (before it was replaced), for this fixture.
  it("same draw calls as the original TacticalMapCanvas for the same data", () => {
    const { ctx, log } = recordingContext();
    const renderer = create(ctx);
    renderer.setCamera({ panX: 0, panY: 0, zoom: 1 });
    renderer.setFrame(frame, []);
    expect(log).toEqual(EXPECTED_DRAW_CALLS);
  });

  it("has no 2D context, so every method is a safe no-op", () => {
    const renderer = create(null);
    expect(() => {
      renderer.setFrame(frame, []);
      renderer.setCamera({ panX: 4, panY: 4, zoom: 2 });
      renderer.setSize({ width: 300, height: 200, devicePixelRatio: 2 });
      renderer.setCursor({ x: 1, y: 1 });
      renderer.setTheme("contrast");
      renderer.setPaused(true);
      renderer.setPaused(false);
      renderer.destroy();
      renderer.destroy();
    }).not.toThrow();
  });

  it("draws synchronously on each setter once a frame is set, and ignores motions", () => {
    const { ctx, log } = recordingContext();
    const renderer = create(ctx);
    renderer.setCamera({ panX: 0, panY: 0, zoom: 1 });
    expect(log).toEqual([]);
    renderer.setFrame(frame, [{ kind: "appear", tokenId: "hero", durationMs: 300 }]);
    const afterFrame = log.length;
    expect(afterFrame).toBeGreaterThan(0);
    renderer.setCursor({ x: 1, y: 1 });
    expect(log.slice(afterFrame).at(-1)).toBe("strokeRect(42, 42, 36, 36)");
  });

  it("setPaused(true) stops drawing, and unpausing draws once", () => {
    const { ctx, log } = recordingContext();
    const renderer = create(ctx);
    renderer.setFrame(frame, []);
    const clears = () => log.filter((entry) => entry.startsWith("clearRect(")).length;
    const before = clears();
    renderer.setPaused(true);
    renderer.setCamera({ panX: 10, panY: 0, zoom: 1 });
    renderer.setCursor({ x: 0, y: 0 });
    expect(clears()).toBe(before);
    renderer.setPaused(false);
    expect(clears()).toBe(before + 1);
  });

  it("destroy is idempotent and draws nothing afterwards", () => {
    const { ctx, log } = recordingContext();
    const renderer = create(ctx);
    renderer.setFrame(frame, []);
    renderer.destroy();
    renderer.destroy();
    const after = log.length;
    renderer.setCamera({ panX: 0, panY: 0, zoom: 1 });
    renderer.setFrame(frame, []);
    expect(log.length).toBe(after);
  });
});
