import { useState } from "react";
import type { StudioPreset } from "./studioTypes";
import { START_WORDS } from "./studioWords";

export interface StartStepProps {
  /** Ready-made heroes; undefined while they load, null when there are none. */
  presets: ReadonlyArray<StudioPreset> | null | undefined;
  busy: boolean;
  onSelf: () => void;
  onPreset: (preset: StudioPreset) => void;
  onGuide: () => void;
}

const presetChips = (preset: StudioPreset): string[] =>
  preset.derived
    ? [
        `Hit points ${preset.derived.maxHp}`,
        ...(preset.derived.armorClass !== undefined ? [`Armour ${preset.derived.armorClass}`] : []),
        `Speed ${preset.derived.speed} ft`,
      ]
    : [];

/** Three ways in: step by step, from a ready-made hero, or by talking to the guide. */
export function StartStep({ presets, busy, onSelf, onPreset, onGuide }: StartStepProps) {
  const [quick, setQuick] = useState(false);
  const ways = [
    { id: "self", words: START_WORDS.self, act: onSelf, glyph: "\u270E" },
    { id: "quick", words: START_WORDS.quick, act: () => setQuick(true), glyph: "\u2726" },
    { id: "guide", words: START_WORDS.guide, act: onGuide, glyph: "\u2753" },
  ] as const;
  return (
    <div className="studio-start">
      <ul className="studio-ways">
        {ways.map((way) => (
          <li key={way.id}>
            <button
              type="button"
              className="studio-way"
              disabled={busy}
              aria-expanded={way.id === "quick" ? quick : undefined}
              onClick={way.act}
            >
              <span className="studio-way__glyph" aria-hidden="true">
                {way.glyph}
              </span>
              <span className="studio-way__title">{way.words.title}</span>
              <span className="studio-way__line">{way.words.line}</span>
            </button>
          </li>
        ))}
      </ul>
      {quick ? (
        <section className="studio-block" aria-labelledby="studio-presets-heading">
          <h3 id="studio-presets-heading">{START_WORDS.quick.title}</h3>
          {presets === undefined ? (
            <p role="status" className="studio-muted">
              {START_WORDS.presetsLoading}
            </p>
          ) : !presets || presets.length === 0 ? (
            <p className="studio-muted">{START_WORDS.presetsNone}</p>
          ) : (
            <ul className="studio-presets">
              {presets.map((preset) => (
                <li key={preset.id} className="studio-preset">
                  <h4>{preset.name}</h4>
                  <p>{preset.pitch}</p>
                  <span className="studio-chips">
                    {presetChips(preset).map((chip) => (
                      <span key={chip} className="studio-chip">
                        {chip}
                      </span>
                    ))}
                  </span>
                  <button
                    type="button"
                    className="studio-primary"
                    disabled={busy}
                    aria-label={`${START_WORDS.presetUse}: ${preset.name}`}
                    onClick={() => onPreset(preset)}
                  >
                    {START_WORDS.presetUse}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </div>
  );
}
