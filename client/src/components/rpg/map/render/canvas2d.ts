import type { TacticalMapPoint } from "../models";
import { CELL_SIZE } from "./camera";
import type { MapCamera, MapFrame, MapRenderer, MapRendererOptions, MapSize, MapTheme, Terrain } from "./types";

// Constants copied from the original TacticalMapCanvas drawing. They stay here rather than in theme.ts so the
// fallback looks exactly as it did before.
const BACKGROUND = "#11151a";
const TERRAIN_COLORS: Record<Terrain, string> = {
  unknown: "#20242a",
  floor: "#b4a58e",
  wall: "#474c54",
  door: "#775335",
  water: "#39779b",
  rubble: "#7e7568",
  sand: "#c5a969",
  grass: "#65894d",
  stone: "#888681",
};
// Redundant terrain symbols keep the map legible without relying on colour alone.
const TERRAIN_MARKS: Record<Terrain, string> = {
  unknown: "?",
  floor: ".",
  wall: "#",
  door: "=",
  water: "~",
  rubble: "^",
  sand: ":",
  grass: '"',
  stone: "+",
};

/**
 * Draws a MapFrame with the 2D context. Motions are ignored: tokens jump to their new cell, as they did before.
 * Every draw is synchronous, starting from the first `setFrame`. Before that, and after `destroy`, nothing is drawn.
 * While paused, only a frame newer than the picture on the canvas is drawn, so that the old picture cannot return.
 */
export function createCanvas2dRenderer(options: MapRendererOptions): MapRenderer {
  const { canvas } = options;
  // A canvas is locked to its first context type, so this must only run on the renderer chosen for it.
  // With no context (as in some test doubles), every method below stays a no-op.
  const context = canvas.getContext("2d");
  let viewport: MapSize = options.size;
  let camera: MapCamera = { panX: 0, panY: 0, zoom: 1 };
  let frame: MapFrame | null = null;
  /** The frame whose pixels are on the canvas. */
  let drawnFrame: MapFrame | null = null;
  let cursor: TacticalMapPoint | null = null;
  let paused = false;
  let destroyed = false;

  // Uncapped ratio, as the original canvas used. Pixi caps its own ratio elsewhere.
  const pixelRatio = () => Math.max(1, viewport.devicePixelRatio || 1);

  const applyBacking = () => {
    const ratio = pixelRatio();
    canvas.width = Math.round(viewport.width * ratio);
    canvas.height = Math.round(viewport.height * ratio);
  };

  const draw = () => {
    const replacesOldPicture = drawnFrame !== null && drawnFrame !== frame;
    if (!context || !frame || destroyed || (paused && !replacesOldPicture)) return;
    const ctx = context;
    const current = frame;
    const { panX, panY, zoom } = camera;
    const size = CELL_SIZE * zoom;
    const ratio = pixelRatio();

    // On every draw, as the original did: assigning the size, even an unchanged one, resets the whole context state.
    // Without it, a line width left by a path or a token ring would thicken the next picture's grid.
    applyBacking();
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, viewport.width, viewport.height);
    ctx.fillStyle = BACKGROUND;
    ctx.fillRect(0, 0, viewport.width, viewport.height);

    for (const cell of current.cells) {
      const x = panX + cell.x * size;
      const y = panY + cell.y * size;
      ctx.fillStyle = TERRAIN_COLORS[cell.terrain];
      ctx.globalAlpha = cell.visibility === "visible" ? 1 : 0.55;
      ctx.fillRect(x, y, size, size);
      ctx.fillStyle = "#101820";
      ctx.font = `bold ${Math.max(10, size * 0.4)}px monospace`;
      ctx.textAlign = "center";
      ctx.fillText(TERRAIN_MARKS[cell.terrain], x + size / 2, y + size * 0.65);
      if (cell.visibility !== "visible") {
        ctx.strokeStyle = "#abb2bb";
        ctx.beginPath();
        ctx.moveTo(x, y + size);
        ctx.lineTo(x + size, y);
        ctx.stroke();
      }
      ctx.strokeStyle = "rgba(255,255,255,.22)";
      ctx.strokeRect(x, y, size, size);
    }
    ctx.globalAlpha = 1;

    if (current.reachable.length > 0) {
      ctx.fillStyle = "rgba(83, 201, 135, .3)";
      for (const point of current.reachable) ctx.fillRect(panX + point.x * size, panY + point.y * size, size, size);
    }

    // A single point is not a path, so it draws nothing (as before).
    if (current.path.length > 1) {
      ctx.beginPath();
      ctx.strokeStyle = "#f6d365";
      ctx.lineWidth = Math.max(2, zoom * 3);
      current.path.forEach((point, index) => {
        const x = panX + (point.x + 0.5) * size;
        const y = panY + (point.y + 0.5) * size;
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    for (const token of current.tokens) {
      const x = panX + token.x * size;
      const y = panY + token.y * size;
      ctx.fillStyle =
        token.disposition === "friendly" ? "#45a7e8" : token.disposition === "hostile" ? "#d55252" : "#d1a64d";
      ctx.beginPath();
      ctx.ellipse(
        x + (token.width * size) / 2,
        y + (token.height * size) / 2,
        token.width * size * 0.38,
        token.height * size * 0.38,
        0,
        0,
        Math.PI * 2,
      );
      ctx.fill();
      if (token.controlled) {
        ctx.strokeStyle = "#fff2ad";
        ctx.lineWidth = 3;
        ctx.strokeRect(x + 3, y + 3, token.width * size - 6, token.height * size - 6);
      }
      ctx.fillStyle = "#fff";
      ctx.font = `bold ${Math.max(10, size * 0.25)}px sans-serif`;
      ctx.textAlign = "center";
      ctx.fillText(token.label.slice(0, 3), x + (token.width * size) / 2, y + (token.height * size) / 2 + size * 0.08);
    }

    if (cursor) {
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 3;
      ctx.strokeRect(panX + cursor.x * size + 2, panY + cursor.y * size + 2, size - 4, size - 4);
    }
    drawnFrame = current;
  };

  applyBacking();

  return {
    kind: "canvas2d",
    setFrame(next, _motions) {
      frame = next;
      draw();
    },
    setCamera(next) {
      camera = next;
      draw();
    },
    setSize(next) {
      viewport = next;
      draw();
    },
    setCursor(next) {
      cursor = next;
      draw();
    },
    // No contrast theme here: the original 2D canvas had none, so the call is accepted and does nothing.
    setTheme(_theme: MapTheme) {},
    setPaused(next) {
      if (paused === next) return;
      paused = next;
      draw();
    },
    // Releases references only. It does not reset the canvas, since that would clear the backing store.
    destroy() {
      if (destroyed) return;
      destroyed = true;
      frame = drawnFrame = null;
    },
  };
}
