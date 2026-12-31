import { paintScene } from "./paint";
import type { SceneSpec } from "./stage";

export interface PaintRequest {
  id: number;
  spec: SceneSpec;
}
export type PaintAnswer = { id: number; picture: ImageBitmap } | { id: number; error: string };

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<PaintRequest>) => void) | null;
  postMessage: (answer: PaintAnswer, transfer?: Transferable[]) => void;
};

scope.onmessage = ({ data: { id, spec } }) => {
  try {
    const make = (width: number, height: number) => new OffscreenCanvas(width, height);
    const canvas = make(1, 1);
    for (const _ of paintScene(canvas, spec, make));
    const picture = canvas.transferToImageBitmap();
    scope.postMessage({ id, picture }, [picture]);
  } catch (error) {
    scope.postMessage({ id, error: String(error) });
  }
};
