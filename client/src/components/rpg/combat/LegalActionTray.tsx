import type { CombatLegalAction, DirectCombatPowerCandidate, UseConsumableLegalAction } from "@velvet/contracts";
import { useEffect, useMemo, useState } from "react";
import { chaseLabel, isThrownAttack } from "./combatActionLabels";

export interface LegalActionTrayProps {
  legalActions: readonly CombatLegalAction[];
  combatantLabels?: ReadonlyMap<string, string>;
  disabled?: boolean;
  busy?: boolean;
  onSubmit: (action: CombatLegalAction, targetIds: string[]) => void;
  consumableActions?: readonly UseConsumableLegalAction[];
  onUseConsumable?: (action: UseConsumableLegalAction) => void;
  powerActions?: readonly DirectCombatPowerCandidate[];
  onUsePower?: (action: DirectCombatPowerCandidate) => void;
}

const supportedKinds = [
  "attack",
  "flee",
  "end-turn",
  "stabilize",
  "death-save",
  "grapple",
  "escape-grapple",
  "shove",
  "stand-up",
  "dash",
  "disengage",
  "help",
  "hide",
  "ready",
] as const;
type SupportedKind = (typeof supportedKinds)[number];
const supported = (action: CombatLegalAction): action is CombatLegalAction & { kind: SupportedKind } =>
  (supportedKinds as readonly string[]).includes(action.kind);
const actionLabel = (kind: SupportedKind) =>
  ({
    attack: "Attack",
    flee: "Flee",
    "end-turn": "End turn",
    stabilize: "Tend",
    "death-save": "Fight to stay alive",
    grapple: "Grab",
    "escape-grapple": "Break free",
    shove: "Shove",
    "stand-up": "Stand up",
    dash: "Dash",
    disengage: "Back away",
    help: "Help",
    hide: "Hide",
    ready: "Wait and react",
  })[kind];
const actionExplanation = (kind: SupportedKind) =>
  ({
    attack: "The game rolls to see whether you hit, and how hard.",
    flee: "The game decides whether you get away.",
    "end-turn": "Your turn ends, and the next one begins.",
    stabilize: "Choose a fallen friend to keep alive.",
    "death-save": "The game rolls for you. Three good rolls and you are out of danger.",
    grapple: "Try to grab hold of them: your strength against theirs.",
    "escape-grapple": "Try to break their hold: your strength or nimbleness against theirs.",
    shove: "Try to push them to the ground: your strength against theirs.",
    "stand-up": "Uses half your moving to get back on your feet. You can still act.",
    dash: "Lets you move twice as far this turn.",
    disengage: "Lets you step away without giving them a free hit.",
    help: "Gives a friend a better chance on their next attack.",
    hide: "The game rolls to see whether you stay unseen.",
    ready: "Choose something to do later. It happens by itself when the moment comes, before your next turn.",
  })[kind];

/**
 * Builds every control from the current server allowlist. Unsupported protocol
 * kinds are structurally absent until the action resolution contract supports them.
 */
export function LegalActionTray({
  legalActions,
  consumableActions = [],
  powerActions = [],
  combatantLabels = new Map(),
  disabled = false,
  busy = false,
  onSubmit,
  onUseConsumable,
  onUsePower,
}: LegalActionTrayProps) {
  const actions = useMemo(() => legalActions.filter(supported), [legalActions]);
  const labelOf = (action: CombatLegalAction & { kind: SupportedKind }) =>
    chaseLabel(action, combatantLabels) ?? (isThrownAttack(action) ? "Throw weapon" : actionLabel(action.kind));
  const explain = (action: CombatLegalAction & { kind: SupportedKind }) =>
    chaseLabel(action, combatantLabels)
      ? "Too far away to strike this turn. Uses your action to run as close as you can get."
      : actionExplanation(action.kind);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [targetId, setTargetId] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [reviewingPower, setReviewingPower] = useState<DirectCombatPowerCandidate | null>(null);
  const selected = actions.find((action) => action.legalActionId === selectedId) ?? null;

  useEffect(() => {
    if (selectedId && !actions.some((action) => action.legalActionId === selectedId)) {
      setSelectedId(null);
      setTargetId(null);
      setReviewing(false);
    }
  }, [actions, selectedId]);
  useEffect(() => {
    if (reviewingPower && !powerActions.some((action) => action.legalActionId === reviewingPower.legalActionId))
      setReviewingPower(null);
  }, [powerActions, reviewingPower]);
  const powerTargetLabel = (action: DirectCombatPowerCandidate) =>
    combatantLabels.get(action.targetCombatantId) ?? action.target ?? action.targetCombatantId;

  const requiresTarget =
    selected?.kind === "attack" ||
    selected?.kind === "stabilize" ||
    selected?.kind === "grapple" ||
    selected?.kind === "escape-grapple" ||
    selected?.kind === "shove" ||
    selected?.kind === "stand-up" ||
    selected?.kind === "help";
  const validSelection =
    Boolean(selected) && (!requiresTarget || (targetId !== null && selected.targetIds.includes(targetId)));
  function choose(action: (typeof actions)[number]) {
    setSelectedId(action.legalActionId);
    setTargetId(null);
    setReviewing(false);
  }

  return (
    <aside className="legal-action-tray" aria-labelledby="legal-actions-heading">
      <div className="legal-action-heading">
        <div>
          <p className="eyebrow">This turn</p>
          <h2 id="legal-actions-heading">Your actions</h2>
        </div>
        {busy && <span role="status">Acting…</span>}
      </div>
      {actions.length === 0 && consumableActions.length === 0 && powerActions.length === 0 ? (
        <p className="combat-empty">There is nothing you can do this turn.</p>
      ) : (
        <>
          <div className="legal-action-buttons" role="group" aria-label="Choose a move">
            {actions.map((action) => (
              <button
                key={action.legalActionId}
                type="button"
                className={action.legalActionId === selectedId ? "is-selected" : ""}
                aria-pressed={action.legalActionId === selectedId}
                disabled={disabled || busy}
                onClick={() => choose(action)}
              >
                {labelOf(action)}
              </button>
            ))}
          </div>
          {consumableActions.length > 0 && (
            <section aria-labelledby="consumable-actions-heading">
              <h3 id="consumable-actions-heading">Items</h3>
              <div className="legal-action-buttons">
                {consumableActions.map((action) => (
                  <button
                    key={action.legalActionId}
                    type="button"
                    disabled={disabled || busy || !onUseConsumable}
                    onClick={() => onUseConsumable?.(action)}
                  >
                    Use {action.item.definitionId} on{" "}
                    {combatantLabels.get(action.target.combatantId) ?? action.target.combatantId}
                  </button>
                ))}
              </div>
              <p className="combat-restriction">Uses one. Takes your {consumableActions[0]?.actionCost}.</p>
            </section>
          )}
          {powerActions.length > 0 && (
            <section aria-labelledby="power-actions-heading">
              <h3 id="power-actions-heading">Powers</h3>
              <div className="legal-action-buttons">
                {powerActions.map((action) => (
                  <button
                    key={action.legalActionId}
                    type="button"
                    aria-pressed={reviewingPower?.legalActionId === action.legalActionId}
                    className={reviewingPower?.legalActionId === action.legalActionId ? "is-selected" : ""}
                    disabled={disabled || busy || !onUsePower}
                    onClick={() => setReviewingPower(action)}
                  >
                    Use {action.powerName} on {powerTargetLabel(action)}
                  </button>
                ))}
              </div>
              <p className="combat-restriction">These are the powers you can use now, and who on.</p>
            </section>
          )}
          {reviewingPower && (
            <section className="action-review" aria-labelledby="power-review-heading">
              <h3 id="power-review-heading">Check the power</h3>
              <dl>
                <div>
                  <dt>Power</dt>
                  <dd>{reviewingPower.powerName}</dd>
                </div>
                <div>
                  <dt>Aimed at</dt>
                  <dd>
                    <bdi dir="auto">{powerTargetLabel(reviewingPower)}</bdi>
                  </dd>
                </div>
                <div>
                  <dt>Cost</dt>
                  <dd>{reviewingPower.cost ?? "Nothing"}</dd>
                </div>
                <div>
                  <dt>What happens</dt>
                  <dd>The game works out what the power does.</dd>
                </div>
              </dl>
              <div className="button-row">
                <button
                  type="button"
                  className="primary"
                  disabled={disabled || busy || !onUsePower}
                  onClick={() => {
                    onUsePower?.(reviewingPower);
                    setReviewingPower(null);
                  }}
                >
                  Confirm power
                </button>
                <button type="button" className="ghost" disabled={busy} onClick={() => setReviewingPower(null)}>
                  Choose again
                </button>
              </div>
            </section>
          )}
          {selected && requiresTarget && (
            <fieldset className="legal-targets">
              <legend>{selected.kind === "stabilize" ? "Fallen friends you can tend" : "Who you can aim at"}</legend>
              {selected.targetIds.length === 0 ? (
                <p className="combat-restriction">There is nobody to aim this at right now.</p>
              ) : (
                selected.targetIds.map((id) => (
                  <label key={id}>
                    <input
                      type="radio"
                      name={`target-${selected.legalActionId}`}
                      checked={targetId === id}
                      disabled={disabled || busy}
                      onChange={() => {
                        setTargetId(id);
                        setReviewing(false);
                      }}
                    />
                    <span>
                      <bdi dir="auto">{combatantLabels.get(id) ?? "Someone"}</bdi>
                    </span>
                  </label>
                ))
              )}
            </fieldset>
          )}
          {selected && <p className="combat-restriction">{explain(selected)}</p>}
          {selected && !requiresTarget && selected.targetIds.length > 0 && (
            <p className="combat-restriction" role="alert">
              This move cannot be used from here.
            </p>
          )}
          {!reviewing && (
            <button
              type="button"
              className="primary legal-review-button"
              disabled={
                disabled || busy || !validSelection || Boolean(selected && !requiresTarget && selected.targetIds.length)
              }
              onClick={() => setReviewing(true)}
            >
              Review action
            </button>
          )}
          {reviewing && selected && (
            <section className="action-review" aria-labelledby="action-review-heading">
              <h3 id="action-review-heading">Check your move</h3>
              <dl>
                <div>
                  <dt>Move</dt>
                  <dd>{labelOf(selected)}</dd>
                </div>
                <div>
                  <dt>Aimed at</dt>
                  <dd>{targetId ? <bdi dir="auto">{combatantLabels.get(targetId) ?? "Someone"}</bdi> : "Nobody"}</dd>
                </div>
                <div>
                  <dt>Cost</dt>
                  <dd>{selected.cost ?? "Not given"}</dd>
                </div>
                <div>
                  <dt>What happens</dt>
                  <dd>{explain(selected)}</dd>
                </div>
              </dl>
              <div className="button-row">
                <button
                  type="button"
                  className="primary"
                  disabled={disabled || busy || !validSelection}
                  onClick={() => onSubmit(selected, targetId ? [targetId] : [])}
                >
                  Do it
                </button>
                <button type="button" className="ghost" disabled={busy} onClick={() => setReviewing(false)}>
                  Choose again
                </button>
              </div>
            </section>
          )}
        </>
      )}
    </aside>
  );
}
