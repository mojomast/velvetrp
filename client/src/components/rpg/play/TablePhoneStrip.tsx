import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { TableView } from "@velvet/contracts";
import { useHeroStyle } from "./heroColors";
import { HOSTILE, Token } from "./PanelPeople";
import { fightWords, peopleHere } from "./panelWords";
import { callName } from "./playWords";
import { freshWords, useFreshPeople, type Fresh } from "./useFreshPeople";
import { writingWords, type OwnHeroes } from "./together/togetherWords";
import "./tablePanel.css";

/** Above this the panel stands beside the story. The play screen's stylesheet has the same number. */
const PANEL_BESIDE = "(min-width: 901px)";

interface Pill {
  id: string;
  words: ReactNode;
  token?: string;
  /** Sets the token's colour: the same one the person has in the panel. */
  style?: CSSProperties;
  tone?: "urgent";
}

function pills(view: TableView, marks: ReadonlyMap<string, Fresh>): Pill[] {
  const found: Pill[] = [];
  if (view.fight) {
    const { title } = fightWords(view.fight);
    const { goal } = view.fight;
    found.push({ id: "fight", words: goal && goal.of > 1 ? `${title}: ${goal.done} of ${goal.of}` : title });
  }
  const people = peopleHere(view);
  const hostile = people.filter((person) => person.attitude === "hostile");
  const fresh = people.filter((person) => person.attitude !== "hostile" && marks.has(person.name));
  for (const person of [...hostile, ...fresh].slice(0, 3))
    found.push({
      id: `person:${person.name}`,
      token: person.name,
      style: person.attitude === "hostile" ? HOSTILE : undefined,
      words: `${callName(person.name)}, ${
        person.attitude === "hostile" ? "hostile" : marks.get(person.name) === "arrived" ? "just arrived" : "changed"
      }`,
    });
  for (const companion of [
    ...view.followers,
    ...view.party.flatMap((member) => (member.companion ? [member.companion] : [])),
  ])
    if (companion.feeling === "close to leaving")
      found.push({
        id: `leaving:${companion.name}`,
        token: companion.name,
        words: `${callName(companion.name)}, close to leaving`,
        tone: "urgent",
      });
  return found;
}

function after(view: TableView): Pill[] {
  return view.wanted.length ? [{ id: "wanted", words: "Wanted", tone: "urgent" }] : [];
}

/** On a phone, the most pressing things beside the story, and the whole panel a press away. */
export function TablePhoneStrip({
  view,
  panel,
  mine = null,
}: {
  view: TableView;
  panel: (close: () => void) => ReactNode;
  /** The heroes a player plays, so that theirs never show as somebody else's (see OwnHeroes). */
  mine?: OwnHeroes;
}) {
  const marks = useFreshPeople(view);
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const origin = useRef<HTMLButtonElement | null>(null);
  const swipeFrom = useRef<number | null>(null);
  const me = view.party.find((member) => member.you);
  const meStyle = useHeroStyle(me?.actorId ?? "");

  function show(button: HTMLButtonElement) {
    origin.current = button;
    // The phone's back gesture should close the sheet, not leave the story.
    window.history.pushState({ velvetPanel: true }, "");
    setOpen(true);
  }
  /** Closes the sheet and takes back its history entry. */
  function close() {
    if (!open) return;
    finish();
    const swallow = (event: PopStateEvent) => event.stopImmediatePropagation();
    window.addEventListener("popstate", swallow, { capture: true, once: true });
    window.history.back();
  }
  function finish() {
    if (dialog.current?.open && typeof dialog.current.close === "function") dialog.current.close();
    setOpen(false);
    origin.current?.focus();
  }

  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    const element = dialog.current;
    if (element && !element.open) {
      if (typeof element.showModal === "function") element.showModal();
      else element.setAttribute("open", "");
    }
    // Back: nobody else may read this as a change of page.
    const back = (event: PopStateEvent) => {
      event.stopImmediatePropagation();
      finish();
    };
    window.addEventListener("popstate", back, { capture: true });
    const wide = window.matchMedia?.(PANEL_BESIDE);
    const widened = () => wide?.matches && closeRef.current();
    wide?.addEventListener?.("change", widened);
    return () => {
      window.removeEventListener("popstate", back, { capture: true });
      wide?.removeEventListener?.("change", widened);
    };
  }, [open]);

  const hurt = me?.health && me.health.current < me.health.max ? me.health : null;
  // Only when another person plays here and is writing now.
  const writing = writingWords(view, mine);
  const list: Pill[] = [
    ...pills(view, marks),
    ...(writing ? [{ id: "writing", words: writing }] : []),
    ...(me && hurt
      ? [
          {
            id: "health",
            token: me.name,
            style: meStyle,
            words: (
              <>
                <span className="sr-only">Your health </span>
                {hurt.current} of {hurt.max}
              </>
            ),
          },
        ]
      : []),
    ...after(view),
    { id: "all", words: "Around you" },
  ];
  return (
    <>
      <p className="sr-only" aria-live="polite">
        {freshWords(marks)}
      </p>
      <ul className="panel-pills" aria-label="Right now">
        {list.map((pill) => (
          <li key={pill.id}>
            <button
              type="button"
              aria-haspopup="dialog"
              data-tone={pill.tone}
              style={pill.style}
              onClick={(event) => show(event.currentTarget)}
            >
              {pill.token && <Token name={pill.token} />}
              <span>{pill.words}</span>
            </button>
          </li>
        ))}
      </ul>
      {open && (
        <dialog
          ref={dialog}
          className="panel-sheet"
          aria-label="Around you"
          onCancel={(event) => {
            event.preventDefault();
            close();
          }}
          onClose={() => open && close()}
          onClick={(event) => {
            // A press on the dialog itself is a press on the dimmed page around the sheet.
            if (event.target === event.currentTarget) close();
          }}
        >
          <div className="panel-sheet-body">
            <header
              onTouchStart={(event) => (swipeFrom.current = event.touches[0]?.clientY ?? null)}
              onTouchEnd={(event) => {
                const from = swipeFrom.current;
                swipeFrom.current = null;
                if (from !== null && (event.changedTouches[0]?.clientY ?? from) - from > 60) close();
              }}
            >
              <h2>Around you</h2>
              <button type="button" onClick={close}>
                Close
              </button>
            </header>
            <div className="panel-sheet-scroll">{panel(close)}</div>
          </div>
        </dialog>
      )}
    </>
  );
}
