import { groupOf, refKey } from "./studioSteps";
import type { StudioChange, StudioDraft } from "./studioTypes";
import { SPELL_WORDS, spellLine } from "./studioWords";

export interface SpellStepProps {
  draft: StudioDraft;
  onApply: (change: StudioChange, label: string) => void;
  /** After Keep: on to the next step. */
  onNext: () => void;
  disabled?: boolean;
}

/** Spells are fixed for a calling here: show them, say so, and keep them with one press. */
export function SpellStep({ draft, onApply, onNext, disabled = false }: SpellStepProps) {
  const options = groupOf(draft, "prepared-spells")?.options ?? [];
  if (options.length === 0) return <p className="studio-muted">{SPELL_WORDS.none}</p>;
  const selected = new Set(draft.selections.preparedSpells.map(refKey));
  const kept = selected.size === options.length && options.every((option) => selected.has(refKey(option.reference)));
  return (
    <div className="studio-spells">
      <ul className="studio-spell-list">
        {options.map((option) => (
          <li key={refKey(option.reference)} className="studio-spell">
            <span className="studio-spell__glyph" aria-hidden="true">
              {"\u2726"}
            </span>
            <span className="studio-spell__name">{option.name}</span>
            {spellLine(option.reference.definitionId) ? (
              <span className="studio-spell__line">{spellLine(option.reference.definitionId)}</span>
            ) : null}
          </li>
        ))}
      </ul>
      <p className="studio-muted">{SPELL_WORDS.fixed}</p>
      <p className="studio-later">{SPELL_WORDS.later}</p>
      {kept ? (
        <p className="studio-kept" role="status">
          <span aria-hidden="true">{"\u2713"} </span>
          {SPELL_WORDS.kept}
        </p>
      ) : (
        <button
          type="button"
          className="studio-primary"
          disabled={disabled}
          onClick={() => {
            onApply({ selections: { preparedSpells: options.map((option) => option.reference) } }, SPELL_WORDS.keep);
            onNext();
          }}
        >
          {SPELL_WORDS.keep}
        </button>
      )}
    </div>
  );
}
