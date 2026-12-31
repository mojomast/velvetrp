import { useEffect, useState } from "react";
import {
  gameplaySheetEntries,
  MAX_SHEET_REFERENCES,
  sheetReferenceKey,
  type ActorGameplaySheetResponse,
  type SheetContextEntry,
} from "@velvet/contracts";
import { sentence } from "./panelWords";

export interface CharacterEssentialsProps {
  actorId: string;
  getSheet: (actorId: string) => Promise<ActorGameplaySheetResponse>;
  refreshKey: number;
  /** From the table view: poisoned, injured arm and the like. */
  conditions: readonly string[];
  selectedKeys: ReadonlySet<string>;
  onReference: (entry: SheetContextEntry) => void;
  canReference: boolean;
  onOpenSheet: () => void;
}

/** Read only while unfolded, and again with each refresh. A failed refresh keeps what is shown. */
function Essentials({
  actorId,
  getSheet,
  refreshKey,
  conditions,
  selectedKeys,
  onReference,
  canReference,
}: CharacterEssentialsProps) {
  const [sheet, setSheet] = useState<ActorGameplaySheetResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let current = true;
    getSheet(actorId).then(
      (value) => {
        if (!current) return;
        const theirs = value.identity.actorId === actorId;
        if (theirs) setSheet(value);
        setFailed(!theirs);
      },
      () => {
        if (current) setFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [actorId, getSheet, refreshKey, retry]);

  if (!sheet)
    return failed ? (
      <div>
        <p role="status">Your character could not be read.</p>
        <button type="button" onClick={() => setRetry((value) => value + 1)}>
          Try again
        </button>
      </div>
    ) : (
      <p role="status">Opening…</p>
    );
  const entries = gameplaySheetEntries(sheet).filter(
    (entry) => entry.reference.section === "resources" || entry.reference.section === "effects",
  );
  return (
    <>
      {conditions.length > 0 && <p className="panel-conditions">{sentence(conditions.join(", "))}</p>}
      {entries.length > 0 && (
        <>
          <p className="panel-hint">Press one to add it to your message. Nothing is spent or rolled.</p>
          <ul className="panel-things">
            {entries.map((entry) => {
              const key = sheetReferenceKey(entry.reference);
              const chosen = selectedKeys.has(key);
              return (
                <li key={key}>
                  <button
                    type="button"
                    aria-label={`Reference ${entry.label}`}
                    aria-describedby={`panel-thing-${key}`}
                    aria-pressed={chosen}
                    disabled={!canReference || (!chosen && selectedKeys.size >= MAX_SHEET_REFERENCES)}
                    onClick={() => onReference(entry)}
                  >
                    <span>{entry.label}</span>
                    <span id={`panel-thing-${key}`}>{entry.value}</span>
                    <span aria-hidden="true">{chosen ? "✓" : "+"}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </>
  );
}

/** The one way into the character from the panel, and what a player checks most often, folded away. */
export function CharacterEssentials(props: CharacterEssentialsProps) {
  const [open, setOpen] = useState(false);
  return (
    <section className="panel-section panel-character" aria-label="Your character">
      <details onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary>Your character</summary>
        {open && <Essentials key={props.actorId} {...props} />}
      </details>
      <button type="button" disabled={!props.canReference} onClick={props.onOpenSheet}>
        Open character sheet
      </button>
    </section>
  );
}
