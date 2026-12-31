import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { IntentTarget } from "../intent/pickables";
import { useIntent } from "../intent/useIntent";
import type { Marks } from "./useSheetMarks";

/** Which row is open; one at a time on the whole sheet. */
export interface OpenRow {
  open: string | null;
  setOpen: (id: string | null) => void;
  marks: Marks;
  /** Something was written from the sheet. */
  onWritten: () => void;
}
export const OpenRowContext = createContext<OpenRow>({
  open: null,
  setOpen: () => {},
  marks: new Map(),
  onWritten: () => {},
});

const LONG = 150;
/** The first of a long text, and the rest when it is asked for. */
function About({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  if (text.length <= LONG) return <p>{text}</p>;
  return (
    <p>
      {all ? text : `${text.slice(0, text.lastIndexOf(" ", LONG - 20)).replace(/[,;.]$/u, "")}…`}{" "}
      <button type="button" data-step className="sheet-more" aria-expanded={all} onClick={() => setAll(!all)}>
        {all ? "Less" : "More"}
      </button>
    </p>
  );
}

/** What the thing is, and what can be done with it now: the likeliest first. Each writes the start of a sentence. */
export function SheetIntents({
  id,
  name,
  target,
  details,
  about,
  origin,
}: {
  id: string;
  name: string;
  target?: IntentTarget;
  details?: string;
  about?: string;
  /** What was pressed; the focus goes back there on a phone, where the input is not focused. */
  origin: () => HTMLElement | null;
}) {
  const intent = useIntent();
  const { setOpen, onWritten } = useContext(OpenRowContext);
  const ref = useRef<HTMLDivElement>(null);
  // In braces: newer browsers answer with a promise, which is no way to clean up an effect.
  useEffect(() => {
    ref.current?.scrollIntoView?.({ block: "nearest" });
  }, []);
  const options = target ? intent.intentsFor(target) : [];
  return (
    <div ref={ref} id={id} className="sheet-open" role="group" aria-label={`About ${name}`}>
      {(details || about) && (
        <div className="sheet-details">
          {details && <p>{details}</p>}
          {about && <About text={about} />}
        </div>
      )}
      {options.length > 0 && !intent.ready && (
        <p className="sheet-wait">You can write again as soon as this turn is told.</p>
      )}
      {options.length > 0 && (
        <div className="sheet-intents">
          {options.map(({ id: act, label, hint }) => (
            <button
              type="button"
              key={act}
              data-step
              aria-disabled={!intent.ready || undefined}
              onClick={() => {
                if (!intent.ready) return;
                origin()?.focus({ preventScroll: true });
                setOpen(null);
                onWritten();
                intent.write(target!, act);
              }}
            >
              {label}
              {hint && <small> {hint}</small>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Pressing fills a gap in the sentence if this fits there, and opens what can be done with it if not. */
export function usePressable(id: string, target?: IntentTarget) {
  const intent = useIntent();
  const { open, setOpen, onWritten } = useContext(OpenRowContext);
  const ref = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const bound = target && intent.bind(target);
  return {
    open: open === id,
    panelId,
    origin: () => ref.current,
    button: {
      ref,
      type: "button" as const,
      "data-step": true,
      "aria-expanded": open === id,
      "aria-controls": open === id ? panelId : undefined,
      draggable: bound?.draggable,
      onDragStart: bound?.onDragStart,
      "data-fits": bound?.["data-fits"],
      onClick: () => {
        if (target && intent.fits(target)) {
          setOpen(null);
          onWritten();
          intent.fill(target);
        } else setOpen(open === id ? null : id);
      },
    },
  };
}

export interface RowWords {
  id: string;
  name: string;
  target: IntentTarget;
  line?: string;
  tone?: "warn";
  /** A large number, such as what goes on the die. */
  number?: ReactNode;
  /** Quiet words behind it. */
  note?: ReactNode;
  details?: string;
  about?: string;
  /** Under which name a change to it is marked. */
  mark?: string;
  /** Set apart as something that cannot be used now. */
  quiet?: boolean;
  /** Stands under the row and is no part of the button. */
  children?: ReactNode;
}

export function SheetRow({
  id,
  name,
  target,
  line,
  tone,
  number,
  note,
  details,
  about,
  mark,
  quiet,
  children,
}: RowWords) {
  const { marks } = useContext(OpenRowContext);
  const press = usePressable(id, target);
  const fresh = mark ? marks.get(mark) : undefined;
  return (
    <li className="sheet-item" data-open={press.open}>
      <button
        className="sheet-row"
        data-fresh={fresh ? true : undefined}
        data-quiet={quiet || undefined}
        {...press.button}
      >
        <span className="sheet-words">
          <b>
            {name}
            {fresh && <em className="sheet-mark">{fresh.word}</em>}
          </b>
          {line && <small data-tone={tone}>{line}</small>}
        </span>
        {number !== undefined && <span className="sheet-number">{number}</span>}
        {note !== undefined && <span className="sheet-note">{note}</span>}
      </button>
      {press.open && (
        <SheetIntents
          id={press.panelId}
          name={name}
          target={target}
          details={details}
          about={about}
          origin={press.origin}
        />
      )}
      {children}
    </li>
  );
}

export function SheetSection({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section className="sheet-section" aria-labelledby={id}>
      <h3>
        <span id={id}>{title}</span>
        {aside}
      </h3>
      {children}
    </section>
  );
}
export const SheetRows = ({ rows, columns }: { rows: readonly RowWords[]; columns?: "damage" }) => (
  <ul className="sheet-rows" data-columns={columns}>
    {rows.map((row) => (
      <SheetRow {...row} key={row.id} />
    ))}
  </ul>
);
