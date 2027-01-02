import { useEffect, useRef, useState, type ReactNode } from "react";
import type { StudioDraft, StudioStepId } from "./studioTypes";
import { issueWords, REVIEW_WORDS, STEP_WORDS } from "./studioWords";

export interface ReviewStepProps {
  draft: StudioDraft;
  heroName: string;
  /** The whole sheet, as the game works it out. */
  sheet: ReactNode;
  onGo: (step: StudioStepId) => void;
  /** Finishes the hero (and brings it into the room); rejects when that did not happen. */
  onFinish: () => Promise<unknown>;
  onFinished: () => void;
  finished: boolean;
  /** After the finish: back to the game. */
  onDone?: () => void;
  busy?: boolean;
}

/** The last step: what is left as a checklist that links to its step, the sheet, and Finish. */
export function ReviewStep({
  draft,
  heroName,
  sheet,
  onGo,
  onFinish,
  onFinished,
  finished,
  onDone,
  busy = false,
}: ReviewStepProps) {
  const [finishing, setFinishing] = useState(false);
  const [failed, setFailed] = useState(false);
  const doneHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (finished) doneHeading.current?.focus();
  }, [finished]);
  const { issues, complete } = draft.completion;

  if (finished)
    return (
      <section className="studio-finished" aria-labelledby="studio-finished-heading">
        <div className="studio-finished__burst" aria-hidden="true">
          {Array.from({ length: 8 }, (_, index) => (
            <span key={index} style={{ rotate: `${index * 45}deg` }} />
          ))}
        </div>
        <h3 id="studio-finished-heading" ref={doneHeading} tabIndex={-1}>
          {REVIEW_WORDS.finished(heroName)}
        </h3>
        <p>{REVIEW_WORDS.finishedLine}</p>
        {onDone ? (
          <button type="button" className="studio-primary" onClick={onDone}>
            {REVIEW_WORDS.toTable}
          </button>
        ) : null}
      </section>
    );

  const finish = async () => {
    if (finishing) return;
    setFinishing(true);
    setFailed(false);
    try {
      await onFinish();
      onFinished();
    } catch {
      setFailed(true);
    } finally {
      setFinishing(false);
    }
  };
  return (
    <div className="studio-review">
      {complete ? (
        <p className="studio-ready">
          <span aria-hidden="true">{"\u2713"} </span>
          {REVIEW_WORDS.ready}
        </p>
      ) : (
        <section className="studio-block" aria-labelledby="studio-checklist-heading">
          <h3 id="studio-checklist-heading">{REVIEW_WORDS.notReady}</h3>
          <ul className="studio-checklist">
            {issues.map((issue) => {
              const words = issueWords(issue.code);
              return (
                <li key={`${issue.code}-${issue.path}`}>
                  <span className="studio-checklist__mark" aria-hidden="true" />
                  <span>{words.line}</span>
                  {words.step ? (
                    <button
                      type="button"
                      className="studio-link-button"
                      aria-label={`${REVIEW_WORDS.fix}: ${STEP_WORDS[words.step].label}`}
                      onClick={() => onGo(words.step!)}
                    >
                      {REVIEW_WORDS.fix}
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <div className="studio-review__sheet">{sheet}</div>
      <p className="studio-later">{REVIEW_WORDS.later}</p>
      {failed ? <p role="alert">{REVIEW_WORDS.failed}</p> : null}
      <button
        type="button"
        className="studio-primary studio-finish"
        disabled={!complete || finishing || busy}
        onClick={() => void finish()}
      >
        {finishing ? REVIEW_WORDS.finishing : REVIEW_WORDS.finish}
      </button>
    </div>
  );
}
