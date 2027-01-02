import { OptionCardGroup } from "./OptionCardGroup";
import { candidatesFor, groupOf, refKey } from "./studioSteps";
import type { StudioDraft, StudioPreviewMap, StudioReference } from "./studioTypes";
import { chipsFor, optionWords } from "./studioWords";

export interface ChoiceStepProps {
  group: "race" | "class" | "background";
  /** The id of the heading that names the choice. */
  labelledBy: string;
  draft: StudioDraft;
  preview: StudioPreviewMap;
  /** The player chose an option; key is its preview candidate key. */
  onChoose: (choice: { reference: StudioReference; key: string; name: string }) => void;
  /** The candidate key under the pointer or keyboard. */
  onPreview: (key: string | null) => void;
  onConfirm?: () => void;
  commitDelay?: number;
  disabled?: boolean;
}

const stepOfGroup = { race: "ancestry", class: "calling", background: "background" } as const;

/** Ancestry or calling: a card for every option, with the numbers the game gives for it. */
export function ChoiceStep({
  group,
  labelledBy,
  draft,
  preview,
  onChoose,
  onPreview,
  onConfirm,
  commitDelay,
  disabled,
}: ChoiceStepProps) {
  const options = groupOf(draft, group)?.options ?? [];
  const keys = candidatesFor(stepOfGroup[group], draft).map((candidate) => candidate.key);
  const keyOf = (value: string) => keys[options.findIndex((option) => refKey(option.reference) === value)] ?? null;
  const chosen = draft.selections[group];
  const base = draft.allocation.scores as Readonly<Record<string, number>>;
  return (
    <OptionCardGroup
      labelledBy={labelledBy}
      value={chosen ? refKey(chosen) : null}
      disabled={disabled}
      commitDelay={commitDelay}
      onConfirm={onConfirm}
      onPreview={(value) => onPreview(value === null ? null : keyOf(value))}
      onChange={(value) => {
        const index = options.findIndex((option) => refKey(option.reference) === value);
        const option = options[index];
        if (option) onChoose({ reference: option.reference, key: keys[index] ?? "", name: option.name });
      }}
      options={options.map((option, index) => {
        const words = optionWords(option.reference.definitionId);
        const key = keys[index];
        return {
          value: refKey(option.reference),
          title: option.name,
          line: words.line,
          goodIf: words.goodIf || undefined,
          chips: chipsFor(key ? preview.get(key) : undefined, base),
          detail: words.later ? <span className="studio-later">{words.later}</span> : undefined,
        };
      })}
    />
  );
}
