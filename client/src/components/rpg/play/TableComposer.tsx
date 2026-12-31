import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import { IntentRow, useRowHidden } from "./intent/IntentRow";
import { KnownLine } from "./intent/KnownLine";
import { PieceList } from "./intent/PieceList";
import { SentenceInput } from "./intent/SentenceInput";
import { MAX_WORDS, openPieceFrom, WANT_WORDS } from "./intent/sentence";
import { useIntentContext } from "./intent/useIntent";
import type { SentenceBuilder } from "./intent/useSentenceBuilder";
import { callName } from "./playWords";
import "./tableComposer.css";

/** The count matters only to somebody about to run out. */
const COUNT_FROM = 7_500;

/**
 * What the play screen's input needs besides the sentence itself, which it finds in the IntentProvider around it. It
 * sends nothing: the page holds the sentence, so that no refresh, tool or view change can lose it.
 */
export interface TableComposerProps {
  /** Something to tell the player about their draft, said once. */
  notice?: string;
  heroes: readonly { actorId: string; name: string }[];
  heroId: string;
  onHero: (actorId: string) => void;
  onSend: (text: string) => void;
  /** Why nothing can be sent now, in the player's words; null when it can. */
  blocked: ReactNode | null;
  inputRef: RefObject<HTMLElement>;
}

/** The play screen's input: one sentence that grows with the words, with pieces standing in it. */
export function TableComposer(props: TableComposerProps) {
  const intent = useIntentContext();
  return intent && <SentenceComposer {...props} builder={intent.builder} />;
}

function SentenceComposer({
  builder,
  notice,
  heroes,
  heroId,
  onHero,
  onSend,
  blocked,
  inputRef,
}: TableComposerProps & { builder: SentenceBuilder }) {
  const id = useId();
  const [rowHidden, setRowHidden] = useRowHidden();
  const hero = heroes.find((entry) => entry.actorId === heroId);
  const disabled = blocked !== null || !hero;
  const { declaration } = builder.draft;
  const words = declaration.trim();
  const sendable = !disabled && words.length > 0 && words.length <= MAX_WORDS;
  /** The sentence that was sent while something in it was still open. */
  const [asked, setAsked] = useState<string | null>(null);
  const open = openPieceFrom(builder.sentence, 0);

  // Sending disables the field, which drops the focus. Give it back, but do not raise a phone's keyboard for it.
  const sentRef = useRef(false);
  useEffect(() => {
    if (disabled || !sentRef.current) return;
    sentRef.current = false;
    if (document.activeElement === document.body && window.matchMedia?.("(pointer: fine)").matches)
      inputRef.current?.focus({ preventScroll: true });
  }, [disabled, inputRef]);

  function send() {
    if (!sendable) return;
    if (open) {
      setAsked(declaration);
      builder.openPiece(open.at);
      return;
    }
    sentRef.current = true;
    onSend(words);
  }

  return (
    <form
      className="adventure-composer table-composer"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        send();
      }}
    >
      {(heroes.length > 1 || (heroes.length === 1 && !hero)) && (
        <label className="table-composer-hero">
          <span>Playing as</span>
          <select
            aria-label="Acting character"
            value={hero ? heroId : ""}
            disabled={blocked !== null}
            onChange={(event) => onHero(event.target.value)}
          >
            {!hero && <option value="">Choose a hero</option>}
            {heroes.map((entry) => (
              <option key={entry.actorId} value={entry.actorId}>
                {entry.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="table-composer-box" data-empty={words === ""}>
        <SentenceInput
          id={`${id}-words`}
          builder={builder}
          inputRef={inputRef}
          disabled={disabled}
          label="What do you do?"
          describedBy={`${id}-help`}
          placeholder={hero ? `What does ${callName(hero.name)} do?` : ""}
          listId={`${id}-list`}
          onSend={send}
        />
        <button
          type="button"
          className="table-composer-add"
          aria-label="Add a person or a thing"
          title="Add a person or a thing"
          aria-haspopup="listbox"
          disabled={disabled}
          // Keeps the caret, and with it a phone's keyboard, where it is.
          onMouseDown={(event) => event.preventDefault()}
          onClick={builder.openAll}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
        <button className="primary" type="submit" aria-label="Send action" disabled={!sendable}>
          Send
        </button>
      </div>
      {builder.list && !disabled && (
        <PieceList id={`${id}-list`} builder={builder} inputRef={inputRef}>
          {rowHidden && builder.list.source === "+" && (
            <button type="button" onClick={() => setRowHidden(false)}>
              Show the ways to begin again
            </button>
          )}
        </PieceList>
      )}
      {open && asked === declaration ? (
        <p className="known-line" data-tone="warn" role="alert">
          {open.piece.want === "trick" ? "Say how" : `Say ${open.piece.want === "magic" ? "which" : "who or what"}`}{" "}
          first, where it says “{WANT_WORDS[open.piece.want]}”, or leave the gap out.
        </p>
      ) : (
        <KnownLine builder={builder} disabled={disabled} />
      )}
      <p id={`${id}-help`} className={words.length >= COUNT_FROM ? "table-composer-note" : "sr-only"}>
        {words.length >= COUNT_FROM
          ? `${words.length.toLocaleString()} of ${MAX_WORDS.toLocaleString()} characters`
          : (blocked ?? "Type @ for people and places, / for what your hero has.")}
      </p>
      {!rowHidden && <IntentRow builder={builder} disabled={disabled} onHide={() => setRowHidden(true)} />}
      {notice && <p className="table-composer-note">{notice}</p>}
      <p role="status" className="sr-only">
        {[notice, builder.said].filter(Boolean).join(" ")}
      </p>
    </form>
  );
}
