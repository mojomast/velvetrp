import { HOLE, WANT_WORDS, type Piece, type Sentence, type Span } from "./sentence";

/**
 * Between the sentence and the page. The editable element holds nothing but text and pieces side by side; a line break
 * is a character of the text. The browser does the typing, and this reads what became of it.
 */
export type PieceRegister = Map<string, Piece>;
export interface PieceLook {
  /** The name a screen reader says, with the kind behind it. */
  label: string;
  kind: string;
  mark?: string;
  /** For the colour: "hostile", "party" or "". */
  side?: string;
  style?: string;
  stale: boolean;
  active: boolean;
}

const pieceIdOf = (node: Node): string | null => (node instanceof HTMLElement ? (node.dataset.piece ?? null) : null);

export function readDom(root: Node, register: PieceRegister): Sentence {
  let text = "";
  const pieces: Piece[] = [];
  const visit = (node: Node) => {
    const id = pieceIdOf(node);
    if (id !== null) {
      const piece = register.get(id);
      if (piece) {
        text += HOLE;
        pieces.push(piece);
      }
    } else if (node.nodeType === Node.TEXT_NODE)
      text += (node.nodeValue ?? "").replaceAll("\u00A0", " ").replace(/[\uFFFC\u200B\uFEFF\r]/gu, "");
    else {
      // A block is something a browser or an extension put in; it stands on a line of its own.
      if (node instanceof HTMLElement && /^(?:DIV|P|LI)$/u.test(node.tagName) && text && !text.endsWith("\n"))
        text += "\n";
      node.childNodes.forEach(visit);
    }
  };
  root.childNodes.forEach(visit);
  return { text, pieces };
}

/** Whether there is nothing in the element but what `writeDom` would put there. */
export const isPlainDom = (root: Node): boolean =>
  [...root.childNodes].every(
    (node) => node.nodeType === Node.TEXT_NODE || node.nodeName === "BR" || pieceIdOf(node) !== null,
  );

let nextId = 0;
export function dressPiece(element: HTMLElement, piece: Piece, look: PieceLook): void {
  const set = (name: string, value: string | null) => {
    if (value === null) element.removeAttribute(name);
    else if (element.getAttribute(name) !== value) element.setAttribute(name, value);
  };
  set("aria-label", look.label);
  set("data-kind", look.kind);
  set("data-mark", look.mark ?? null);
  set("data-side", look.side ?? null);
  set("data-stale", look.stale ? "true" : null);
  set("data-active", look.active ? "true" : null);
  set("style", look.style ?? null);
  const words = piece.kind === "open" ? WANT_WORDS[piece.want] : piece.name;
  if (element.textContent !== words) element.textContent = words;
}
function pieceElement(piece: Piece, look: PieceLook, register: PieceRegister): HTMLElement {
  const element = document.createElement("span");
  const id = String((nextId += 1));
  register.set(id, piece);
  element.dataset.piece = id;
  element.className = "sentence-piece";
  element.setAttribute("contenteditable", "false");
  element.setAttribute("role", "img");
  element.setAttribute("translate", "no");
  element.setAttribute("spellcheck", "false");
  element.draggable = true;
  dressPiece(element, piece, look);
  return element;
}

export function writeDom(
  root: HTMLElement,
  { text, pieces }: Sentence,
  lookOf: (piece: Piece, at: number) => PieceLook,
  register: PieceRegister,
): void {
  register.clear();
  const nodes: Node[] = [];
  let at = 0;
  text.split(HOLE).forEach((words, index) => {
    if (index > 0) {
      nodes.push(pieceElement(pieces[index - 1]!, lookOf(pieces[index - 1]!, at), register));
      at += 1;
    }
    if (words) nodes.push(document.createTextNode(words));
    at += words.length;
  });
  // Without this a last line that is still empty has no height, and a caret behind a last piece no place.
  if (/(?:^|[\n\uFFFC])$/u.test(text)) nodes.push(document.createElement("br"));
  root.replaceChildren(...nodes);
}

/** Puts the looks of this moment on pieces that stand there already, without touching the caret. */
export function dressPieces(
  root: HTMLElement,
  lookOf: (piece: Piece, at: number) => PieceLook,
  register: PieceRegister,
): void {
  let at = 0;
  for (const node of root.childNodes) {
    const piece = register.get(pieceIdOf(node) ?? "");
    if (piece) {
      dressPiece(node as HTMLElement, piece, lookOf(piece, at));
      at += 1;
    } else at += node.nodeType === Node.TEXT_NODE ? (node.nodeValue ?? "").length : 0;
  }
}

/** The place in the sentence of a point in the page. */
export function positionOf(root: HTMLElement, node: Node, offset: number, register: PieceRegister): number {
  const range = document.createRange();
  range.setStart(root, 0);
  range.setEnd(node, offset);
  return readDom(range.cloneContents(), register).text.length;
}
/** The point in the page for a place in the sentence; beside a piece it is in the text, where the caret can be seen. */
export function pointOf(root: HTMLElement, position: number): [Node, number] {
  let left = position;
  const nodes = [...root.childNodes];
  for (const [index, node] of nodes.entries()) {
    const text = node.nodeType === Node.TEXT_NODE;
    const length = text ? (node.nodeValue ?? "").length : pieceIdOf(node) !== null ? 1 : 0;
    if (text && left <= length) return [node, left];
    if (!text && left === 0) return [root, index];
    left -= length;
  }
  return [root, nodes.at(-1)?.nodeName === "BR" ? nodes.length - 1 : nodes.length];
}

export function readSpan(root: HTMLElement, register: PieceRegister): Span | null {
  const selection = document.getSelection();
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  return {
    start: positionOf(root, range.startContainer, range.startOffset, register),
    end: positionOf(root, range.endContainer, range.endOffset, register),
  };
}
export function writeSpan(root: HTMLElement, { start, end }: Span): void {
  const selection = document.getSelection();
  if (!selection) return;
  const [from, fromOffset] = pointOf(root, start);
  const [to, toOffset] = start === end ? [from, fromOffset] : pointOf(root, end);
  selection.setBaseAndExtent(from, fromOffset, to, toOffset);
}
