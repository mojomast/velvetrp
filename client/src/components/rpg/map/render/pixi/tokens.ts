import { Container, Graphics, RenderLayer, Text } from "pixi.js";
import { CELL_SIZE } from "../camera";
import { MAP_PALETTES, type MapPalette } from "../theme";
import type { Disposition, FrameToken, MapFrame } from "../types";
import { cssPxToWorld, LABEL_MIN_ZOOM, type PixiLayer, type PixiLayerContext } from "./layer";

const FONT_FAMILY = ["system-ui", "-apple-system", "Segoe UI", "Roboto", "Helvetica Neue", "Arial", "sans-serif"];
const LABEL_FONT_PX = 12;
const LABEL_MAX_CHARS = 14;
/** Smaller than this on screen, a monogram is only noise on the ring. */
const MONOGRAM_MIN_PX = 4;
const CASING = 1.5;
const NEUTRAL_DASHES = 8;
const DASH_DUTY = 0.62;

/** R-MAP-07: 84% of the footprint's shorter side, in world units. */
export function tokenDiameter(footprint: { readonly width: number; readonly height: number }): number {
  return Math.min(footprint.width, footprint.height) * CELL_SIZE * 0.84;
}

/** Centre of the footprint, relative to its top-left corner, in world units. */
export function tokenCentre(footprint: { readonly width: number; readonly height: number }): { x: number; y: number } {
  return { x: (footprint.width * CELL_SIZE) / 2, y: (footprint.height * CELL_SIZE) / 2 };
}

/** Counts code points, so a surrogate pair is never split. The ellipsis is one of the 14. */
export function truncateLabel(label: string): string {
  const chars = Array.from(label);
  return chars.length <= LABEL_MAX_CHARS ? label : `${chars.slice(0, LABEL_MAX_CHARS - 1).join("")}…`;
}

/**
 * Zoom rounded up to a half power of two. Monograms are re-rasterised only when this changes, not on every wheel
 * tick, and are then shrunk by at most 1.41x, which stays sharp.
 */
export function textZoomStep(zoom: number): number {
  return Math.min(4, Math.max(0.25, 2 ** (Math.ceil(Math.log2(zoom) * 2) / 2)));
}

/** The shape cues that tell dispositions apart without colour. */
export function ringShape(disposition: Disposition): { dashes: number; notches: number } {
  return { dashes: disposition === "neutral" ? NEUTRAL_DASHES : 0, notches: disposition === "hostile" ? 4 : 0 };
}

/** Font size in world units that keeps the monogram inside the ring, even with the thicker contrast ring. */
export function monogramFontSize(diameter: number, ringWidth: number, chars: number): number {
  const inner = diameter - 2 * (CASING + ringWidth);
  const fit = chars >= 3 ? 0.5 : chars === 2 ? 0.66 : 0.8;
  return Math.min(diameter * 0.42, inner * fit);
}

/** A filled ring segment, tessellated here so that it stays round at zoom 4. */
function annularSector(inner: number, outer: number, from: number, to: number): number[] {
  const steps = 12;
  const points: number[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const angle = from + ((to - from) * i) / steps;
    points.push(Math.cos(angle) * outer, Math.sin(angle) * outer);
  }
  for (let i = steps; i >= 0; i -= 1) {
    const angle = from + ((to - from) * i) / steps;
    points.push(Math.cos(angle) * inner, Math.sin(angle) * inner);
  }
  return points;
}

/** Diagonal, because a square footprint has the most spare room towards its corners. */
function notchPoints(radius: number, index: number): number[] {
  const angle = Math.PI / 4 + (index * Math.PI) / 2;
  const base = radius - CASING - 0.5;
  const tip = radius + Math.min(6, radius * 0.28);
  const spread = Math.min(0.26, 4.5 / radius);
  return [
    Math.cos(angle - spread) * base,
    Math.sin(angle - spread) * base,
    Math.cos(angle) * tip,
    Math.sin(angle) * tip,
    Math.cos(angle + spread) * base,
    Math.sin(angle + spread) * base,
  ];
}

function drawDisc(token: FrameToken, palette: MapPalette): Graphics {
  const radius = tokenDiameter(token) / 2;
  const ringOuter = radius - CASING;
  const ringInner = ringOuter - palette.tokenRingWidth;
  const ringColor = palette.tokenRing[token.disposition];
  const { color: shadow, alpha: shadowAlpha } = palette.tokenShadow;
  const shape = ringShape(token.disposition);
  const disc = new Graphics()
    .circle(0, radius * 0.16, radius + 1.5)
    .fill({ color: shadow, alpha: shadowAlpha * 0.5 })
    .circle(0, radius * 0.1, radius)
    .fill({ color: shadow, alpha: shadowAlpha })
    .circle(0, 0, radius)
    .fill(palette.tokenCasing)
    .circle(0, 0, ringInner)
    .fill(palette.tokenDisc)
    // A faint raised centre gives depth without costing the monogram its contrast.
    .circle(0, -ringInner * 0.14, ringInner * 0.8)
    .fill({ color: "#ffffff", alpha: 0.07 });

  if (shape.dashes === 0) {
    disc.circle(0, 0, (ringOuter + ringInner) / 2).stroke({ color: ringColor, width: palette.tokenRingWidth });
  } else {
    const period = (Math.PI * 2) / shape.dashes;
    for (let i = 0; i < shape.dashes; i += 1) {
      const middle = -Math.PI / 2 + i * period;
      const half = (period * DASH_DUTY) / 2;
      disc.poly(annularSector(ringInner, ringOuter, middle - half, middle + half)).fill(ringColor);
    }
  }

  if (token.controlled) {
    const width = palette.tokenRingWidth * 0.6;
    const outer = radius + 2.1;
    disc.circle(0, 0, outer).stroke({ color: palette.tokenCasing, width: width + 1.6 });
    disc.circle(0, 0, outer).stroke({ color: palette.controlledRing, width });
  }

  for (let i = 0; i < shape.notches; i += 1) {
    const points = notchPoints(radius, i);
    disc.poly(points).stroke({ color: palette.tokenCasing, width: CASING * 2, join: "round" });
    disc.poly(points).fill(ringColor);
  }
  return disc;
}

interface TokenView {
  readonly token: FrameToken;
  readonly node: Container;
  readonly monogram: Text;
  readonly monogramPx: number;
  readonly label: Text;
}

export function createTokenLayer(context: PixiLayerContext): PixiLayer {
  const root = new Container({ label: "tokens" });
  // Labels draw above every disc, so the token in the row below cannot cover the name of the one above.
  const labels = new RenderLayer();
  let palette = MAP_PALETTES[context.theme];
  let views = new Map<string, TokenView>();
  const posed = new Set<string>();
  let frame: MapFrame | null = null;
  let zoom = 0;
  let pixelRatio = 0;
  let textStep = 0;

  const clear = () => {
    labels.detachAll();
    for (const child of root.removeChildren()) {
      if (child !== labels) child.destroy({ children: true });
    }
    views = new Map();
    posed.clear();
  };

  const createView = (token: FrameToken): TokenView => {
    const node = new Container({ label: token.tokenId });
    node.position.set(token.x * CELL_SIZE, token.y * CELL_SIZE);
    const body = new Container();
    const centre = tokenCentre(token);
    body.position.set(centre.x, centre.y);
    const diameter = tokenDiameter(token);
    const monogramPx = monogramFontSize(diameter, palette.tokenRingWidth, Array.from(token.monogram).length);
    const monogram = new Text({
      text: token.monogram,
      style: { fontFamily: FONT_FAMILY, fontSize: monogramPx, fontWeight: "700", fill: palette.monogram },
      anchor: 0.5,
    });
    const label = new Text({
      text: truncateLabel(token.label),
      style: {
        fontFamily: FONT_FAMILY,
        fontSize: LABEL_FONT_PX,
        fontWeight: "600",
        fill: palette.label,
        stroke: { color: palette.labelCasing, width: 3.5, join: "round" },
      },
      anchor: { x: 0.5, y: 0 },
      roundPixels: true,
    });
    label.position.set(0, diameter / 2 + (ringShape(token.disposition).notches > 0 ? 2 : 1));
    body.addChild(drawDisc(token, palette), monogram, label);
    node.addChild(body);
    labels.attach(label);
    return { token, node, monogram, monogramPx, label };
  };

  return {
    root,
    update(input) {
      const rebuilt = input.frame !== frame;
      if (rebuilt) {
        // Everything is replaced at once, so nothing of a token that left the projection survives (R-MAP-01).
        clear();
        frame = input.frame;
        for (const token of frame.tokens) {
          const view = createView(token);
          views.set(token.tokenId, view);
          root.addChild(view.node);
        }
        root.addChild(labels);
      }

      const step = textZoomStep(input.zoom);
      if (rebuilt || input.zoom !== zoom || input.pixelRatio !== pixelRatio) {
        const rasterise = rebuilt || step !== textStep || input.pixelRatio !== pixelRatio;
        zoom = input.zoom;
        pixelRatio = input.pixelRatio;
        textStep = step;
        for (const view of views.values()) {
          view.monogram.visible = view.monogramPx * zoom >= MONOGRAM_MIN_PX;
          view.label.visible = zoom >= LABEL_MIN_ZOOM;
          view.label.scale.set(cssPxToWorld(1, zoom));
          if (rasterise) {
            view.monogram.resolution = pixelRatio * step;
            // Labels keep one size on screen, so only the device ratio matters to them.
            view.label.resolution = pixelRatio;
          }
        }
      }

      for (const tokenId of posed) {
        if (input.poses.has(tokenId)) continue;
        const view = views.get(tokenId)!;
        view.node.position.set(view.token.x * CELL_SIZE, view.token.y * CELL_SIZE);
        view.node.alpha = 1;
        posed.delete(tokenId);
      }
      for (const [tokenId, pose] of input.poses) {
        const view = views.get(tokenId);
        if (!view) continue;
        view.node.position.set(pose.x * CELL_SIZE, pose.y * CELL_SIZE);
        view.node.alpha = pose.alpha;
        posed.add(tokenId);
      }
    },
    setTheme(theme) {
      palette = MAP_PALETTES[theme];
      frame = null;
    },
    destroy() {
      clear();
      labels.destroy();
      root.destroy({ children: true });
    },
  };
}
