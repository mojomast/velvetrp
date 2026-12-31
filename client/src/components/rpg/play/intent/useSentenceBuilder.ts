import { useMemo, useRef, useState } from "react";
import { sheetReferenceKey, type PlaySheet, type SheetContextEntry, type TableView } from "@velvet/contracts";
import {
  cleanWords,
  EMPTY_SENTENCE,
  entriesOf,
  HOLE,
  insertSpaced,
  insertStart,
  joinSentences,
  MAX_WORDS,
  openPieceFrom,
  pieceAt,
  pieceSentence,
  placedPieces,
  plainSentence,
  removePieceAt,
  sameSentence,
  sliceSentence,
  spliceSentence,
  wordsOf,
  type FilledPiece,
  type Piece,
  type Sentence,
  type Span,
} from "./sentence";
import { startFor, startForRow, type IntentId, type RowAct, type Start, type StartFacts } from "./sentenceStarts";
import {
  choicesFor,
  fitsWant,
  kindOfReference,
  kindWords,
  pickIndex,
  resolveTarget,
  staleReason,
  storyNames,
  type Choice,
  type IntentTarget,
  type ListSource,
  type Pickable,
  type StoryName,
} from "./pickables";
import { useSentenceDraft } from "./useSentenceDraft";

/** The list above the input: what it offers, and which part of the sentence a choice takes the place of. */
export interface OpenList {
  source: ListSource;
  span: Span;
  query: string;
  choices: Choice[];
  /** Set when the list belongs to a piece that is there already, which can be taken out from here. */
  replaces: Piece | null;
}
export interface EditorHandle {
  focus: () => void;
  hasFocus: () => boolean;
}
type ChangeKind = "type" | "delete" | "edit";
interface Snapshot {
  sentence: Sentence;
  span: Span;
}

const MOST_UNDO = 200;
const PAUSE_MS = 1_200;
const LONGEST_QUERY = 40;
/** "@" for people and places, "/" for what is one's own; only where a word could begin. */
const TRIGGER = /(?:^|[\s("'“‘\uFFFC])([@/])([^@/\n\uFFFC]{0,40})$/u;

const caretAt = (position: number): Span => ({ start: position, end: position });
const finePointer = () => typeof window.matchMedia !== "function" || !window.matchMedia("(pointer: coarse)").matches;
const toFilled = ({ kind, name, entry }: Pickable): FilledPiece => ({ kind, name, entry });

export type SentenceBuilder = ReturnType<typeof useSentenceBuilder>;

/**
 * Everything that can happen to the sentence. The page holds it, so that no tool, refresh or change of view loses a
 * word; the input, the lists, the menus and the story reach it through IntentProvider.
 */
export function useSentenceBuilder({
  campaignId,
  sessionId,
  actorId,
  sheet,
  view,
}: {
  campaignId: string;
  sessionId: string;
  actorId: string;
  sheet: PlaySheet | null;
  view: TableView | null;
}) {
  const draft = useSentenceDraft(campaignId, sessionId, actorId);
  const index = useMemo(() => pickIndex({ sheet, view }), [sheet, view]);

  const seenNames = useRef({ scope: "", names: new Map<string, StoryName>() }).current;
  if (seenNames.scope !== draft.scope) Object.assign(seenNames, { scope: draft.scope, names: new Map() });
  const names = useMemo(() => storyNames(index, seenNames.names), [index, seenNames, draft.scope]);

  // What several things in one moment have to agree on; the state beside it only draws the screen again.
  const live = useRef({
    scope: "",
    sentence: EMPTY_SENTENCE,
    span: caretAt(0),
    past: [] as Snapshot[],
    future: [] as Snapshot[],
    lastKind: "edit" as ChangeKind,
    lastAt: 0,
    /** The list was opened on purpose, on a piece or with the button, not by "@" or "/". */
    anchor: null as { source: ListSource; from: number } | null,
    /** Where the player waved a list away; it stays away while they write on there. */
    dismissed: null as number | null,
    /** A space that was put in for the player and gives way to a full stop. */
    ownSpace: null as number | null,
    /** The page has to follow with its own caret. */
    placeCaret: false,
    saidAt: 0,
  }).current;
  if (live.scope !== draft.scope) {
    Object.assign(live, {
      scope: draft.scope,
      span: caretAt(draft.sentence.text.length),
      past: [],
      future: [],
      anchor: null,
      dismissed: null,
      ownSpace: null,
    });
  }
  live.sentence = draft.sentence;

  const editorRef = useRef<EditorHandle | null>(null);
  const enabledRef = useRef(false);
  const [shown, setShown] = useState<{ scope: string; list: OpenList } | null>(null);
  const [active, setActive] = useState(0);
  const [said, setSaidNow] = useState("");
  /** What belongs to one moment is said in one breath. */
  const setSaid = (words: string) => {
    const now = Date.now();
    const goesOn = now - live.saidAt < 80;
    live.saidAt = now;
    setSaidNow((before) => (goesOn && before && before !== words ? `${before} ${words}` : words));
  };
  const [, redraw] = useState(0);
  const list = shown?.scope === draft.scope ? shown.list : null;

  function showList(next: OpenList | null, keepActive = false) {
    setShown(next && { scope: draft.scope, list: next });
    if (!keepActive) setActive(0);
    if (next && (!list || list.span.start !== next.span.start || list.choices.length !== next.choices.length))
      setSaid(
        next.choices.length
          ? `${next.choices.length} ${next.choices.length === 1 ? "choice" : "choices"}. Use the arrow keys.`
          : "Nothing fits.",
      );
  }
  function closeList() {
    live.anchor = null;
    setShown(null);
  }
  /** The list that belongs to what stands before the caret. */
  function listAt(sentence: Sentence, caret: number): OpenList | null {
    if (live.anchor) {
      const { source, from } = live.anchor;
      const piece = pieceAt(sentence, from);
      if (piece && source !== "+") {
        if (caret < from || caret > from + 1) return null;
        const choices = choicesFor(index, source).filter(
          (choice) => piece.kind === "open" || !("target" in choice) || choice.label !== piece.name,
        );
        return { source, span: { start: from, end: from + 1 }, query: "", choices, replaces: piece };
      }
      const query = caret >= from ? sentence.text.slice(from, caret) : "\n";
      if (query.length > LONGEST_QUERY || /[\n\uFFFC]/u.test(query)) return null;
      const choices = choicesFor(index, source, query);
      return choices.length || !query
        ? { source, span: { start: from, end: caret }, query, choices, replaces: null }
        : null;
    }
    const trigger = TRIGGER.exec(sentence.text.slice(0, caret));
    if (!trigger) {
      live.dismissed = null;
      return null;
    }
    const [, source, query = ""] = trigger;
    const from = caret - query.length - 1;
    if (live.dismissed === from || /^\s/u.test(query)) return null;
    const choices = choicesFor(index, source as "@" | "/", query);
    return choices.length
      ? { source: source as "@" | "/", span: { start: from, end: caret }, query, choices, replaces: null }
      : null;
  }
  function relist(sentence: Sentence, caret: number) {
    const next = listAt(sentence, caret);
    if (!next) live.anchor = null;
    if (next || list) showList(next);
  }

  function put(sentence: Sentence, span: Span, placeCaret: boolean) {
    live.sentence = sentence;
    live.span = span;
    live.placeCaret ||= placeCaret;
    draft.setSentence(sentence);
    redraw((value) => value + 1);
  }
  /** Returns false when there would be too many words, and changes nothing. */
  function change(sentence: Sentence, span: Span, kind: ChangeKind, placeCaret = true): boolean {
    if (sameSentence(sentence, live.sentence)) {
      live.span = span;
      return true;
    }
    const length = wordsOf(sentence).length;
    if (length > MAX_WORDS && length > wordsOf(live.sentence).length) {
      live.placeCaret = true;
      redraw((value) => value + 1);
      return false;
    }
    const now = Date.now();
    // Undo goes back by a word or a pause, not by a letter.
    const goesOn =
      kind !== "edit" &&
      kind === live.lastKind &&
      now - live.lastAt < PAUSE_MS &&
      live.past.length > 0 &&
      !(kind === "type" && /\s$/u.test(live.sentence.text.slice(0, live.span.start)));
    if (!goesOn) live.past = [...live.past.slice(1 - MOST_UNDO), { sentence: live.sentence, span: live.span }];
    live.future = [];
    live.lastKind = kind;
    live.lastAt = now;
    live.ownSpace = null;
    put(sentence, span, placeCaret);
    return true;
  }
  function travel(from: Snapshot[], to: Snapshot[]): boolean {
    const snapshot = from.pop();
    if (!snapshot) return false;
    to.push({ sentence: live.sentence, span: live.span });
    live.lastKind = "edit";
    closeList();
    put(snapshot.sentence, snapshot.span, true);
    return true;
  }

  /** On a phone the keyboard would cover the list, so there the input is only marked, not focused. */
  function goToInput() {
    if (finePointer() || editorRef.current?.hasFocus()) editorRef.current?.focus();
  }
  function openPiece(at: number) {
    const piece = pieceAt(live.sentence, at);
    if (!piece) return;
    const source: ListSource =
      piece.kind === "open"
        ? piece.want
        : fitsWant(piece.kind, "thing")
          ? "thing"
          : fitsWant(piece.kind, "magic")
            ? "magic"
            : piece.kind === "person" || piece.kind === "place"
              ? "@"
              : "/";
    live.span = { start: at, end: at + 1 };
    live.placeCaret = true;
    live.anchor = { source, from: at };
    showList(listAt(live.sentence, at));
    redraw((value) => value + 1);
    goToInput();
  }
  /** On to what is still open after this; without any, to where the player goes on writing. */
  function goOn(caret: number) {
    const next = openPieceFrom(live.sentence, caret);
    if (next) return openPiece(next.at);
    const { text } = live.sentence;
    const quote = text.indexOf('""', caret);
    if (quote >= 0) live.span = caretAt(quote + 1);
    else if (caret < text.length) {
      const glued = text.endsWith(HOLE);
      live.span = caretAt(text.length);
      if (glued) {
        put(joinSentences(live.sentence, " "), caretAt(text.length + 1), true);
        live.ownSpace = text.length + 1;
      }
    }
    live.placeCaret = true;
    redraw((value) => value + 1);
    closeList();
    goToInput();
  }
  function putStart({ sentence: start, caret }: Start) {
    const at = live.span.end;
    // Never into the middle of a word.
    const rest = /^[\p{L}\p{N}'’]*/u.exec(live.sentence.text.slice(at))![0];
    const inWord = /[\p{L}\p{N}]$/u.test(live.sentence.text.slice(0, at));
    const span = caretAt(at + (inWord ? rest.length : 0));
    const placed = insertStart(live.sentence, span, start);
    // What was joined on may have lost its "I".
    const goTo = placed.end - (start.text.length - caret);
    if (!change(placed.sentence, caretAt(goTo), "edit")) return;
    const open = openPieceFrom(sliceSentence(placed.sentence, 0, placed.end), placed.from);
    setSaid(`Written: ${wordsOf(sliceSentence(placed.sentence, placed.from, placed.end)).trim()}`);
    if (open && open.at >= placed.from) openPiece(open.at);
    else {
      closeList();
      goToInput();
    }
  }
  function putPiece(target: Pickable, span: Span = live.span, lead = "") {
    const placed = insertSpaced(live.sentence, span, joinSentences(lead, pieceSentence(toFilled(target))));
    const own = pieceAt(placed.sentence, placed.caret - 1) ? placed.caret : placed.caret - 1;
    const next = withoutAim(placed.sentence, own, target);
    const caret = Math.min(placed.caret, next.text.length);
    if (!change(next, caretAt(caret), "edit")) return;
    live.ownSpace = caret === next.text.length && next.text.endsWith(" ") ? caret : null;
    setSaid(`${target.name}, ${kindWords(target.kind)}, added.`);
    closeList();
    goToInput();
  }
  /** A spell that reaches nobody is not aimed at somebody, so the gap behind it closes. */
  function withoutAim(sentence: Sentence, after: number, { entry }: Pickable): Sentence {
    const spell = entry && index.sheet?.magic?.spells.find(({ pick }) => sameEntry(pick, entry));
    const aim = spell?.rangeFeet === 0 ? /^ (?:at|on) \uFFFC/u.exec(sentence.text.slice(after)) : null;
    if (!aim || pieceAt(sentence, after + aim[0].length - 1)?.kind !== "open") return sentence;
    return spliceSentence(sentence, { start: after, end: after + aim[0].length }, "");
  }
  /** Puts something where a piece is open or replaced. */
  function fillAt(at: number, choice: Choice) {
    const insert = "words" in choice ? plainSentence(choice.words) : pieceSentence(toFilled(choice.target));
    let next = spliceSentence(live.sentence, { start: at, end: at + 1 }, insert);
    const after = at + insert.text.length;
    if ("target" in choice) next = withoutAim(next, after, choice.target);
    let caret = after;
    let ownSpace: number | null = null;
    if (after === next.text.length) {
      next = joinSentences(next, " ");
      ownSpace = caret = after + 1;
    }
    if (!change(next, caretAt(caret), "edit")) return;
    live.ownSpace = ownSpace;
    setSaid(`${choice.label}${"target" in choice ? `, ${kindWords(choice.target.kind)}` : ""}.`);
    live.anchor = null;
    goOn(caret);
  }
  function choose(choice: Choice | undefined) {
    if (!list || !choice) return;
    const { span, replaces } = list;
    if (replaces) {
      fillAt(span.start, choice);
      return;
    }
    if ("words" in choice) {
      change(spliceSentence(live.sentence, span, choice.words), caretAt(span.start + choice.words.length), "edit");
      goOn(span.start + choice.words.length);
      return;
    }
    putPiece(choice.target, span);
    goOn(live.span.end);
  }

  const facts = (): StartFacts => {
    const people = index.people;
    const hostile = people.filter((person) => person.hostile);
    const inHand = index.own.find(
      (item) => item.kind === "weapon" && item.can.includes("attack") && /in hand/u.test(item.detail),
    );
    return {
      armed: index.own.some(({ kind }) => kind === "weapon"),
      company: people.length > 0,
      known: {
        ...(hostile.length === 1 ? { foe: toFilled(hostile[0]!) } : {}),
        ...(inHand ? { weapon: toFilled(inHand) } : {}),
      },
    };
  };
  const pieceThatFits = (target: Pickable) => {
    const wanted = openPieceFrom(live.sentence, live.span.start, (want) => fitsWant(target.kind, want));
    return wanted?.at ?? null;
  };

  return {
    scope: draft.scope,
    actorId,
    index,
    /** Names that can be pressed in the story. */
    names,
    sentence: draft.sentence,
    live,
    editorRef,
    enabledRef,
    list,
    active,
    setActive,
    said,
    say: setSaid,

    change,
    relist,
    undo: () => travel(live.past, live.future),
    redo: () => travel(live.future, live.past),
    replaceSpan(insert: Sentence | string, span: Span = live.span, kind: ChangeKind = "edit") {
      const words = typeof insert === "string" ? plainSentence(insert) : insert;
      const next = spliceSentence(live.sentence, span, words);
      const caret = span.start + words.text.length;
      if (change(next, caretAt(caret), kind)) relist(next, caret);
    },
    removePiece(at: number) {
      const piece = pieceAt(live.sentence, at);
      const removed = removePieceAt(live.sentence, at);
      if (!piece || !change(removed.sentence, caretAt(removed.caret), "edit")) return;
      closeList();
      setSaid(`${piece.kind === "open" ? "Gap" : piece.name} removed.`);
      goToInput();
    },
    /** The caret was moved by the player. */
    moved(span: Span) {
      if (span.start === live.span.start && span.end === live.span.end) return;
      live.span = span;
      live.ownSpace = null;
      if (list && (span.end < list.span.start || span.end > list.span.end)) closeList();
    },
    dismissList() {
      if (list && !live.anchor) live.dismissed = list.span.start;
      closeList();
    },
    choose,
    openPiece,
    /** To the next piece that is still open, or the one before. False when there is none, so that Tab leaves the input. */
    stepOpen(backwards: boolean): boolean {
      const open = placedPieces(live.sentence).filter(({ piece }) => piece.kind === "open");
      const next = backwards
        ? open.filter(({ at }) => at < live.span.start).at(-1)
        : open.find(({ at }) => at >= live.span.end);
      if (!next) {
        closeList();
        return false;
      }
      openPiece(next.at);
      return true;
    },
    /** Opens the list of everything where the caret is. */
    openAll() {
      const { sentence, span } = live;
      const glued = /[^\s("'“‘]$/u.test(sentence.text.slice(0, span.end));
      if (glued) change(spliceSentence(sentence, caretAt(span.end), " "), caretAt(span.end + 1), "edit");
      live.span = caretAt(live.span.end);
      live.anchor = { source: "+", from: live.span.end };
      showList(listAt(live.sentence, live.span.end));
      goToInput();
    },

    /** Whether pressing this now would fill what is open in the sentence. */
    fits: (target: Pickable) => enabledRef.current && pieceThatFits(target) !== null,
    fill(target: Pickable): boolean {
      const at = enabledRef.current ? pieceThatFits(target) : null;
      if (at === null) return false;
      fillAt(at, { id: "", label: target.name, detail: target.detail, group: "", target });
      return true;
    },
    write(target: Pickable, intent: IntentId) {
      if (!enabledRef.current) return;
      const piece = toFilled(target);
      const words = live.sentence.text.slice(0, live.span.end).trim();
      const how = target.kind === "skill" || target.kind === "ability";
      if (intent === "mention" || (how && intent === "use" && words)) {
        putPiece(target, caretAt(live.span.end), intent === "use" && !/\bwith$/iu.test(words) ? "with " : "");
        return;
      }
      const weapon = index.sheet?.weapons.find(({ pick }) => sameEntry(pick, target.entry));
      const spell = index.sheet?.magic?.spells.find(({ pick }) => sameEntry(pick, target.entry));
      const start = startFor(piece, intent, {
        ...facts(),
        shoots: weapon?.reachFeet === null,
        aimed: Boolean(spell && spell.rangeFeet > 0 && index.people.length),
      });
      if (start) putStart(start);
      else putPiece(target, caretAt(live.span.end));
    },
    writeAct(act: RowAct) {
      if (enabledRef.current) putStart(startForRow(act, facts()));
    },
    /** Something dropped on the input, at that place of the sentence. */
    dropAt(target: Pickable, position: number) {
      if (enabledRef.current) putPiece(target, caretAt(position));
    },
    resolve: (target: IntentTarget) => resolveTarget(target, index),
    stale: (piece: Piece) => (piece.kind === "open" ? null : staleReason(piece, index)),

    /** The last sentence sent, while each of its pieces is still true. */
    again:
      draft.last &&
      draft.last.pieces.length > 0 &&
      draft.last.pieces.every((piece) => piece.kind !== "open" && staleReason(piece, index) === null)
        ? draft.last
        : null,
    writeAgain() {
      if (!enabledRef.current || !draft.last) return;
      putStart({ sentence: draft.last, caret: draft.last.text.length });
    },
    rememberSent: () => draft.setLast(live.sentence),

    /** The same five parts the older inputs work with, so that the page needs one path for both. */
    draft: {
      declaration: wordsOf(draft.sentence),
      /** What is gone is still in the words, but no longer goes with them. */
      sheetContext: entriesOf(draft.sentence).filter(
        (entry) => staleReason({ kind: kindOfReference(entry.reference), name: entry.label, entry }, index) === null,
      ),
      setDeclaration(value: string | ((current: string) => string)) {
        const current = wordsOf(live.sentence);
        const words = cleanWords(typeof value === "function" ? value(current) : value);
        const added = current && words.startsWith(current) ? words.slice(current.length) : null;
        const next = added === null ? plainSentence(words) : joinSentences(live.sentence, added);
        change(next, caretAt(next.text.length), "edit");
        closeList();
      },
      setSheetContext(value: SheetContextEntry[] | ((current: SheetContextEntry[]) => SheetContextEntry[])) {
        const current = entriesOf(live.sentence);
        const next = typeof value === "function" ? value(current) : value;
        const kept = new Set(next.map((entry) => sheetReferenceKey(entry.reference)));
        const known = new Set(current.map((entry) => sheetReferenceKey(entry.reference)));
        let sentence = live.sentence;
        for (const { at, piece } of placedPieces(sentence).reverse())
          if (piece.kind !== "open" && piece.entry) {
            const key = sheetReferenceKey(piece.entry.reference);
            if (known.has(key) && !kept.has(key)) sentence = removePieceAt(sentence, at).sentence;
          }
        const added = next.filter((entry) => !known.has(sheetReferenceKey(entry.reference)));
        for (const entry of added)
          sentence = insertSpaced(
            sentence,
            caretAt(sentence.text.length),
            pieceSentence({
              kind: index.byKey.get(sheetReferenceKey(entry.reference))?.kind ?? kindOfReference(entry.reference),
              name: entry.label,
              entry,
            }),
          ).sentence;
        change(sentence, caretAt(sentence.text.length), "edit");
      },
      clearDraft() {
        if (live.sentence.text) put(EMPTY_SENTENCE, caretAt(0), true);
        live.past = [];
        live.future = [];
        closeList();
      },
    },
  };
}

const sameEntry = (one: SheetContextEntry, other: SheetContextEntry | null) =>
  other !== null && sheetReferenceKey(one.reference) === sheetReferenceKey(other.reference);
