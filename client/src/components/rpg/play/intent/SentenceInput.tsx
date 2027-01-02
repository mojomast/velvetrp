import { useContext, useEffect, useImperativeHandle, useLayoutEffect, useRef, type RefObject } from "react";
import { HeroHuesContext, heroColor } from "../heroColors";
import {
  dressPieces,
  isPlainDom,
  positionOf,
  readDom,
  readSpan,
  writeDom,
  writeSpan,
  type PieceLook,
} from "./editorDom";
import { draggedPiece } from "./IntentProvider";
import { kindWords } from "./pickables";
import {
  cleanWords,
  HOLE,
  pieceAt,
  plainSentence,
  sameSentence,
  sliceSentence,
  spliceSentence,
  WANT_WORDS,
  wordsOf,
  type Piece,
  type Sentence,
  type Span,
} from "./sentence";
import type { SentenceBuilder } from "./useSentenceBuilder";
import { DRAG_TYPE } from "./useIntent";

/** What was copied out of a sentence last, so that pasting it back brings the pieces and not only their names. */
let copied: { words: string; sentence: Sentence } | null = null;

/** Only plain text where the browser can promise it; the handlers below hold everywhere else. */
const editable = (() => {
  if (typeof document === "undefined") return "true";
  const probe = document.createElement("div");
  probe.setAttribute("contenteditable", "plaintext-only");
  return probe.contentEditable === "plaintext-only" ? "plaintext-only" : "true";
})();

export interface SentenceInputProps {
  id: string;
  builder: SentenceBuilder;
  inputRef: RefObject<HTMLElement>;
  disabled: boolean;
  label: string;
  describedBy: string;
  placeholder: string;
  listId: string;
  onSend: () => void;
}

/**
 * The input: an editable element of our own rather than a text box, because a piece has to stand between the letters.
 * The browser keeps the work it is good at: typing, the caret, selection, dictation, spelling and foreign keyboards.
 * What touches a piece is done on the sentence itself and drawn again, and so are undo and paste, which every browser
 * does differently around something that is not a letter.
 */
export function SentenceInput({
  id,
  builder,
  inputRef,
  disabled,
  label,
  describedBy,
  placeholder,
  listId,
  onSend,
}: SentenceInputProps) {
  const register = useRef(new Map<string, Piece>()).current;
  const hues = useContext(HeroHuesContext);
  const composing = useRef(false);
  const pointer = useRef(false);
  const arrow = useRef(false);
  const movingRef = useRef<Span | null>(null);
  const { sentence, live, list } = builder;

  const lookOf = (piece: Piece, at: number): PieceLook => {
    const active = Boolean(list?.replaces && list.span.start === at);
    if (piece.kind === "open") return { label: `Gap: ${WANT_WORDS[piece.want]}`, kind: "open", stale: false, active };
    const known = piece.entry ? builder.resolve({ ...piece, can: [], detail: "" }) : null;
    const own = piece.kind === "weapon" || piece.kind === "thing" || piece.kind === "money";
    const color = piece.kind === "person" ? known?.actorId : own ? builder.actorId : undefined;
    return {
      label: `${piece.name}, ${kindWords(piece.kind)}`,
      kind: piece.kind,
      mark: known?.mark,
      side: piece.kind !== "person" ? undefined : known?.hostile ? "hostile" : known?.actorId ? "party" : "other",
      style: color ? `--piece: ${heroColor(hues, color)}` : undefined,
      stale: builder.stale(piece) !== null,
      active,
    };
  };

  useLayoutEffect(() => {
    const root = inputRef.current;
    // What the program writes comes before what is still being composed; what is typed does not disturb it.
    if (!root || (composing.current && !live.placeCaret)) return;
    if (!sameSentence(readDom(root, register), sentence) || !isPlainDom(root) || root.childNodes.length === 0)
      writeDom(root, sentence, lookOf, register);
    else dressPieces(root, lookOf, register);
    if (live.placeCaret) {
      live.placeCaret = false;
      composing.current = false;
      if (document.activeElement === root) {
        writeSpan(root, live.span);
        showCaret(root);
      }
    }
  });

  useImperativeHandle(
    builder.editorRef,
    () => ({
      hasFocus: () => document.activeElement === inputRef.current,
      focus: () => {
        const root = inputRef.current;
        if (!root) return;
        root.focus({ preventScroll: true });
        // The caret goes where the sentence has it once the sentence is drawn.
        live.placeCaret = true;
        requestAnimationFrame(() => {
          if (document.activeElement !== root || composing.current) return;
          writeSpan(root, live.span);
          showCaret(root);
        });
      },
    }),
    [inputRef, live],
  );

  const handlers = useRef<Record<string, (event: never) => void>>({});
  const read = (): { next: Sentence; span: Span } => {
    const root = inputRef.current!;
    const next = readDom(root, register);
    const end = next.text.length;
    return { next, span: readSpan(root, register) ?? { start: end, end } };
  };
  const insertWords = (words: string, span: Span) => {
    const text = cleanWords(words);
    builder.replaceSpan(copied && copied.words === text ? copied.sentence : plainSentence(text), span);
  };
  const crossesPiece = ({ start, end }: Span) => live.sentence.text.slice(start, end).includes(HOLE);

  handlers.current = {
    beforeinput(event: InputEvent) {
      if (event.isComposing || composing.current) return;
      const kind = event.inputType;
      const root = inputRef.current!;
      const span = readSpan(root, register) ?? live.span;
      const { text } = live.sentence;
      const take = (act: () => void) => {
        event.preventDefault();
        act();
      };
      if (kind === "historyUndo") take(builder.undo);
      else if (kind === "historyRedo") take(builder.redo);
      else if (kind === "insertParagraph" || kind === "insertLineBreak")
        take(() => builder.replaceSpan("\n", span, "edit"));
      else if (kind.startsWith("format")) event.preventDefault();
      else if (kind === "insertFromPaste" || kind === "insertFromDrop" || kind === "insertFromYank")
        take(() => insertWords(event.dataTransfer?.getData("text/plain") ?? event.data ?? "", span));
      else if (kind === "insertText" && event.data) {
        const { data } = event;
        if (
          live.ownSpace !== null &&
          live.ownSpace === span.start &&
          span.start === span.end &&
          /^[.,;:!?]/u.test(data)
        )
          take(() => builder.replaceSpan(data, { start: span.start - 1, end: span.end }, "type"));
        else if (crossesPiece(span)) take(() => builder.replaceSpan(data, span, "type"));
        // A word right behind a piece would be glued to its name.
        else if (span.start === span.end && text[span.start - 1] === HOLE && /^[\p{L}\p{N}]/u.test(data))
          take(() => builder.replaceSpan(` ${data}`, span, "type"));
      } else if (kind.startsWith("delete")) {
        if (crossesPiece(span)) take(() => builder.replaceSpan("", span, "edit"));
        else if (span.start === span.end) {
          const at = kind.endsWith("Forward") ? span.start : span.start - 1;
          if (text[at] === HOLE) take(() => builder.replaceSpan("", { start: at, end: at + 1 }, "edit"));
        }
      }
    },
    input(event: InputEvent) {
      const { next, span } = read();
      const deleting = event.inputType?.startsWith("delete");
      if (builder.change(next, span, deleting ? "delete" : "type", !isPlainDom(inputRef.current!)))
        builder.relist(next, span.end);
    },
    compositionstart() {
      composing.current = true;
      // What is composed is a step of its own for undo.
      live.lastAt = 0;
    },
    compositionend() {
      composing.current = false;
      const { next, span } = read();
      if (builder.change(next, span, "type", true)) builder.relist(next, span.end);
    },
    copy(event: ClipboardEvent) {
      const span = readSpan(inputRef.current!, register);
      if (!span || span.start === span.end) return;
      const part = sliceSentence(live.sentence, span.start, span.end);
      copied = { words: wordsOf(part), sentence: part };
      event.clipboardData?.setData("text/plain", copied.words);
      event.preventDefault();
      if (event.type === "cut" && !disabled) builder.replaceSpan("", span, "edit");
    },
    paste(event: ClipboardEvent) {
      event.preventDefault();
      insertWords(event.clipboardData?.getData("text/plain") ?? "", readSpan(inputRef.current!, register) ?? live.span);
    },
    dragstart(event: DragEvent) {
      const root = inputRef.current!;
      const piece = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>("[data-piece]") : null;
      const at = piece ? positionOf(root, root, [...root.childNodes].indexOf(piece), register) : null;
      movingRef.current = at === null ? readSpan(root, register) : { start: at, end: at + 1 };
      if (at !== null) event.dataTransfer?.setData("text/plain", piece!.textContent ?? "");
    },
    dragend() {
      movingRef.current = null;
    },
    dragover(event: DragEvent) {
      if (!event.dataTransfer?.types.includes(DRAG_TYPE)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    },
    drop(event: DragEvent) {
      if (disabled) return;
      event.preventDefault();
      const root = inputRef.current!;
      const position = positionAt(root, event.clientX, event.clientY, register) ?? live.sentence.text.length;
      const moving = movingRef.current;
      movingRef.current = null;
      const piece = draggedPiece();
      if (moving) {
        if (position >= moving.start && position <= moving.end) return;
        const part = sliceSentence(live.sentence, moving.start, moving.end);
        const rest = spliceSentence(live.sentence, moving, "");
        const to = position > moving.end ? position - (moving.end - moving.start) : position;
        builder.change(
          spliceSentence(rest, { start: to, end: to }, part),
          { start: to, end: to + part.text.length },
          "edit",
        );
        builder.editorRef.current?.focus();
      } else if (piece && event.dataTransfer?.types.includes(DRAG_TYPE)) {
        const at = pieceAt(live.sentence, position)?.kind === "open" ? position : position - 1;
        if (pieceAt(live.sentence, at)?.kind === "open" && builder.fits(piece)) builder.fill(piece);
        else builder.dropAt(piece, position);
      } else insertWords(event.dataTransfer?.getData("text/plain") ?? "", { start: position, end: position });
    },
    pointerdown() {
      pointer.current = true;
    },
    click(event: MouseEvent) {
      const root = inputRef.current!;
      const piece = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>("[data-piece]") : null;
      if (!piece || disabled) return;
      builder.openPiece(positionOf(root, root, [...root.childNodes].indexOf(piece), register));
    },
    focus() {
      // Coming back with the keyboard or by a program, the caret is where it was left, as in any text box.
      if (!pointer.current && inputRef.current) writeSpan(inputRef.current, live.span);
      pointer.current = false;
    },
    blur() {
      composing.current = false;
      pointer.current = false;
    },
    keydown(event: KeyboardEvent) {
      if (event.isComposing || composing.current) return;
      const { key } = event;
      const command = event.ctrlKey || event.metaKey;
      arrow.current = key.startsWith("Arrow") || key === "Home" || key === "End";
      const take = (act: () => void) => {
        event.preventDefault();
        event.stopPropagation();
        act();
      };
      if (command && !event.altKey && key.toLowerCase() === "z") take(event.shiftKey ? builder.redo : builder.undo);
      else if (command && !event.altKey && key.toLowerCase() === "y") take(builder.redo);
      else if (command && /^[biu]$/iu.test(key)) event.preventDefault();
      else if (key === "Enter" && command) take(onSend);
      else if (list && list.choices.length > 0 && !command && !event.altKey && !event.shiftKey) {
        const last = list.choices.length - 1;
        if (key === "ArrowDown") take(() => builder.setActive(builder.active >= last ? 0 : builder.active + 1));
        else if (key === "ArrowUp") take(() => builder.setActive(builder.active <= 0 ? last : builder.active - 1));
        else if (key === "Enter") take(() => builder.choose(list.choices[builder.active]));
        // An untouched gap is left alone by Tab; otherwise Tab takes the choice, as lists like this do.
        else if (key === "Tab" && !list.replaces) take(() => builder.choose(list.choices[builder.active]));
      }
      if (event.defaultPrevented) return;
      if (key === "Escape" && list) take(builder.dismissList);
      else if (key === "Tab" && !command && !event.altKey && builder.stepOpen(event.shiftKey)) event.preventDefault();
    },
  };

  useEffect(() => {
    const root = inputRef.current;
    if (!root) return;
    const names = Object.keys(handlers.current);
    const listen = (event: Event) => handlers.current[event.type]?.(event as never);
    for (const name of names) root.addEventListener(name, listen);
    const cut = (event: Event) => handlers.current.copy?.(event as never);
    root.addEventListener("cut", cut);
    return () => {
      for (const name of names) root.removeEventListener(name, listen);
      root.removeEventListener("cut", cut);
    };
  }, [inputRef]);

  const moved = useRef<() => void>(() => {});
  moved.current = () => {
    const root = inputRef.current;
    if (!root || composing.current || document.activeElement !== root) return;
    // The page may be one step ahead of the sentence, or the sentence of the page; then this is no move.
    if (live.placeCaret || !sameSentence(readDom(root, register), live.sentence)) return;
    const span = readSpan(root, register);
    if (!span) return;
    builder.moved(span);
    if (!arrow.current || span.start !== span.end) return;
    arrow.current = false;
    // Letters are read out by the screen reader; a piece needs its kind and the way to take it out as well.
    const behind = pieceAt(live.sentence, span.start - 1);
    const ahead = pieceAt(live.sentence, span.start);
    const piece = behind ?? ahead;
    if (piece) builder.say(`${lookOf(piece, -1).label}, press ${behind ? "Backspace" : "Delete"} to remove`);
  };
  useEffect(() => {
    const change = () => moved.current();
    document.addEventListener("selectionchange", change);
    return () => document.removeEventListener("selectionchange", change);
  }, []);

  return (
    <div
      id={id}
      ref={inputRef as RefObject<HTMLDivElement>}
      className="sentence-input"
      role="textbox"
      aria-multiline="true"
      aria-label={label}
      aria-describedby={describedBy}
      aria-keyshortcuts="Control+Enter Meta+Enter"
      aria-placeholder={placeholder}
      aria-autocomplete="list"
      aria-controls={list ? listId : undefined}
      aria-activedescendant={list?.choices.length ? `${listId}-${builder.active}` : undefined}
      aria-disabled={disabled}
      contentEditable={disabled ? false : (editable as "true")}
      suppressContentEditableWarning
      tabIndex={disabled ? undefined : 0}
      spellCheck
      autoCapitalize="sentences"
      enterKeyHint="enter"
      data-placeholder={placeholder}
      data-empty={sentence.text === ""}
    />
  );
}

/** The place in the sentence under the pointer. Inside a piece there is none, so there it is the side behind it. */
function positionAt(root: HTMLElement, x: number, y: number, register: Map<string, Piece>): number | null {
  const page = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  const position = page.caretPositionFromPoint?.(x, y);
  const range = position ? null : document.caretRangeFromPoint?.(x, y);
  const node = position?.offsetNode ?? range?.startContainer;
  if (!node || !root.contains(node)) return null;
  const piece = (node instanceof HTMLElement ? node : node.parentElement)?.closest<HTMLElement>("[data-piece]");
  return piece
    ? positionOf(root, root, [...root.childNodes].indexOf(piece) + 1, register)
    : positionOf(root, node, position?.offset ?? range!.startOffset, register);
}

/** Keeps the line being written in sight in an input that scrolls. */
function showCaret(root: HTMLElement): void {
  const selection = document.getSelection();
  if (!selection?.rangeCount || root.scrollHeight <= root.clientHeight) return;
  const range = selection.getRangeAt(0);
  const box = range.getBoundingClientRect?.();
  const own = root.getBoundingClientRect();
  if (!box || (!box.height && !box.top)) root.scrollTop = root.scrollHeight;
  else if (box.bottom > own.bottom) root.scrollTop += box.bottom - own.bottom + 8;
  else if (box.top < own.top) root.scrollTop -= own.top - box.top + 8;
}
