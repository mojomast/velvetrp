import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { sheetReferenceKey, type SheetContextEntry } from "@velvet/contracts";
import { callName } from "./playWords";
import "./tableComposer.css";

const MAX_WORDS = 8_000;
/** The count matters only to somebody about to run out. */
const COUNT_FROM = 7_500;

/**
 * Everything the play screen's input needs, and all it knows. It reads and sends nothing itself: the page owns the
 * draft, so that no refresh, tool or view change can lose it.
 */
export interface TableComposerProps {
  text: string;
  onText: (text: string) => void;
  /** Things from the character sheet that go with the words. */
  references: readonly SheetContextEntry[];
  onAddReference?: () => void;
  onRemoveReference: (key: string) => void;
  onClearReferences: () => void;
  /** What just happened to the references, said once. */
  referenceNotice?: string;
  heroes: readonly { actorId: string; name: string }[];
  heroId: string;
  onHero: (actorId: string) => void;
  onSend: (text: string) => void;
  /** Why nothing can be sent now, in the player's words; null when it can. */
  blocked: ReactNode | null;
  inputRef: RefObject<HTMLTextAreaElement>;
}

/** The play screen's input: one line that grows with the words. */
export function TableComposer({
  text,
  onText,
  references,
  onAddReference,
  onRemoveReference,
  onClearReferences,
  referenceNotice,
  heroes,
  heroId,
  onHero,
  onSend,
  blocked,
  inputRef,
}: TableComposerProps) {
  const id = useId();
  const hero = heroes.find((entry) => entry.actorId === heroId);
  const disabled = blocked !== null || !hero;
  const words = text.trim();
  const sendable = !disabled && words.length > 0 && words.length <= MAX_WORDS;

  // As tall as the words, up to the six lines the stylesheet allows.
  useLayoutEffect(() => {
    const fit = () => {
      const input = inputRef.current;
      if (!input) return;
      input.style.height = "auto";
      input.style.height = `${input.scrollHeight}px`;
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [text, inputRef]);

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
      {references.length > 0 && (
        <div className="table-composer-things">
          <ul aria-label="Selected character references">
            {references.map((entry) => (
              <li key={sheetReferenceKey(entry.reference)}>
                <span title={entry.value}>{entry.label}</span>
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={`Remove ${entry.label} reference`}
                  onClick={() => {
                    onRemoveReference(sheetReferenceKey(entry.reference));
                    inputRef.current?.focus();
                  }}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="m7 7 10 10M17 7 7 17" />
                  </svg>
                </button>
              </li>
            ))}
          </ul>
          {references.length > 1 && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                onClearReferences();
                inputRef.current?.focus();
              }}
            >
              Remove all
            </button>
          )}
        </div>
      )}
      <div className="table-composer-box">
        <label className="sr-only" htmlFor={`${id}-words`}>
          What do you do?
        </label>
        <textarea
          id={`${id}-words`}
          ref={inputRef}
          rows={1}
          maxLength={MAX_WORDS}
          aria-describedby={`${id}-help`}
          aria-keyshortcuts="Control+Enter Meta+Enter"
          value={text}
          disabled={disabled}
          onChange={(event) => onText(event.target.value)}
          onKeyDown={(event: KeyboardEvent) => {
            if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing) return;
            event.preventDefault();
            send();
          }}
          placeholder={hero ? `What does ${callName(hero.name)} do?` : ""}
        />
        {onAddReference && (
          <button
            type="button"
            className="table-composer-add"
            aria-label="Add from character sheet"
            title="Add from character sheet"
            disabled={disabled}
            onClick={onAddReference}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>
        )}
        <button className="primary" type="submit" aria-label="Send action" disabled={!sendable}>
          Send
        </button>
      </div>
      <p id={`${id}-help`} className={text.length >= COUNT_FROM ? "table-composer-note" : "sr-only"}>
        {text.length >= COUNT_FROM
          ? `${text.length.toLocaleString()} of ${MAX_WORDS.toLocaleString()} characters`
          : blocked}
      </p>
      <p role="status" aria-atomic="true" className={referenceNotice ? "table-composer-note" : "sr-only"}>
        {referenceNotice ?? ""}
      </p>
    </form>
  );
}
