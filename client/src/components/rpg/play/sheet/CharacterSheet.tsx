import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { PlaySheet, TableView } from "@velvet/contracts";
import { useHeroStyle } from "../heroColors";
import { useLasting } from "../TableNotice";
import { DoPage, MagicPage, SkillsPage, StoryPage, ThingsPage } from "./sheetPages";
import { OpenRowContext, SheetIntents, SheetRows, usePressable, type OpenRow } from "./SheetRow";
import { ABILITY_USES, signed, vitalWords, whoLine } from "./sheetWords";
import { keyOf, useSheetMarks, type SheetTab } from "./useSheetMarks";
import "./characterSheet.css";

const TAB_WORDS: Record<SheetTab, string> = {
  do: "Do",
  skills: "Skills",
  things: "Things",
  magic: "Magic",
  story: "Story",
};
function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function keep(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* best effort */
  }
}
const tabKey = (actorId: string) => `velvet.sheet-tab.v1:${actorId}`;
const WRITTEN_KEY = "velvet.sheet-written.v1";

function Vital({ id, value, label, words }: { id: string; value: string; label: string; words: string }) {
  const press = usePressable(id);
  return (
    <button {...press.button} aria-label={`${label} ${value}. ${words}`} aria-controls={undefined}>
      <b>{value}</b>
      <small>{label}</small>
    </button>
  );
}

function Vitals({ sheet, open, marks }: { sheet: PlaySheet; open: string | null; marks: OpenRow["marks"] }) {
  const { health, armour, initiative, speed } = sheet;
  const words = vitalWords(sheet);
  const press = usePressable("vital:health");
  const fresh = marks.get("health");
  const part = (value: number) => `${Math.max(0, Math.min(100, (value / Math.max(1, health!.max)) * 100))}%`;
  const asked = open?.startsWith("vital:") ? words[open.slice(6) as keyof typeof words] : "";
  return (
    <div className="sheet-vitals">
      <div className="sheet-numbers" data-health={health !== null}>
        {health && (
          <button
            {...press.button}
            aria-label={`Health ${health.current} of ${health.max}${health.temporary ? `, and ${health.temporary} extra` : ""}. ${words.health}`}
            aria-controls={undefined}
            data-fresh={fresh ? true : undefined}
            data-low={health.current * 4 <= health.max || undefined}
          >
            <b>
              {health.current} <span>of</span> {health.max}
            </b>
            <small>
              {health.current === 0 ? "Down" : "Health"}
              {Boolean(health.temporary) && `, ${health.temporary} extra`}
              {fresh && <em className="sheet-mark">{fresh.word}</em>}
            </small>
            <span className="sheet-bar" aria-hidden="true">
              <i style={{ width: part(health.current) }} />
              {Boolean(health.temporary) && <i data-extra="true" style={{ width: part(health.temporary!) }} />}
            </span>
          </button>
        )}
        <Vital id="vital:armour" value={String(armour ?? "?")} label="Armour" words={words.armour} />
        <Vital id="vital:initiative" value={signed(initiative)} label="Initiative" words={words.initiative} />
        <Vital id="vital:speed" value={String(speed)} label="Feet" words={words.speed} />
      </div>
      {asked && <p className="sheet-answer">{asked}</p>}
    </div>
  );
}

function Ability({ ability }: { ability: PlaySheet["abilities"][number] }) {
  const press = usePressable(`ability:${ability.id}`, ability);
  return (
    <button
      {...press.button}
      aria-label={`${ability.name} ${signed(ability.modifier)}${ability.hampered ? ", harder now" : ""}`}
      title={`${ability.name}, score ${ability.score}`}
      data-hampered={ability.hampered || undefined}
    >
      <b>{signed(ability.modifier)}</b>
      <small>{ability.short}</small>
    </button>
  );
}
function OpenAbility({ ability }: { ability: PlaySheet["abilities"][number] }) {
  const press = usePressable(`ability:${ability.id}`, ability);
  return (
    <SheetIntents
      id={press.panelId}
      name={ability.name}
      target={ability}
      details={`${ability.name}, score ${ability.score}. ${ABILITY_USES[ability.id] ?? ""}${ability.hampered ? " Harder now." : ""}`}
      origin={() => document.querySelector<HTMLElement>(`.character-sheet [data-ability="${ability.id}"] button`)}
    />
  );
}

export interface CharacterSheetProps {
  /** Null until it is read. */
  sheet: PlaySheet | null;
  view: TableView | null;
  open: boolean;
  onClose: () => void;
  /** To the older pages: gear, rest and the next level. */
  onFull: () => void;
}

/** The hero as a sheet of paper beside the story. Whatever is pressed helps to write the next action. */
export function CharacterSheet({ sheet, view, open, onClose, onFull }: CharacterSheetProps) {
  const actorId = sheet?.who.actorId ?? "";
  const tabs = useMemo(
    () =>
      (Object.keys(TAB_WORDS) as SheetTab[]).filter(
        (tab) =>
          (tab !== "magic" || sheet?.magic) &&
          (tab !== "skills" || sheet?.skills.length || sheet?.features.length || sheet?.resources.length),
      ),
    [sheet],
  );
  const [chosen, setChosen] = useState<{ actorId: string; tab: SheetTab } | null>(null);
  const wanted = chosen?.actorId === actorId ? chosen.tab : (read(tabKey(actorId)) as SheetTab | null);
  const tab = wanted && tabs.includes(wanted) ? wanted : "do";
  const marks = useSheetMarks(sheet, open ? tab : null);
  if (!open) return null;
  const goTo = (next: SheetTab) => {
    setChosen({ actorId, tab: next });
    keep(tabKey(actorId), next);
  };
  return sheet ? (
    <Paper
      key={actorId}
      sheet={sheet}
      view={view}
      tabs={tabs}
      tab={tab}
      onTab={goTo}
      marks={marks}
      onClose={onClose}
      onFull={onFull}
    />
  ) : (
    <Unread onClose={onClose} onFull={onFull} />
  );
}

function Close({ onClose }: { onClose: () => void }) {
  return (
    <button
      type="button"
      className="sheet-close"
      aria-label="Close character sheet"
      title="Close (C)"
      onClick={onClose}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="m6 6 12 12M18 6 6 18" />
      </svg>
    </button>
  );
}

function Unread({ onClose, onFull }: { onClose: () => void; onFull: () => void }) {
  const slow = useLasting(true, 6_000);
  return (
    <div className="character-sheet">
      <header className="sheet-head">
        <h2>Your character</h2>
        <Close onClose={onClose} />
      </header>
      <p className="sheet-plain" role="status">
        {slow ? "The sheet cannot be read just now. It is tried again after every turn." : "Fetching the sheet…"}
      </p>
      {slow && (
        <button type="button" className="sheet-all" onClick={onFull}>
          Full sheet
        </button>
      )}
    </div>
  );
}

function Paper({
  sheet,
  view,
  tabs,
  tab,
  onTab,
  marks,
  onClose,
  onFull,
}: Omit<CharacterSheetProps, "sheet" | "open"> & {
  sheet: PlaySheet;
  tabs: SheetTab[];
  tab: SheetTab;
  onTab: (tab: SheetTab) => void;
  marks: OpenRow["marks"];
}) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const style = useHeroStyle(sheet.who.actorId);
  const [openRow, setOpen] = useState<string | null>(null);
  const [learnt] = useState(() => read(WRITTEN_KEY) !== null);
  const page = useRef<HTMLDivElement>(null);
  const tabRow = useRef<HTMLDivElement>(null);
  const ability = sheet.abilities.find((entry) => openRow === `ability:${entry.id}`);

  function goTo(next: SheetTab, focus = true) {
    setOpen(null);
    onTab(next);
    requestAnimationFrame(() => {
      if (focus) tabRow.current?.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus({ preventScroll: true });
      // The new page begins at its beginning; what stands above the tabs stays where the reader left it.
      const scroller = ref.current?.closest<HTMLElement>(".table-sheet");
      const top = tabRow.current?.offsetTop ?? 0;
      if (scroller && page.current && scroller.scrollTop > page.current.offsetTop - tabRow.current!.offsetHeight)
        scroller.scrollTop = Math.min(top, page.current.offsetTop - tabRow.current!.offsetHeight);
    });
  }
  // What was open may be gone after a turn.
  useEffect(() => {
    if (openRow && !ref.current?.querySelector('[data-step][aria-expanded="true"]')) setOpen(null);
  }, [sheet, openRow]);

  function written() {
    keep(WRITTEN_KEY, "true");
    // On a very low screen the input may lie below the window; then the sheet gives way to it first.
    const input = document.getElementById("table-action")?.getBoundingClientRect();
    if (input?.height && input.top > window.innerHeight - 44 && window.matchMedia?.("(max-width: 1199px)").matches)
      onClose();
  }
  function keys(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    if (event.key === "Escape") {
      // The browser empties the search itself; the sheet stays.
      if (target instanceof HTMLInputElement && target.value) return event.stopPropagation();
      if (!openRow) return;
      event.preventDefault();
      ref.current?.querySelector<HTMLElement>('[data-step][aria-expanded="true"]')?.focus();
      setOpen(null);
      return;
    }
    if (target instanceof HTMLInputElement || event.altKey || event.ctrlKey || event.metaKey) return;
    const beside = target.closest("[data-across]");
    if (beside && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
      const stops = [...beside.querySelectorAll<HTMLElement>("button")];
      const now = stops.indexOf(target.closest("button")!);
      event.preventDefault();
      stops[(now + (event.key === "ArrowRight" ? 1 : stops.length - 1)) % stops.length]?.focus();
      return;
    }
    if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
    const stops = [...(page.current?.querySelectorAll<HTMLElement>("[data-step]") ?? [])];
    const now = stops.indexOf(target.closest<HTMLElement>("[data-step]")!);
    if (now < 0 && (event.key === "ArrowUp" || !target.closest('[role="tablist"]'))) return;
    event.preventDefault();
    if (event.key === "ArrowUp" && now === 0) tabRow.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
    else stops[Math.min(stops.length - 1, now + (event.key === "ArrowDown" ? 1 : -1))]?.focus();
  }
  function tabKeys(event: KeyboardEvent<HTMLDivElement>) {
    const now = tabs.indexOf(tab);
    const next = {
      ArrowRight: tabs[(now + 1) % tabs.length],
      ArrowLeft: tabs[(now + tabs.length - 1) % tabs.length],
      Home: tabs[0],
      End: tabs.at(-1),
    }[event.key];
    if (!next) return;
    event.preventDefault();
    goTo(next);
  }

  return (
    <OpenRowContext.Provider value={{ open: openRow, setOpen, marks, onWritten: written }}>
      <div ref={ref} className="character-sheet" style={style} onKeyDown={keys}>
        <header className="sheet-head">
          <span className="sheet-token" aria-hidden="true">
            {sheet.who.name.charAt(0).toUpperCase()}
          </span>
          <div>
            <h2>{sheet.who.name}</h2>
            <p>{whoLine(sheet.who)}</p>
          </div>
          <Close onClose={onClose} />
        </header>
        <Vitals sheet={sheet} open={openRow} marks={marks} />
        {sheet.conditions.length > 0 && (
          <div className="sheet-troubles">
            <SheetRows
              rows={sheet.conditions.map((condition) => ({
                id: keyOf(condition),
                mark: keyOf(condition),
                name: condition.name.charAt(0).toUpperCase() + condition.name.slice(1),
                target: condition,
                line: `Harder: ${condition.harder.replace(/^Every/u, "every")}`,
              }))}
            />
          </div>
        )}
        {sheet.abilities.length > 0 && (
          <div className="sheet-abilities">
            <div role="group" aria-label="Abilities" data-across>
              {sheet.abilities.map((entry) => (
                <span key={entry.id} data-ability={entry.id}>
                  <Ability ability={entry} />
                </span>
              ))}
            </div>
            {ability && <OpenAbility key={ability.id} ability={ability} />}
          </div>
        )}
        <div ref={tabRow} className="sheet-tabs" role="tablist" aria-label="Pages of the sheet" onKeyDown={tabKeys}>
          {tabs.map((entry) => {
            const fresh = entry !== tab && [...marks.values()].some((mark) => mark.tab === entry);
            return (
              <button
                type="button"
                role="tab"
                key={entry}
                id={`${id}-${entry}`}
                data-tab={entry}
                aria-selected={entry === tab}
                aria-controls={entry === tab ? `${id}-page` : undefined}
                tabIndex={entry === tab ? 0 : -1}
                onClick={() => goTo(entry)}
              >
                {TAB_WORDS[entry]}
                {fresh && (
                  <i className="sheet-dot">
                    <span className="sr-only">, something new</span>
                  </i>
                )}
              </button>
            );
          })}
        </div>
        <div ref={page} className="sheet-page" role="tabpanel" id={`${id}-page`} aria-labelledby={`${id}-${tab}`}>
          {tab === "do" && !learnt && (
            <p className="sheet-hint">Press anything to begin a sentence with it. Nothing happens until you send it.</p>
          )}
          {tab === "do" && <DoPage sheet={sheet} onTab={goTo} />}
          {tab === "skills" && <SkillsPage sheet={sheet} />}
          {tab === "things" && <ThingsPage sheet={sheet} />}
          {tab === "magic" && sheet.magic && <MagicPage magic={sheet.magic} />}
          {tab === "story" && <StoryPage sheet={sheet} view={view} />}
        </div>
        <footer className="sheet-foot">
          <button type="button" data-step onClick={onFull}>
            Full sheet
          </button>
          <span>Change gear, see every number, gain a level.</span>
        </footer>
        <p className="sr-only" role="status">
          {[...marks.values()].map(({ said }) => said).join(" ")}
        </p>
      </div>
    </OpenRowContext.Provider>
  );
}
