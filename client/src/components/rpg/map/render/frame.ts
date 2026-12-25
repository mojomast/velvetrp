import type { TacticalMapProjection } from "../models";
import type { MapFrame } from "./types";

/** Derives everything drawable from this projection alone; never consults an earlier one (R-MAP-01). */
export function buildMapFrame(_projection: TacticalMapProjection, _controlledTokenId: string | null): MapFrame {
  throw new Error("not implemented: buildMapFrame");
}

export function monogramFor(_label: string): string {
  throw new Error("not implemented: monogramFor");
}

/** FNV-1a 32-bit of `mapId + ":" + x + ":" + y`, modulo 4. */
export function cellVariant(_mapId: string, _x: number, _y: number): 0 | 1 | 2 | 3 {
  throw new Error("not implemented: cellVariant");
}
