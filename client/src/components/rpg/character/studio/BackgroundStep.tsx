import { useEffect, useRef } from "react";
import { ChoiceStep } from "./ChoiceStep";
import { OptionCardGroup } from "./OptionCardGroup";
import { groupOf } from "./studioSteps";
import type { StudioChange, StudioDraft, StudioPreviewMap, StudioSelectionPatch } from "./studioTypes";

type Background = NonNullable<StudioSelectionPatch["background"]>;
import { BACKGROUND_WORDS, optionWords } from "./studioWords";

export interface BackgroundStepProps {
  labelledBy: string;
  draft: StudioDraft;
  preview: StudioPreviewMap;
  onApply: (change: StudioChange, label: string) => void;
  onPreview: (key: string | null) => void;
  onConfirm?: () => void;
  commitDelay?: number;
  disabled?: boolean;
}

/** The hero's past and what they carry. With one past in the game it is chosen for the player, and said so. */
export function BackgroundStep({
  labelledBy,
  draft,
  preview,
  onApply,
  onPreview,
  onConfirm,
  commitDelay,
  disabled = false,
}: BackgroundStepProps) {
  const options = groupOf(draft, "background")?.options ?? [];
  const only = options.length === 1 ? options[0] : undefined;
  const chosen = draft.selections.background;
  const asked = useRef(false);
  useEffect(() => {
    if (only && !chosen && !disabled && !asked.current) {
      asked.current = true;
      onApply({ selections: { background: only.reference as Background } }, `Past: ${only.name}`);
    }
  }, [only, chosen, disabled, onApply]);
  const words = only ? optionWords(only.reference.definitionId) : null;
  return (
    <div className="studio-background">
      {only && words ? (
        <div className="studio-only">
          <p className="studio-only__title">
            <span aria-hidden="true">{"\u2713"} </span>
            {only.name}
          </p>
          <p>{words.line}</p>
          <p className="studio-muted">{BACKGROUND_WORDS.onlyOne(only.name)}</p>
        </div>
      ) : (
        <ChoiceStep
          group="background"
          labelledBy={labelledBy}
          draft={draft}
          preview={preview}
          disabled={disabled}
          commitDelay={commitDelay}
          onPreview={onPreview}
          onChoose={({ reference, name }) =>
            onApply({ selections: { background: reference as Background } }, `Past: ${name}`)
          }
        />
      )}
      <p className="studio-later">{BACKGROUND_WORDS.later}</p>
      <h3 id="studio-gear-heading">{BACKGROUND_WORDS.gearHeading}</h3>
      <OptionCardGroup
        labelledBy="studio-gear-heading"
        size="compact"
        disabled={disabled}
        commitDelay={commitDelay}
        value={draft.selections.starterGrant}
        onConfirm={onConfirm}
        onPreview={(value) => onPreview(value ? `gear-${value}` : null)}
        onChange={(value) =>
          onApply(
            { selections: { starterGrant: value as "kit" | "currency" } },
            value === "kit" ? BACKGROUND_WORDS.kit.title : BACKGROUND_WORDS.currency.title,
          )
        }
        options={(["kit", "currency"] as const).map((value) => ({
          value,
          title: BACKGROUND_WORDS[value].title,
          line: BACKGROUND_WORDS[value].line,
        }))}
      />
    </div>
  );
}
