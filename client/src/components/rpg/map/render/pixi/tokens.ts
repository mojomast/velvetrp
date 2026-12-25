import { CanvasTextMetrics, Container, Graphics, RenderLayer, Text } from "pixi.js";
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
/** Clear space between the corners of the monogram's box and the ring, in world units. */
const MONOGRAM_GAP = 0.75;
/** Box heights in em: capitals and digits, and anything that may carry accents or fill the em square. */
const CAPS_EM = 0.8;
const TALL_EM = 1.1;
/** On a large map at Fit the player's own token must still be findable, so its pale ring stops shrinking here. */
const HALO_MIN_DIAMETER_PX = 14;
const HALO_MIN_LINE_PX = 2;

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

/**
 * Font size in world units at which the whole box of the monogram lies inside the inner disc. `widthEm` is the
 * measured advance width per unit of font size; the default is wider than any bold capitals.
 */
export function monogramFontSize(
  diameter: number,
  ringWidth: number,
  chars: number,
  widthEm = chars * 0.95,
  heightEm = CAPS_EM,
): number {
  const room = diameter / 2 - CASING - ringWidth - MONOGRAM_GAP;
  return Math.min(diameter * 0.42, (2 * room) / Math.hypot(widthEm, heightEm));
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

  for (let i = 0; i < shape.notches; i += 1) {
    const points = notchPoints(radius, i);
    disc.poly(points).stroke({ color: palette.tokenCasing, width: CASING * 2, join: "round" });
    disc.poly(points).fill(ringColor);
  }
  return disc;
}

/** Radius and line width of the controlled token's extra ring, in world units. */
function haloShape(token: FrameToken, palette: MapPalette, zoom: number): { radius: number; width: number } {
  return {
    radius: Math.max(tokenDiameter(token) / 2 + 2.1, cssPxToWorld(HALO_MIN_DIAMETER_PX / 2, zoom)),
    width: Math.max(palette.tokenRingWidth * 0.6, cssPxToWorld(HALO_MIN_LINE_PX, zoom)),
  };
}

function drawHalo(halo: Graphics, token: FrameToken, palette: MapPalette, zoom: number): void {
  const { radius, width } = haloShape(token, palette, zoom);
  const casing = width + Math.max(1.6, cssPxToWorld(HALO_MIN_LINE_PX, zoom));
  halo
    .clear()
    .circle(0, 0, radius)
    .stroke({ color: palette.tokenCasing, width: casing })
    .circle(0, 0, radius)
    .stroke({ color: palette.controlledRing, width });
}

/** How far from its centre a token's disc and rings reach, in world units. */
function tokenReach(token: FrameToken, palette: MapPalette, zoom: number): number {
  const radius = tokenDiameter(token) / 2;
  if (token.controlled) {
    const halo = haloShape(token, palette, zoom);
    return halo.radius + halo.width / 2;
  }
  return ringShape(token.disposition).notches > 0 ? radius + Math.min(6, radius * 0.28) : radius;
}

interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

/** True when `box` touches the disc or rings of any token but `own`, at their frame positions. */
function coversAnother(
  box: Box,
  own: FrameToken,
  tokens: readonly FrameToken[],
  palette: MapPalette,
  zoom: number,
): boolean {
  return tokens.some((other) => {
    if (other === own) return false;
    const centre = tokenCentre(other);
    const x = other.x * CELL_SIZE + centre.x;
    const y = other.y * CELL_SIZE + centre.y;
    const dx = x - Math.max(box.left, Math.min(x, box.right));
    const dy = y - Math.max(box.top, Math.min(y, box.bottom));
    return Math.hypot(dx, dy) < tokenReach(other, palette, zoom);
  });
}

interface TokenView {
  readonly token: FrameToken;
  readonly node: Container;
  readonly monogram: Text;
  readonly monogramPx: number;
  readonly label: Text;
  /** Measured once, in CSS pixels. */
  readonly labelSize: { readonly width: number; readonly height: number };
  readonly halo: Graphics | null;
}

export function createTokenLayer(context: PixiLayerContext): PixiLayer {
  const root = new Container({ label: "tokens" });
  // Labels draw above the other discs, but beneath the controlled token, which no other label may cover.
  const labels = new RenderLayer();
  // For a label with no free side: beneath every disc.
  const buried = new RenderLayer();
  let palette = MAP_PALETTES[context.theme];
  let views = new Map<string, TokenView>();
  const posed = new Set<string>();
  let frame: MapFrame | null = null;
  let zoom = 0;
  let pixelRatio = 0;
  let textStep = 0;

  const clear = () => {
    labels.detachAll();
    buried.detachAll();
    for (const child of root.removeChildren()) {
      if (child !== labels && child !== buried) child.destroy({ children: true });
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
    const monogram = new Text({
      text: token.monogram,
      style: { fontFamily: FONT_FAMILY, fontSize: diameter * 0.42, fontWeight: "700", fill: palette.monogram },
      anchor: 0.5,
    });
    // Measured at the largest size it could have, then shrunk until its box fits the inner disc.
    const widthEm = CanvasTextMetrics.measureText(monogram.text, monogram.style).width / monogram.style.fontSize;
    const monogramPx = monogramFontSize(
      diameter,
      palette.tokenRingWidth,
      Array.from(token.monogram).length,
      widthEm,
      /^[ -~]*$/.test(token.monogram) ? CAPS_EM : TALL_EM,
    );
    monogram.style.fontSize = monogramPx;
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
    const { width, height } = CanvasTextMetrics.measureText(label.text, label.style);
    const halo = token.controlled ? new Graphics() : null;
    body.addChild(drawDisc(token, palette), ...(halo ? [halo] : []), monogram, label);
    node.addChild(body);
    return { token, node, monogram, monogramPx, label, labelSize: { width, height }, halo };
  };

  /** Below the token if that covers no other disc, else above it, else below but beneath every disc. */
  const placeLabel = ({ token, label, labelSize }: TokenView, tokens: readonly FrameToken[]) => {
    const centre = tokenCentre(token);
    const x = token.x * CELL_SIZE + centre.x;
    const y = token.y * CELL_SIZE + centre.y;
    const offset = tokenDiameter(token) / 2 + (ringShape(token.disposition).notches > 0 ? 2 : 1);
    const width = cssPxToWorld(labelSize.width, zoom);
    const height = cssPxToWorld(labelSize.height, zoom);
    const free = (top: number) =>
      !coversAnother(
        { left: x - width / 2, right: x + width / 2, top: y + top, bottom: y + top + height },
        token,
        tokens,
        palette,
        zoom,
      );
    const below = free(offset);
    const above = !below && free(-offset - height);
    label.position.set(0, above ? -offset - height : offset);

    label.parentRenderLayer?.detach(label);
    if (!below && !above) buried.attach(label);
    // The controlled token's own label stays with its node, over everything.
    else if (!token.controlled) labels.attach(label);
  };

  return {
    root,
    update(input) {
      const rebuilt = input.frame !== frame;
      if (rebuilt) {
        // Everything is replaced at once, so nothing of a token that left the projection survives (R-MAP-01).
        clear();
        frame = input.frame;
        root.addChild(buried);
        for (const token of frame.tokens) {
          const view = createView(token);
          views.set(token.tokenId, view);
          // The controlled token is last in draw order, so this puts the other labels just beneath it.
          if (token.controlled) root.addChild(labels);
          root.addChild(view.node);
        }
        if (!labels.parent) root.addChild(labels);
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
          if (view.halo) drawHalo(view.halo, view.token, palette, zoom);
          if (view.label.visible) placeLabel(view, input.frame.tokens);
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
      buried.destroy();
      root.destroy({ children: true });
    },
  };
}
