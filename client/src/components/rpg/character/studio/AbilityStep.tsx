import { useEffect, useState } from "react";
import { CHARACTER_BUILDER_POINT_BUY_BUDGET, characterBuilderPointBuyCost } from "@velvet/contracts";
import { signed } from "../../play/sheet/sheetWords";
import { OptionCardGroup } from "./OptionCardGroup";
import { rankedStandardArray } from "./studioSteps";
import type { StudioChange, StudioDraft, StudioPreviewEntry } from "./studioTypes";
import { ABILITY_WORDS, abilityName, abilityUse } from "./studioWords";

export interface AbilityStepProps {
  draft: StudioDraft;
  /** The preview of the draft as it is: scores with the ancestry's gifts. */
  current: StudioPreviewEntry | undefined;
  onApply: (change: StudioChange, label: string) => void;
  /** Rolls new scores; only for a hero whose scores were rolled. */
  onReroll?: () => Promise<unknown>;
  /** Whether rolling can be chosen for this hero. */
  canRoll: boolean;
  disabled?: boolean;
}

type Method = "standard-array" | "point-buy" | "server-roll" | "manual";
type Scores = Record<string, number>;
const cost = (scores: Scores) => characterBuilderPointBuyCost(scores as never);

/** Abilities: share out a fixed set by swapping, spend points, or roll. */
export function AbilityStep({ draft, current, onApply, onReroll, canRoll, disabled = false }: AbilityStepProps) {
  const method = draft.allocation.method as Method;
  const saved = draft.allocation.scores as Scores;
  const ids = Object.keys(saved);
  const [picked, setPicked] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [points, setPoints] = useState<Scores>(saved);
  const [rolling, setRolling] = useState(false);
  const savedKey = JSON.stringify(saved);
  useEffect(() => {
    setPoints(JSON.parse(savedKey) as Scores);
    setPicked(null);
  }, [savedKey, method]);

  const methods = (["standard-array", "point-buy", "server-roll"] as const).filter(
    (id) => id !== "server-roll" || canRoll || method === "server-roll",
  );
  const chooseMethod = (next: string) => {
    if (next === method) return;
    if (next === "server-roll") {
      void roll();
      return;
    }
    const keep = next === "point-buy" && cost(saved) === CHARACTER_BUILDER_POINT_BUY_BUDGET;
    const scores = keep ? saved : rankedStandardArray(saved);
    onApply(
      { allocation: { method: next as "standard-array" | "point-buy", scores } as StudioChange["allocation"] },
      `Abilities: ${ABILITY_WORDS.methods[next as "standard-array"].title.toLowerCase()}`,
    );
  };
  const roll = async () => {
    if (!onReroll || rolling) return;
    setRolling(true);
    try {
      await onReroll();
    } finally {
      setRolling(false);
    }
  };
  const swapWith = (id: string) => {
    if (!picked) {
      setPicked(id);
      setMessage(ABILITY_WORDS.picked(abilityName(id)));
      return;
    }
    if (picked === id) {
      setPicked(null);
      setMessage("");
      return;
    }
    const scores = { ...saved, [picked]: saved[id]!, [id]: saved[picked]! };
    const words = ABILITY_WORDS.swapped(abilityName(picked), abilityName(id));
    setPicked(null);
    setMessage(words);
    onApply({ allocation: { method: "standard-array", scores } as StudioChange["allocation"] }, words);
  };
  const spent = cost(points);
  const left = spent === null ? 0 : CHARACTER_BUILDER_POINT_BUY_BUDGET - spent;
  const step = (id: string, by: 1 | -1) => {
    const next = { ...points, [id]: points[id]! + by };
    const nextCost = cost(next);
    if (nextCost === null || nextCost > CHARACTER_BUILDER_POINT_BUY_BUDGET) return;
    setPoints(next);
    if (nextCost === CHARACTER_BUILDER_POINT_BUY_BUDGET)
      onApply(
        { allocation: { method: "point-buy", scores: next } as StudioChange["allocation"] },
        `${by > 0 ? "Raised" : "Lowered"} ${abilityName(id)}`,
      );
  };
  const canRaise = (id: string) => {
    const next = cost({ ...points, [id]: points[id]! + 1 });
    return next !== null && next <= CHARACTER_BUILDER_POINT_BUY_BUDGET;
  };

  return (
    <div className="studio-abilities">
      <h3 id="studio-ability-method" className="sr-only">
        How to set your abilities
      </h3>
      <OptionCardGroup
        labelledBy="studio-ability-method"
        size="compact"
        commitDelay={0}
        disabled={disabled || rolling}
        value={method === "manual" ? null : method}
        onChange={chooseMethod}
        options={methods.map((id) => ({
          value: id,
          title: ABILITY_WORDS.methods[id].title,
          line: ABILITY_WORDS.methods[id].line,
        }))}
      />
      {method === "standard-array" ? <p className="studio-hint">{ABILITY_WORDS.swapHint}</p> : null}
      {method === "point-buy" ? (
        <p className="studio-hint" aria-live="polite">
          {ABILITY_WORDS.pointsLeft(left)} {left !== 0 ? ABILITY_WORDS.spendAll : ""}
        </p>
      ) : null}
      <ul className="studio-scores">
        {ids.map((id) => {
          const name = abilityName(id);
          const score = method === "point-buy" ? points[id]! : saved[id]!;
          const final = current?.finalScores?.[id];
          const modifier = current?.derived?.abilityModifiers?.[id];
          return (
            <li key={id} className="studio-score" data-picked={picked === id || undefined}>
              <span className="studio-score__name">{name}</span>
              <span className="studio-score__use">{abilityUse(id)}</span>
              <span className="studio-score__value">
                {method === "standard-array" ? (
                  <button
                    type="button"
                    className="studio-score__swap"
                    aria-pressed={picked === id}
                    aria-label={`${name} ${score}`}
                    disabled={disabled}
                    onClick={() => swapWith(id)}
                  >
                    {score}
                  </button>
                ) : method === "point-buy" ? (
                  <span className="studio-stepper">
                    <button
                      type="button"
                      aria-label={ABILITY_WORDS.lower(name)}
                      disabled={disabled || score <= 8}
                      onClick={() => step(id, -1)}
                    >
                      {"\u2212"}
                    </button>
                    <output aria-label={name}>{score}</output>
                    <button
                      type="button"
                      aria-label={ABILITY_WORDS.raise(name)}
                      disabled={disabled || !canRaise(id)}
                      onClick={() => step(id, 1)}
                    >
                      +
                    </button>
                  </span>
                ) : (
                  <span className="studio-score__fixed">{score}</span>
                )}
              </span>
              <span className="studio-score__final">
                {final !== undefined && final !== score ? ABILITY_WORDS.withAncestry(final) : null}
                {modifier !== undefined ? <span> · adds {signed(modifier)} to rolls</span> : null}
              </span>
            </li>
          );
        })}
      </ul>
      {method === "server-roll" && onReroll ? (
        <button type="button" className="studio-secondary" disabled={disabled || rolling} onClick={() => void roll()}>
          {rolling ? ABILITY_WORDS.rolling : ABILITY_WORDS.rollAgain}
        </button>
      ) : null}
      <p className="sr-only" role="status">
        {message}
      </p>
    </div>
  );
}
