import { CARD_WORDS } from "./assistantWords";
import type { CharacterBuildDiffRow } from "./assistantTypes";

/** Before and after, one row per thing that changes. */
export function DiffTable({ rows, caption = CARD_WORDS.caption }: { rows: CharacterBuildDiffRow[]; caption?: string }) {
  return (
    <table className="guide-diff">
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th scope="col">{CARD_WORDS.what}</th>
          <th scope="col">{CARD_WORDS.now}</th>
          <th scope="col">{CARD_WORDS.after}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.path} data-path={row.path}>
            <th scope="row">{row.label}</th>
            <td className="guide-diff-before">{row.before ?? CARD_WORDS.notChosen}</td>
            <td className="guide-diff-after">
              <span className="guide-diff-arrow" aria-hidden="true">
                →{" "}
              </span>
              {row.after ?? CARD_WORDS.none}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
