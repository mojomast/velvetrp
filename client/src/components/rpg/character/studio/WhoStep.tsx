import { useState, type ReactNode } from "react";
import type { StudioDraftSummary } from "./studioTypes";
import { agoWords, WHO_WORDS } from "./studioWords";

export interface WhoStepProps {
  personas: ReadonlyArray<{ id: string; name: string }>;
  /** Unfinished heroes of this game, newest first. */
  resumable: ReadonlyArray<StudioDraftSummary>;
  now: number;
  busy: boolean;
  error: string;
  onPick: (personaId: string) => void;
  onResume: (draftId: string) => void;
  /** The form that makes a new character; it calls back with the one it made. */
  renderPersonaCreator?: (props: {
    onSelect: (persona: { id: string; name: string }) => void;
    onBusy: (busy: boolean) => void;
    disabled: boolean;
  }) => ReactNode;
}

/** Step one: whose hero this is. A new hero starts quietly as soon as a character is picked. */
export function WhoStep({
  personas,
  resumable,
  now,
  busy,
  error,
  onPick,
  onResume,
  renderPersonaCreator,
}: WhoStepProps) {
  const [making, setMaking] = useState(false);
  const [formBusy, setFormBusy] = useState(false);
  const nameOf = (id: string) => personas.find((persona) => persona.id === id)?.name;
  const open = resumable.filter((draft) => draft.status === "active").slice(0, 5);
  return (
    <div className="studio-who">
      {open.length > 0 ? (
        <section className="studio-block" aria-labelledby="studio-who-continue">
          <h3 id="studio-who-continue">{WHO_WORDS.continueHeading}</h3>
          <ul className="studio-list">
            {open.map((draft) => (
              <li key={draft.id}>
                <button type="button" className="studio-row-button" disabled={busy} onClick={() => onResume(draft.id)}>
                  <span className="studio-row-button__title">
                    {WHO_WORDS.continueLine(draft, agoWords(draft.updatedAt, now))}
                  </span>
                  {nameOf(draft.personaId) ? (
                    <span className="studio-row-button__sub">{nameOf(draft.personaId)}</span>
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section className="studio-block" aria-labelledby="studio-who-pick">
        <h3 id="studio-who-pick">{WHO_WORDS.pick}</h3>
        {personas.length === 0 ? <p className="studio-muted">{WHO_WORDS.none}</p> : null}
        <ul className="studio-list studio-list--grid">
          {personas.map((persona) => (
            <li key={persona.id}>
              <button
                type="button"
                className="studio-row-button"
                disabled={busy || formBusy}
                onClick={() => onPick(persona.id)}
              >
                <span className="studio-avatar" aria-hidden="true">
                  {persona.name.trim().charAt(0).toUpperCase()}
                </span>
                <span className="studio-row-button__title">{persona.name}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      {renderPersonaCreator ? (
        <section className="studio-block">
          <button
            type="button"
            className="studio-quiet-button"
            aria-expanded={making}
            onClick={() => setMaking((value) => !value)}
          >
            {WHO_WORDS.make}
          </button>
          {making ? (
            <div className="studio-persona-form">
              {renderPersonaCreator({
                onSelect: (persona) => onPick(persona.id),
                onBusy: setFormBusy,
                disabled: busy,
              })}
            </div>
          ) : null}
        </section>
      ) : null}
      {busy ? (
        <p role="status" className="studio-muted">
          {WHO_WORDS.starting}
        </p>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
    </div>
  );
}
