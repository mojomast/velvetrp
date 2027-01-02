import type { StudioStepId } from "./studioTypes";
import { SHELL_WORDS, STEP_WORDS } from "./studioWords";

export type StepState = "done" | "current" | "next" | "locked";
export interface RailStep {
  id: StudioStepId;
  state: StepState;
}

export interface StepRailProps {
  steps: RailStep[];
  onGo: (step: StudioStepId) => void;
}

/** The steps down the side on a wide screen: what is done, where you are, what comes next. */
export function StepRail({ steps, onGo }: StepRailProps) {
  return (
    <nav className="studio-rail" aria-label={SHELL_WORDS.steps}>
      <ol>
        {steps.map((step, index) => {
          const { label } = STEP_WORDS[step.id];
          return (
            <li key={step.id} data-state={step.state}>
              <button
                type="button"
                aria-current={step.state === "current" ? "step" : undefined}
                disabled={step.state === "locked"}
                onClick={() => onGo(step.id)}
              >
                <span className="studio-rail__mark" aria-hidden="true">
                  {step.state === "done" ? "\u2713" : index + 1}
                </span>
                <span className="studio-rail__label">{label}</span>
                {step.state === "done" ? <span className="sr-only">, {SHELL_WORDS.done}</span> : null}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** On a phone: one line with the step's name and a bar that fills as you go. */
export function StepProgress({ steps }: { steps: RailStep[] }) {
  const index = Math.max(
    0,
    steps.findIndex((step) => step.state === "current"),
  );
  const current = steps[index];
  if (!current) return null;
  const text = SHELL_WORDS.progress(index + 1, steps.length, STEP_WORDS[current.id].label);
  return (
    <div className="studio-progress">
      <p className="studio-progress__text">{text}</p>
      <div
        className="studio-progress__bar"
        role="progressbar"
        aria-label={text}
        aria-valuemin={1}
        aria-valuemax={steps.length}
        aria-valuenow={index + 1}
      >
        <span style={{ inlineSize: `${((index + 1) / steps.length) * 100}%` }} />
      </div>
    </div>
  );
}
