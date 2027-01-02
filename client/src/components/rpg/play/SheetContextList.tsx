import { sheetReferenceKey, sheetSectionLabels, type SheetContextEntry } from "@velvet/contracts";

/** The same facts the server attached to the declaration, expandable without cluttering the story. */
export function SentSheetContext({ entries }: { entries?: readonly SheetContextEntry[] }) {
  if (!entries?.length) return null;
  return (
    <details className="sent-sheet-context">
      <summary>
        From your sheet · {entries.length} {entries.length === 1 ? "thing" : "things"}
      </summary>
      <p>As it was when you wrote this</p>
      <ul>
        {entries.map((entry) => (
          <li key={sheetReferenceKey(entry.reference)}>
            <strong>{entry.label}</strong>
            <span>
              {sheetSectionLabels[entry.reference.section]} · {entry.value}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
