import {
  MAX_SHEET_REFERENCES,
  sheetContextEntrySchema,
  sheetReferenceKey,
  type SheetContextEntry,
  type SheetReference,
} from "@velvet/contracts";

/**
 * The sentence a player writes: words with pieces standing in them. A piece takes the place of one character in
 * `text`, so that moving, deleting, copying and undoing a piece are the same as for a letter. Everything here is plain
 * data and pure functions; SentenceInput.tsx puts it on the screen.
 */
export const HOLE = "\uFFFC";

/** What an open piece still asks for, and which list it opens. */
export const WANTS = ["person", "foe", "friend", "thing", "weapon", "magic", "trick", "place", "any"] as const;
export type Want = (typeof WANTS)[number];
export const PIECE_KINDS = [
  "person",
  "place",
  "weapon",
  "thing",
  "magic",
  "feature",
  "skill",
  "ability",
  "resource",
  "trouble",
  "money",
  "aim",
  "tie",
  "other",
] as const;
export type PieceKind = (typeof PIECE_KINDS)[number];

export interface FilledPiece {
  kind: PieceKind;
  /** The words that are sent in its place. */
  name: string;
  /** What goes with the words. Null for a place, which only the words name. */
  entry: SheetContextEntry | null;
}
export interface OpenPiece {
  kind: "open";
  want: Want;
}
export type Piece = FilledPiece | OpenPiece;
export interface Sentence {
  readonly text: string;
  /** One for each HOLE in the text, in the same order. */
  readonly pieces: readonly Piece[];
}
export interface Span {
  start: number;
  end: number;
}

export const MAX_WORDS = 8_000;
export const EMPTY_SENTENCE: Sentence = { text: "", pieces: [] };

/** What an open piece is called on the screen and to a screen reader. */
export const WANT_WORDS: Record<Want, string> = {
  person: "someone",
  foe: "someone",
  friend: "a friend",
  thing: "something",
  weapon: "a weapon",
  magic: "a spell or gift",
  trick: "trick",
  place: "somewhere",
  any: "someone or something",
};

const holesBefore = (text: string, position: number): number => {
  let count = 0;
  for (let index = text.indexOf(HOLE); index >= 0 && index < position; index = text.indexOf(HOLE, index + 1))
    count += 1;
  return count;
};

/** Words typed or pasted by a person; a stray placeholder in them would point at no piece. */
export const cleanWords = (words: string): string =>
  words
    .replace(/\r\n?/gu, "\n")
    .replaceAll(HOLE, "")
    .replace(/[\u200B\uFEFF]/gu, "");
export const plainSentence = (words: string): Sentence => ({ text: cleanWords(words), pieces: [] });
export const pieceSentence = (piece: Piece): Sentence => ({ text: HOLE, pieces: [piece] });

export function joinSentences(...parts: readonly (Sentence | string)[]): Sentence {
  const all = parts.map((part) => (typeof part === "string" ? plainSentence(part) : part));
  return { text: all.map(({ text }) => text).join(""), pieces: all.flatMap(({ pieces }) => pieces) };
}

export const sliceSentence = ({ text, pieces }: Sentence, start: number, end = text.length): Sentence => ({
  text: text.slice(start, end),
  pieces: pieces.slice(holesBefore(text, start), holesBefore(text, end)),
});

export const spliceSentence = (sentence: Sentence, { start, end }: Span, insert: Sentence | string): Sentence =>
  joinSentences(sliceSentence(sentence, 0, start), insert, sliceSentence(sentence, end));

export const pieceAt = ({ text, pieces }: Sentence, position: number): Piece | null =>
  text[position] === HOLE ? (pieces[holesBefore(text, position)] ?? null) : null;

/** Every piece with the place it stands at. */
export function placedPieces({ text, pieces }: Sentence): { at: number; piece: Piece }[] {
  const placed: { at: number; piece: Piece }[] = [];
  for (let at = text.indexOf(HOLE); at >= 0; at = text.indexOf(HOLE, at + 1)) {
    const piece = pieces[placed.length];
    if (piece) placed.push({ at, piece });
  }
  return placed;
}

/** The sentence as it is sent and copied: every piece by its name. */
export function wordsOf({ text, pieces }: Sentence): string {
  let next = 0;
  return text.replaceAll(HOLE, () => {
    const piece = pieces[next++];
    return !piece ? "" : piece.kind === "open" ? WANT_WORDS[piece.want] : piece.name;
  });
}

const sameReference = (one: SheetReference, other: SheetReference) =>
  sheetReferenceKey(one) === sheetReferenceKey(other);
export const samePiece = (one: Piece, other: Piece): boolean =>
  one.kind === "open" || other.kind === "open"
    ? one.kind === other.kind && (one as OpenPiece).want === (other as OpenPiece).want
    : one.kind === other.kind &&
      one.name === other.name &&
      (one.entry && other.entry
        ? sameReference(one.entry.reference, other.entry.reference)
        : one.entry === other.entry);
export const sameSentence = (one: Sentence, other: Sentence): boolean =>
  one === other ||
  (one.text === other.text &&
    one.pieces.length === other.pieces.length &&
    one.pieces.every((piece, index) => samePiece(piece, other.pieces[index]!)));

/** What goes with the words, each once, in the order of the sentence. The server takes no more than sixteen. */
export function entriesOf({ pieces }: Sentence): SheetContextEntry[] {
  const entries = new Map<string, SheetContextEntry>();
  for (const piece of pieces) {
    if (piece.kind === "open" || !piece.entry) continue;
    const key = sheetReferenceKey(piece.entry.reference);
    if (!entries.has(key) && entries.size < MAX_SHEET_REFERENCES) entries.set(key, piece.entry);
  }
  return [...entries.values()];
}

/** Words and spaces around a piece that is put in: never glued to a word, never two spaces. */
export function insertSpaced(sentence: Sentence, span: Span, insert: Sentence): { sentence: Sentence; caret: number } {
  const before = sentence.text.slice(0, span.start);
  const after = sentence.text.slice(span.end);
  const lead = before && !/[\s([{"'“‘/-]$/u.test(before) ? " " : "";
  const trail = after ? (/^[\s.,;:!?)\]}"'”’]/u.test(after) ? "" : " ") : " ";
  const next = spliceSentence(sentence, span, joinSentences(lead, insert, trail));
  // One space is there already, so step over it: the next word can follow at once.
  const step = trail || /^ /u.test(after) ? 1 : 0;
  return { sentence: next, caret: span.start + lead.length + insert.text.length + step };
}

/** Removes a piece together with the space it would leave doubled. */
export function removePieceAt(sentence: Sentence, at: number): { sentence: Sentence; caret: number } {
  const { text } = sentence;
  const doubled = (at === 0 || /\s/u.test(text[at - 1]!)) && text[at + 1] === " ";
  return { sentence: spliceSentence(sentence, { start: at, end: at + (doubled ? 2 : 1) }, ""), caret: at };
}

const CONJUNCTION = /(?:^|\s)(?:and|then|but|or|while)\s*$/iu;
/**
 * Adds a beginning in the hero's words where the caret is, without touching what stands there. "I step up to him" and
 * "I swing my axe" become one sentence; after a full stop it is a sentence of its own.
 */
export function insertStart(
  sentence: Sentence,
  span: Span,
  start: Sentence,
): { sentence: Sentence; from: number; end: number } {
  const before = sentence.text.slice(0, span.start);
  const kept = before.trimEnd();
  const after = sentence.text.slice(span.end);
  const verb = /^I\s+/u.exec(start.text);
  const follows = verb ? sliceSentence(start, verb[0].length) : start;
  let lead = "";
  let insert = start;
  if (kept) {
    const gap = before === kept ? " " : "";
    if (/[.!?…]["'”’)]*$/u.test(kept) || /["”]$/u.test(kept) || before.endsWith("\n")) lead = gap;
    else if (CONJUNCTION.test(kept) && verb) {
      lead = gap;
      insert = follows;
    } else if (verb) {
      lead = `${gap}${/[,;:]$/u.test(kept) ? "then" : "and"} `;
      insert = follows;
    } else lead = gap;
  }
  const trail = after && !/^[\s.,;:!?)]/u.test(after) && !/\s$/u.test(insert.text) ? " " : "";
  const from = span.start + lead.length;
  return {
    sentence: spliceSentence(sentence, span, joinSentences(lead, insert, trail)),
    from,
    end: from + insert.text.length,
  };
}

/** The first open piece at or after a position, and failing that the first one of all. */
export function openPieceFrom(sentence: Sentence, position: number, fits: (want: Want) => boolean = () => true) {
  const open = placedPieces(sentence).filter(
    (placed): placed is { at: number; piece: OpenPiece } => placed.piece.kind === "open" && fits(placed.piece.want),
  );
  return open.find(({ at }) => at >= position) ?? open[0] ?? null;
}

// Drafts

const isPiece = (value: unknown): value is Piece => {
  if (!value || typeof value !== "object") return false;
  const piece = value as Record<string, unknown>;
  if (piece.kind === "open") return WANTS.some((want) => want === piece.want);
  return (
    PIECE_KINDS.some((kind) => kind === piece.kind) &&
    typeof piece.name === "string" &&
    piece.name.length > 0 &&
    (piece.entry === null || sheetContextEntrySchema.safeParse(piece.entry).success)
  );
};
/** A stored sentence, or null when it is not one. */
export function readSentence(value: unknown): Sentence | null {
  if (!value || typeof value !== "object") return null;
  const { text, pieces } = value as Record<string, unknown>;
  if (typeof text !== "string" || text.length > MAX_WORDS || !Array.isArray(pieces)) return null;
  return pieces.every(isPiece) && holesBefore(text, text.length) === pieces.length ? { text, pieces } : null;
}

const isWordChar = (char: string | undefined) => Boolean(char && /[\p{L}\p{N}]/u.test(char));
/** Where a name stands in the words by itself, not as a part of a longer word. */
export function findName(words: string, name: string, from = 0): number {
  const inWords = words.toLowerCase();
  const wanted = name.toLowerCase();
  if (!wanted) return -1;
  for (let at = inWords.indexOf(wanted, from); at >= 0; at = inWords.indexOf(wanted, at + 1))
    if (!isWordChar(inWords[at - 1]) && !isWordChar(inWords[at + wanted.length])) return at;
  return -1;
}

/** Things kept beside the words, as drafts were before: where the words name one it becomes that word, else it is added. */
export function withEntries(
  sentence: Sentence,
  entries: readonly SheetContextEntry[],
  kindOf: (reference: SheetReference) => PieceKind,
): Sentence {
  return entries.reduce((current, entry) => {
    const piece: FilledPiece = { kind: kindOf(entry.reference), name: entry.label, entry };
    const at = findName(current.text, entry.label);
    return at >= 0
      ? spliceSentence(current, { start: at, end: at + entry.label.length }, pieceSentence(piece))
      : insertSpaced(current, { start: current.text.length, end: current.text.length }, pieceSentence(piece)).sentence;
  }, sentence);
}
