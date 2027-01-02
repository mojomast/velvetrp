import { useEffect, useMemo, useRef, useState } from "react";
import type { CampaignHistoryHttpPublicReceiptResponse } from "@velvet/contracts";

/** Public mechanics link retained by an adventure turn. */
export interface MechanicReceiptLink {
  commandId: string;
  proposalId: string | null;
  linkedAt: string;
}

/** Narrow role-safe receipt reader used by mechanic receipt cards. */
export interface MechanicReceiptApi {
  getCampaignCommandReceipt: (
    campaignId: string,
    commandId: string,
  ) => Promise<CampaignHistoryHttpPublicReceiptResponse>;
}

/** Props for durable, deduplicated mechanic receipt rendering. */
export interface MechanicReceiptCardProps {
  campaignId: string;
  links: readonly MechanicReceiptLink[];
  api: MechanicReceiptApi;
  /** Renders each committed mechanic as one dense line instead of a full definition list. */
  compact?: boolean;
  /** Titles and messages in the words of the play screen. */
  plain?: boolean;
}

type Receipt = CampaignHistoryHttpPublicReceiptResponse["receipt"];

/**
 * Public `attempt` receipt: a declared action ruled by the server. Defined locally because the
 * shared contract may not include `attempt` yet; keep it in step with the contract when it lands.
 */
export interface AttemptReceipt {
  kind: "attempt";
  summary: string;
  ruling: string;
  check: {
    ability: string;
    skill: string | null;
    difficulty: string;
    dc: number;
    total: number;
    outcome: string;
  } | null;
  effects: string[];
  occurredAt: string;
}

/** Runtime check for an `attempt` receipt, so an unknown or malformed payload never renders as one. */
export function isAttemptReceipt(value: unknown): value is AttemptReceipt {
  if (!value || typeof value !== "object") return false;
  const receipt = value as Record<string, unknown>;
  if (
    receipt.kind !== "attempt" ||
    typeof receipt.summary !== "string" ||
    typeof receipt.ruling !== "string" ||
    typeof receipt.occurredAt !== "string" ||
    !Array.isArray(receipt.effects) ||
    !receipt.effects.every((effect) => typeof effect === "string") ||
    !("check" in receipt)
  )
    return false;
  if (receipt.check === null) return true;
  if (!receipt.check || typeof receipt.check !== "object") return false;
  const check = receipt.check as Record<string, unknown>;
  return (
    typeof check.ability === "string" &&
    (check.skill === null || typeof check.skill === "string") &&
    typeof check.difficulty === "string" &&
    typeof check.dc === "number" &&
    typeof check.total === "number" &&
    typeof check.outcome === "string"
  );
}

/** A narrow success is stored as `partial`; players read what it means. */
export const attemptOutcomeLabel = (outcome: string): string => (outcome === "partial" ? "success at a cost" : outcome);

type LoadIdentity = { campaignId: string; api: MechanicReceiptApi; commandId: string };
type Load = LoadIdentity &
  ({ state: "loading" } | { state: "error" } | { state: "ready"; receipt: Receipt | AttemptReceipt });

type CombatReceipt = Extract<Receipt, { kind: "combat" }>;

function combatActionLabel(action: CombatReceipt["action"]): string {
  const labels: Record<string, string> = {
    attack: "Attack",
    flee: "Flee",
    "end-turn": "End turn",
    "death-save": "Death save",
    dash: "Dash",
    disengage: "Disengage",
    hide: "Hide",
    ready: "Ready",
    grapple: "Grapple",
    shove: "Shove",
    help: "Help",
    stabilize: "Stabilize",
    "stand-up": "Stand up",
    "escape-grapple": "Escape grapple",
  };
  return labels[action] ?? action;
}

function contestLabel(contest: "grapple" | "escape-grapple" | "shove"): string {
  return contest === "grapple" ? "Grapple" : contest === "shove" ? "Shove" : "Escape grapple";
}

function CombatOutcome({ outcome }: { outcome: CombatReceipt["outcome"] }) {
  switch (outcome.kind) {
    case "damage":
      return (
        <>
          <div>
            <dt>Outcome</dt>
            <dd>
              {outcome.hit
                ? `${outcome.critical ? "Critical " : ""}${outcome.applied} ${outcome.damageType} damage`
                : "Miss"}
            </dd>
          </div>
          <div>
            <dt>Target condition</dt>
            <dd>
              {outcome.hitPointsAfter} HP, {outcome.statusAfter}
            </dd>
          </div>
        </>
      );
    case "status":
      return (
        <div>
          <dt>Outcome</dt>
          <dd>Fled</dd>
        </div>
      );
    case "survival":
      return (
        <>
          <div>
            <dt>Death saves</dt>
            <dd>
              {outcome.successes} success{outcome.successes === 1 ? "" : "es"}, {outcome.failures} failure
              {outcome.failures === 1 ? "" : "s"}
            </dd>
          </div>
          <div>
            <dt>Target condition</dt>
            <dd>
              {outcome.hitPointsAfter !== undefined ? `${outcome.hitPointsAfter} HP, ` : ""}
              {outcome.statusAfter}
            </dd>
          </div>
        </>
      );
    case "contest":
      return (
        <>
          <div>
            <dt>Contest</dt>
            <dd>
              {contestLabel(outcome.contest)} {outcome.attackerRoll} vs {outcome.defenderRoll}
            </dd>
          </div>
          <div>
            <dt>Result</dt>
            <dd>{outcome.success ? (outcome.condition ? `Success — ${outcome.condition}` : "Success") : "Failure"}</dd>
          </div>
        </>
      );
    case "stand-up":
      return (
        <div>
          <dt>Outcome</dt>
          <dd>Stood up from prone ({outcome.movementCostFeet} ft of movement)</dd>
        </div>
      );
    case "none":
      return (
        <div>
          <dt>Outcome</dt>
          <dd>No direct target outcome</dd>
        </div>
      );
  }
}

function AttemptBody({ receipt }: { receipt: AttemptReceipt }) {
  return (
    <dl>
      <div>
        <dt>Attempt</dt>
        <dd>{receipt.summary}</dd>
      </div>
      <div>
        <dt>Ruling</dt>
        <dd>{receipt.ruling}</dd>
      </div>
      {receipt.check && (
        <div>
          <dt>Check</dt>
          <dd>
            {receipt.check.skill ?? receipt.check.ability} ({receipt.check.ability}) · total {receipt.check.total} vs DC{" "}
            {receipt.check.dc} ({receipt.check.difficulty}) · {attemptOutcomeLabel(receipt.check.outcome)}
          </dd>
        </div>
      )}
      {receipt.effects.length > 0 && (
        <div>
          <dt>Consequences</dt>
          <dd>
            <ul>
              {receipt.effects.map((effect, index) => (
                <li key={index}>{effect}</li>
              ))}
            </ul>
          </dd>
        </div>
      )}
      <div>
        <dt>Committed at</dt>
        <dd>
          <time dateTime={receipt.occurredAt}>{new Date(receipt.occurredAt).toLocaleString()}</time>
        </dd>
      </div>
    </dl>
  );
}

function ReceiptBody({ receipt }: { receipt: Receipt | AttemptReceipt }) {
  if (isAttemptReceipt(receipt)) return <AttemptBody receipt={receipt} />;
  if ((receipt as { kind?: unknown }).kind === "attempt") return <p>Attempt details could not be displayed.</p>;
  if (receipt.kind === "progression")
    return (
      <dl>
        <div>
          <dt>Character progression</dt>
          <dd>{receipt.className}</dd>
        </div>
        <div>
          <dt>Level</dt>
          <dd>
            {receipt.levelBefore} → {receipt.levelAfter}
          </dd>
        </div>
        {receipt.features.length > 0 && (
          <div>
            <dt>Features gained</dt>
            <dd>{receipt.features.join(", ")}</dd>
          </div>
        )}
        {receipt.resources.map((resource, index) => (
          <div key={index}>
            <dt>{resource.label}</dt>
            <dd>
              {resource.before} → {resource.after}
            </dd>
          </div>
        ))}
        <div>
          <dt>Progression revision</dt>
          <dd>
            {receipt.revisionBefore} → {receipt.revisionAfter}
          </dd>
        </div>
        <div>
          <dt>Committed at</dt>
          <dd>
            <time dateTime={receipt.occurredAt}>{new Date(receipt.occurredAt).toLocaleString()}</time>
          </dd>
        </div>
      </dl>
    );
  if (receipt.kind === "quest-lifecycle")
    return (
      <dl>
        <div>
          <dt>Quest action</dt>
          <dd>{receipt.action}</dd>
        </div>
        <div>
          <dt>Quest</dt>
          <dd>{receipt.questTitle}</dd>
        </div>
        <div>
          <dt>Status</dt>
          <dd>
            {receipt.statusBefore} → {receipt.statusAfter}
          </dd>
        </div>
        {receipt.reward && (
          <>
            <div>
              <dt>Reward</dt>
              <dd>
                {receipt.reward.amount === null
                  ? receipt.reward.label
                  : `${receipt.reward.amount} ${receipt.reward.kind} (${receipt.reward.label})`}
              </dd>
            </div>
            <div>
              <dt>Recipient</dt>
              <dd>{receipt.reward.recipient}</dd>
            </div>
          </>
        )}
        <div>
          <dt>Quest revision</dt>
          <dd>
            {receipt.revisionBefore} → {receipt.revisionAfter}
          </dd>
        </div>
        <div>
          <dt>Committed at</dt>
          <dd>
            <time dateTime={receipt.occurredAt}>{new Date(receipt.occurredAt).toLocaleString()}</time>
          </dd>
        </div>
      </dl>
    );
  if (receipt.kind === "combat-power")
    return (
      <dl>
        <div>
          <dt>Combat power</dt>
          <dd>{receipt.powerName}</dd>
        </div>
        <div>
          <dt>Target</dt>
          <dd>{receipt.target}</dd>
        </div>
        <div>
          <dt>Cost</dt>
          <dd>One {receipt.actionCost}</dd>
        </div>
        {receipt.costs.map((cost, index) => (
          <div key={`cost-${index}`}>
            <dt>{cost.label}</dt>
            <dd>
              {cost.before} → {cost.after}
            </dd>
          </div>
        ))}
        {receipt.outcomes.map((outcome, index) => (
          <div key={index}>
            <dt>{outcome.kind}</dt>
            <dd>
              {outcome.kind === "damage"
                ? `${outcome.roll.total} rolled, ${outcome.applied} ${outcome.damageType} damage (${outcome.adjustment})`
                : outcome.kind === "healing"
                  ? `${outcome.roll.total} rolled, ${outcome.applied} healing`
                  : outcome.kind === "temporary-hit-points"
                    ? `${outcome.roll.total} rolled, ${outcome.granted} temporary hit points`
                    : `${outcome.effect}${outcome.replacedConcentration ? "; concentration replaced" : ""}`}
            </dd>
          </div>
        ))}
        {receipt.concentration && (
          <div>
            <dt>Concentration</dt>
            <dd>Active</dd>
          </div>
        )}
        <div>
          <dt>Round</dt>
          <dd>
            {receipt.roundBefore} → {receipt.roundAfter}
          </dd>
        </div>
        <div>
          <dt>Combat revision</dt>
          <dd>
            {receipt.revisionBefore} → {receipt.revisionAfter}
          </dd>
        </div>
        <div>
          <dt>Committed at</dt>
          <dd>
            <time dateTime={receipt.occurredAt}>{new Date(receipt.occurredAt).toLocaleString()}</time>
          </dd>
        </div>
      </dl>
    );
  if (receipt.kind === "combat-consumable")
    return (
      <dl>
        <div>
          <dt>Combat item</dt>
          <dd>
            {receipt.quantity} {receipt.itemName}
          </dd>
        </div>
        <div>
          <dt>Target</dt>
          <dd>{receipt.target}</dd>
        </div>
        <div>
          <dt>Cost</dt>
          <dd>One {receipt.actionCost}</dd>
        </div>
        {receipt.outcomes.map((outcome, index) => (
          <div key={index}>
            <dt>{outcome.kind}</dt>
            <dd>
              {outcome.kind === "damage"
                ? `${outcome.roll && typeof outcome.roll === "object" && "total" in outcome.roll ? outcome.roll.total : "Server"} rolled, ${outcome.applied} ${outcome.damageType} damage (${outcome.adjustment})`
                : outcome.kind === "healing"
                  ? `${outcome.roll && typeof outcome.roll === "object" && "total" in outcome.roll ? outcome.roll.total : "Server"} rolled, ${outcome.applied} healing`
                  : `${outcome.resource}: ${outcome.before ?? "unknown"} → ${outcome.after ?? "unknown"}`}
            </dd>
          </div>
        ))}
        <div>
          <dt>Round</dt>
          <dd>
            {receipt.roundBefore} → {receipt.roundAfter}
          </dd>
        </div>
        <div>
          <dt>Combat revision</dt>
          <dd>
            {receipt.revisionBefore} → {receipt.revisionAfter}
          </dd>
        </div>
        <div>
          <dt>Committed at</dt>
          <dd>
            <time dateTime={receipt.occurredAt}>{new Date(receipt.occurredAt).toLocaleString()}</time>
          </dd>
        </div>
      </dl>
    );
  if (receipt.kind === "commerce")
    return (
      <dl>
        <div>
          <dt>Vendor commerce</dt>
          <dd>{receipt.action}</dd>
        </div>
        <div>
          <dt>Vendor</dt>
          <dd>
            {receipt.vendorLabel} at {receipt.shopLabel}
          </dd>
        </div>
        <div>
          <dt>Item</dt>
          <dd>
            {receipt.quantity} {receipt.itemLabel}
          </dd>
        </div>
        <div>
          <dt>Price</dt>
          <dd>
            {receipt.priceMinorUnits} {receipt.currencyLabel}
          </dd>
        </div>
        <div>
          <dt>Wallet</dt>
          <dd>
            {receipt.balanceBefore} → {receipt.balanceAfter}
          </dd>
        </div>
        <div>
          <dt>Commerce revision</dt>
          <dd>
            {receipt.revisionBefore} → {receipt.revisionAfter}
          </dd>
        </div>
        <div>
          <dt>Committed at</dt>
          <dd>
            <time dateTime={receipt.occurredAt}>{new Date(receipt.occurredAt).toLocaleString()}</time>
          </dd>
        </div>
      </dl>
    );
  if (receipt.kind === "power")
    return (
      <dl>
        <div>
          <dt>Power used</dt>
          <dd>{receipt.powerName}</dd>
        </div>
        <div>
          <dt>Targets</dt>
          <dd>{receipt.targets.join(", ")}</dd>
        </div>
        {receipt.costs.map((cost, index) => (
          <div key={`cost-${index}`}>
            <dt>{cost.label}</dt>
            <dd>
              {cost.before} → {cost.after}
            </dd>
          </div>
        ))}
        {receipt.stateDeltas.map((delta, index) => (
          <div key={`delta-${index}`}>
            <dt>{delta.actor}</dt>
            <dd>{delta.before === null ? delta.change : `${delta.change}: ${delta.before} → ${delta.after}`}</dd>
          </div>
        ))}
        {receipt.concentration && (
          <div>
            <dt>Concentration</dt>
            <dd>Active</dd>
          </div>
        )}
        <div>
          <dt>Power revision</dt>
          <dd>
            {receipt.revisionBefore} → {receipt.revisionAfter}
          </dd>
        </div>
        <div>
          <dt>Committed at</dt>
          <dd>
            <time dateTime={receipt.occurredAt}>{new Date(receipt.occurredAt).toLocaleString()}</time>
          </dd>
        </div>
      </dl>
    );
  if (receipt.kind === "rest")
    return (
      <dl>
        <div>
          <dt>Rest completed</dt>
          <dd>{receipt.restName}</dd>
        </div>
        {receipt.recovery.map((delta, index) => (
          <div key={index}>
            <dt>{delta.label}</dt>
            <dd>
              {delta.before} → {delta.after}
            </dd>
          </div>
        ))}
        <div>
          <dt>Rest revision</dt>
          <dd>
            {receipt.revisionBefore} → {receipt.revisionAfter}
          </dd>
        </div>
        <div>
          <dt>Committed at</dt>
          <dd>
            <time dateTime={receipt.occurredAt}>{new Date(receipt.occurredAt).toLocaleString()}</time>
          </dd>
        </div>
      </dl>
    );
  if (receipt.kind === "inventory")
    return (
      <dl>
        <div>
          <dt>Inventory action</dt>
          <dd>{receipt.action}</dd>
        </div>
        <div>
          <dt>Item</dt>
          <dd>
            {receipt.quantity} {receipt.itemLabel}
          </dd>
        </div>
        {receipt.slot && (
          <div>
            <dt>Slot</dt>
            <dd>{receipt.slot}</dd>
          </div>
        )}
        {receipt.recipient && (
          <div>
            <dt>Recipient</dt>
            <dd>{receipt.recipient}</dd>
          </div>
        )}
        {receipt.healing && (
          <div>
            <dt>Healing</dt>
            <dd>
              {receipt.healing.applied} hit points ({receipt.healing.healthBefore} → {receipt.healing.healthAfter},
              rolled {receipt.healing.rolled})
            </dd>
          </div>
        )}
        <div>
          <dt>Inventory revision</dt>
          <dd>
            {receipt.revisionBefore} → {receipt.revisionAfter}
          </dd>
        </div>
        <div>
          <dt>Committed at</dt>
          <dd>
            <time dateTime={receipt.occurredAt}>{new Date(receipt.occurredAt).toLocaleString()}</time>
          </dd>
        </div>
      </dl>
    );
  if (receipt.kind === "check")
    return (
      <dl>
        <div>
          <dt>{receipt.checkKind === "skill" ? "Skill check" : "Ability check"}</dt>
          <dd>
            {receipt.skill ?? receipt.ability} ({receipt.ability})
          </dd>
        </div>
        <div>
          <dt>Roll</dt>
          <dd>
            {receipt.rolls.map((roll, index) => (
              <span className={roll.kept ? "kept-term" : "discarded-term"} key={index}>
                {roll.value} — {roll.kept ? "kept" : "discarded"}
              </span>
            ))}
          </dd>
        </div>
        <div>
          <dt>Mode</dt>
          <dd>{receipt.mode}</dd>
        </div>
        <div>
          <dt>Ability modifier</dt>
          <dd>
            {receipt.abilityModifier >= 0 ? "+" : ""}
            {receipt.abilityModifier}
          </dd>
        </div>
        <div>
          <dt>Proficiency bonus</dt>
          <dd>{receipt.proficiencyBonus ? `+${receipt.proficiencyBonus}` : "Not proficient"}</dd>
        </div>
        <div>
          <dt>Total</dt>
          <dd>
            <strong>{receipt.total}</strong>
          </dd>
        </div>
        <div>
          <dt>Difficulty</dt>
          <dd>
            {receipt.difficulty} (DC {receipt.dc})
          </dd>
        </div>
        <div>
          <dt>Outcome</dt>
          <dd data-outcome={receipt.outcome}>{receipt.outcome === "success" ? "Success" : "Failure"}</dd>
        </div>
        <div>
          <dt>Committed at</dt>
          <dd>
            <time dateTime={receipt.occurredAt}>{new Date(receipt.occurredAt).toLocaleString()}</time>
          </dd>
        </div>
      </dl>
    );
  if (receipt.kind === "quest")
    return (
      <dl>
        <div>
          <dt>Quest progress</dt>
          <dd>{receipt.title}</dd>
        </div>
        <div>
          <dt>Objective</dt>
          <dd>{receipt.objectiveDescription}</dd>
        </div>
        <div>
          <dt>Progress</dt>
          <dd>
            {receipt.progressBefore} → {receipt.progressAfter} / {receipt.target}
          </dd>
        </div>
        <div>
          <dt>Objective status</dt>
          <dd>{receipt.objectiveCompleted ? "Completed" : "In progress"}</dd>
        </div>
        <div>
          <dt>Quest status</dt>
          <dd>{receipt.questCompleted ? "Completed" : "In progress"}</dd>
        </div>
        <div>
          <dt>Quest revision</dt>
          <dd>
            {receipt.revisionBefore} → {receipt.revisionAfter}
          </dd>
        </div>
        <div>
          <dt>Committed at</dt>
          <dd>
            <time dateTime={receipt.occurredAt}>{new Date(receipt.occurredAt).toLocaleString()}</time>
          </dd>
        </div>
      </dl>
    );
  if (receipt.kind === "travel")
    return (
      <dl>
        <div>
          <dt>Travel completed</dt>
          <dd>{receipt.destination}</dd>
        </div>
        <div>
          <dt>World travel revision</dt>
          <dd>
            {receipt.revisionBefore} → {receipt.revisionAfter}
          </dd>
        </div>
        <div>
          <dt>Committed at</dt>
          <dd>
            <time dateTime={receipt.occurredAt}>{new Date(receipt.occurredAt).toLocaleString()}</time>
          </dd>
        </div>
      </dl>
    );
  if (receipt.kind === "journey") {
    const completed = receipt.status === "completed";
    return (
      <dl>
        <div>
          <dt>Journey</dt>
          <dd>{completed ? `Travel → ${receipt.destination}` : `Travel interrupted at ${receipt.currentLocation}`}</dd>
        </div>
        <div>
          <dt>Origin</dt>
          <dd>{receipt.origin}</dd>
        </div>
        <div>
          <dt>{completed ? "Destination" : "Current location"}</dt>
          <dd>{completed ? receipt.destination : receipt.currentLocation}</dd>
        </div>
        <div>
          <dt>Legs traveled</dt>
          <dd>{receipt.legs}</dd>
        </div>
        <div>
          <dt>Elapsed time</dt>
          <dd>{receipt.elapsedMinutes} min</dd>
        </div>
        {receipt.interruption && (
          <div>
            <dt>Event</dt>
            <dd>{receipt.interruption.summary}</dd>
          </div>
        )}
        {!completed && (
          <div>
            <dt>Pending destination</dt>
            <dd>{receipt.destination}</dd>
          </div>
        )}
        {!completed && (
          <div>
            <dt>Continue</dt>
            <dd>Resume the journey to {receipt.destination}.</dd>
          </div>
        )}
        <div>
          <dt>World travel revision</dt>
          <dd>
            {receipt.revisionBefore} → {receipt.revisionAfter}
          </dd>
        </div>
        <div>
          <dt>Committed at</dt>
          <dd>
            <time dateTime={receipt.occurredAt}>{new Date(receipt.occurredAt).toLocaleString()}</time>
          </dd>
        </div>
      </dl>
    );
  }
  if (receipt.kind === "combat")
    return (
      <dl>
        <div>
          <dt>Combat update</dt>
          <dd>{combatActionLabel(receipt.action)}</dd>
        </div>
        <CombatOutcome outcome={receipt.outcome} />
        <div>
          <dt>Round</dt>
          <dd>
            {receipt.roundBefore} → {receipt.roundAfter}
          </dd>
        </div>
        <div>
          <dt>Committed at</dt>
          <dd>
            <time dateTime={receipt.occurredAt}>{new Date(receipt.occurredAt).toLocaleString()}</time>
          </dd>
        </div>
      </dl>
    );
  if (receipt.kind === "administration")
    return <p>This receipt contains campaign administration metadata, not a mechanic.</p>;

  // The top-level receipt discriminator is narrowed before mechanic-only event data is read.
  const event = receipt.event;
  return (
    <>
      {event.type === "actor_dice_rolled" && (
        <dl>
          <div>
            <dt>Expression</dt>
            <dd>{event.data.expression}</dd>
          </div>
          <div>
            <dt>Physical terms</dt>
            <dd>
              {event.data.terms.map((term, index) => (
                <span className={term.kept ? "kept-term" : "discarded-term"} key={index}>
                  {term.value} — {term.kept ? "kept" : "discarded"}
                </span>
              ))}
            </dd>
          </div>
          <div>
            <dt>Selection</dt>
            <dd>{event.data.normalized.selection.type}</dd>
          </div>
          <div>
            <dt>Modifier</dt>
            <dd>
              {event.data.modifier >= 0 ? "+" : ""}
              {event.data.modifier}
            </dd>
          </div>
          <div>
            <dt>Total</dt>
            <dd>
              <strong>{event.data.total}</strong>
            </dd>
          </div>
        </dl>
      )}
      {event.type === "actor_attribute_set" && (
        <dl>
          <div>
            <dt>Attribute</dt>
            <dd>Updated</dd>
          </div>
          <div>
            <dt>Authoritative delta</dt>
            <dd>
              {event.data.valueBefore} → {event.data.valueAfter}
            </dd>
          </div>
        </dl>
      )}
      {event.type === "actor_resource_initialized" && (
        <dl>
          <div>
            <dt>Resource initialized</dt>
            <dd>Recorded</dd>
          </div>
          <div>
            <dt>Current / maximum</dt>
            <dd>
              {event.data.current} / {event.data.max}
            </dd>
          </div>
        </dl>
      )}
      <dl>
        <div>
          <dt>Target / outcome</dt>
          <dd>Not recorded for this mechanic</dd>
        </div>
        <div>
          <dt>Modifier source</dt>
          <dd>Not recorded for this mechanic</dd>
        </div>
        <div>
          <dt>Campaign revision</dt>
          <dd>
            {receipt.revisionBefore} → {receipt.revisionAfter}
          </dd>
        </div>
        <div>
          <dt>Committed at</dt>
          <dd>
            <time dateTime={receipt.occurredAt}>{new Date(receipt.occurredAt).toLocaleString()}</time>
          </dd>
        </div>
      </dl>
    </>
  );
}

function combatOutcomeLine(outcome: CombatReceipt["outcome"]): string {
  switch (outcome.kind) {
    case "damage":
      return outcome.hit
        ? `${outcome.critical ? "critical " : ""}${outcome.applied} ${outcome.damageType} damage, ${outcome.hitPointsAfter} HP, ${outcome.statusAfter}`
        : `miss, ${outcome.hitPointsAfter} HP, ${outcome.statusAfter}`;
    case "status":
      return "fled";
    case "survival":
      return `${outcome.successes} success/${outcome.failures} fail, ${outcome.hitPointsAfter !== undefined ? `${outcome.hitPointsAfter} HP, ` : ""}${outcome.statusAfter}`;
    case "contest":
      return `${contestLabel(outcome.contest)} ${outcome.attackerRoll} vs ${outcome.defenderRoll} ${outcome.success ? "success" : "failure"}${outcome.condition ? ` — ${outcome.condition}` : ""}`;
    case "stand-up":
      return `stood up from prone (${outcome.movementCostFeet} ft)`;
    case "none":
      return "";
  }
}

/** One dense, factual line per committed mechanic for compact surfaces such as the replay. */
/** The same line for a player: the few rule words a newcomer would not know, said plainly. */
const plainNumbers = (line: string): string =>
  line
    .replace(/^Committed mechanic$/u, "Something in the game changed.")
    .replace(/^Campaign administration metadata\.$/u, "The game's setup changed.")
    .replace(/\btemp HP\b/gu, "extra health")
    .replace(/\bHP\b/gu, "health")
    .replace(/ \+(\d+) prof\b/gu, " +$1 training")
    .replace(/\bvs DC (\d+)/gu, "needing $1")
    .replace(/\bDC (\d+)/gu, "needs $1");

function compactReceiptLine(receipt: Receipt | AttemptReceipt): string {
  if ((receipt as { kind?: unknown }).kind === "attempt" && !isAttemptReceipt(receipt)) return "Attempt unavailable.";
  if (isAttemptReceipt(receipt))
    return `Attempt · ${receipt.summary}${receipt.check ? ` · ${receipt.check.skill ?? receipt.check.ability} DC ${receipt.check.dc} · ${attemptOutcomeLabel(receipt.check.outcome)}` : ""}${receipt.effects.length ? ` · ${receipt.effects.join("; ")}` : ""}`;
  if (receipt.kind === "progression")
    return `Progression ${receipt.className} ${receipt.levelBefore}→${receipt.levelAfter}${receipt.features.length ? ` · ${receipt.features.join(", ")}` : ""}${receipt.resources.map((resource) => ` · ${resource.label} ${resource.before}→${resource.after}`).join("")}`;
  if (receipt.kind === "quest-lifecycle")
    return `Quest ${receipt.action} ${receipt.questTitle} · ${receipt.statusBefore}→${receipt.statusAfter}${receipt.reward ? ` · reward ${receipt.reward.amount === null ? receipt.reward.label : `${receipt.reward.amount} ${receipt.reward.kind}`}` : ""}`;
  if (receipt.kind === "combat-power")
    return `Power ${receipt.powerName} → ${receipt.target} · ${receipt.costs.map((cost) => `${cost.label} ${cost.before}→${cost.after}`).join(", ")} · ${receipt.outcomes.map((outcome) => (outcome.kind === "damage" ? `${outcome.applied} ${outcome.damageType} damage (${outcome.adjustment})` : outcome.kind === "healing" ? `${outcome.applied} healing` : outcome.kind === "temporary-hit-points" ? `${outcome.granted} temp HP` : `${outcome.effect}`)).join("; ")} · round ${receipt.roundBefore}→${receipt.roundAfter}`;
  if (receipt.kind === "combat-consumable")
    return `Item ${receipt.quantity}× ${receipt.itemName} → ${receipt.target} · ${receipt.outcomes.map((outcome) => (outcome.kind === "damage" ? `${outcome.applied} ${outcome.damageType} damage` : outcome.kind === "healing" ? `${outcome.applied} healing` : `${outcome.resource} ${outcome.before}→${outcome.after}`)).join("; ")}`;
  if (receipt.kind === "commerce")
    return `Commerce ${receipt.action} ${receipt.quantity}× ${receipt.itemLabel} · ${receipt.vendorLabel} · ${receipt.balanceBefore}→${receipt.balanceAfter} ${receipt.currencyLabel}`;
  if (receipt.kind === "power")
    return `Power ${receipt.powerName} → ${receipt.targets.join(", ")} · ${receipt.costs.map((cost) => `${cost.label} ${cost.before}→${cost.after}`).join(", ")} · ${receipt.stateDeltas.map((delta) => `${delta.actor} ${delta.change}${delta.before === null ? "" : ` ${delta.before}→${delta.after}`}`).join("; ")}${receipt.concentration ? " · concentration" : ""}`;
  if (receipt.kind === "rest")
    return `Rest ${receipt.restName} · ${receipt.recovery.map((delta) => `${delta.label} ${delta.before}→${delta.after}`).join(", ")}`;
  if (receipt.kind === "inventory")
    return `Inventory ${receipt.action} ${receipt.quantity}× ${receipt.itemLabel}${receipt.slot ? ` (${receipt.slot})` : ""}${receipt.recipient ? ` → ${receipt.recipient}` : ""}${receipt.healing ? `, healed ${receipt.healing.applied} HP` : ""}`;
  if (receipt.kind === "check") {
    const rolls = receipt.rolls.map((roll) => `${roll.value}${roll.kept ? "" : "✗"}`).join(",");
    const sign = receipt.abilityModifier >= 0 ? "+" : "";
    return `Check ${receipt.skill ?? receipt.ability} (${receipt.ability}) · d20 ${rolls} ${sign}${receipt.abilityModifier}${receipt.proficiencyBonus ? ` +${receipt.proficiencyBonus} prof` : ""} = ${receipt.total} vs DC ${receipt.dc} (${receipt.difficulty}) · ${receipt.outcome === "success" ? "Success" : "Failure"}`;
  }
  if (receipt.kind === "quest")
    return `Quest ${receipt.title} · ${receipt.objectiveDescription} ${receipt.progressBefore}→${receipt.progressAfter}/${receipt.target}${receipt.objectiveCompleted ? " · objective complete" : ""}${receipt.questCompleted ? " · quest complete" : ""}`;
  if (receipt.kind === "travel") return `Travel → ${receipt.destination}`;
  if (receipt.kind === "journey")
    return receipt.status === "completed"
      ? `Travel → ${receipt.destination}`
      : `Travel interrupted at ${receipt.currentLocation}`;
  if (receipt.kind === "combat") {
    const outcome = combatOutcomeLine(receipt.outcome);
    return `Combat ${combatActionLabel(receipt.action)}${outcome ? ` · ${outcome}` : ""} · round ${receipt.roundBefore}→${receipt.roundAfter}`;
  }
  if (receipt.kind === "administration") return "Campaign administration metadata.";
  const event = receipt.event;
  if (event.type === "actor_dice_rolled")
    return `Dice ${event.data.expression} · ${event.data.terms.map((term) => term.value).join(",")} · ${event.data.modifier >= 0 ? "+" : ""}${event.data.modifier} = ${event.data.total}`;
  if (event.type === "actor_attribute_set") return `Attribute ${event.data.valueBefore}→${event.data.valueAfter}`;
  if (event.type === "actor_resource_initialized") return `Resource ${event.data.current}/${event.data.max}`;
  return "Committed mechanic";
}

/** Loads and renders authoritative role-safe receipts, deduplicated by command and proposal identity. */
export function MechanicReceiptCard({
  campaignId,
  links,
  api,
  compact = false,
  plain = false,
}: MechanicReceiptCardProps) {
  const unique = useMemo(
    () => [...new Map(links.map((link) => [`${link.commandId}\0${link.proposalId}`, link])).values()],
    [links],
  );
  const [loads, setLoads] = useState<Record<string, Load>>({});
  const requestScope = useRef<{
    campaignId: string;
    api: MechanicReceiptApi;
    requests: Map<string, Promise<CampaignHistoryHttpPublicReceiptResponse>>;
  }>({ campaignId, api, requests: new Map() });
  if (requestScope.current.campaignId !== campaignId || requestScope.current.api !== api) {
    requestScope.current = { campaignId, api, requests: new Map() };
  }
  useEffect(() => {
    let current = true;
    const scope = requestScope.current;
    setLoads({});
    const pending = unique.filter((link) => !scope.requests.has(link.commandId));
    if (pending.length)
      setLoads((value) => ({
        ...value,
        ...Object.fromEntries(
          pending.map((link) => [
            link.commandId,
            { campaignId, api, commandId: link.commandId, state: "loading" as const },
          ]),
        ),
      }));
    for (const link of unique) {
      let request = scope.requests.get(link.commandId);
      if (!request) {
        request = scope.api.getCampaignCommandReceipt(campaignId, link.commandId);
        scope.requests.set(link.commandId, request);
      }
      void request
        .then(({ receipt }) => {
          if (current)
            setLoads((value) => ({
              ...value,
              [link.commandId]: { campaignId, api, commandId: link.commandId, state: "ready", receipt },
            }));
        })
        .catch(() => {
          if (scope.requests.get(link.commandId) === request) scope.requests.delete(link.commandId);
          if (current)
            setLoads((value) => ({
              ...value,
              [link.commandId]: { campaignId, api, commandId: link.commandId, state: "error" },
            }));
        });
    }
    return () => {
      current = false;
    };
  }, [api, campaignId, unique]);
  if (unique.length === 0) return null;
  const loadOf = (link: MechanicReceiptLink) => {
    const stored = loads[link.commandId];
    return stored?.campaignId === campaignId && stored.api === api && stored.commandId === link.commandId
      ? stored
      : undefined;
  };
  if (compact)
    return (
      <section
        className="mechanic-receipts mechanic-receipts-compact"
        aria-label={plain ? "The numbers" : "Committed mechanics"}
      >
        {!plain && (
          <h2>
            <span aria-hidden="true">✓ </span>Committed mechanics
          </h2>
        )}
        {unique.map((link) => {
          const load = loadOf(link);
          return (
            <p className="mechanic-receipt-line" key={`${link.commandId}:${link.proposalId}`}>
              {!load || load.state === "loading"
                ? plain
                  ? "Loading…"
                  : "Resolving…"
                : load.state === "error"
                  ? plain
                    ? "These numbers could not be loaded."
                    : "Committed mechanic unavailable."
                  : plain
                    ? plainNumbers(compactReceiptLine(load.receipt))
                    : compactReceiptLine(load.receipt)}
            </p>
          );
        })}
      </section>
    );
  return (
    <section className="mechanic-receipts" aria-label="Committed mechanics">
      <h2>
        <span aria-hidden="true">✓ </span>Committed mechanics
      </h2>
      {unique.map((link) => {
        const load = loadOf(link);
        return (
          <article className="mechanic-receipt-card" key={`${link.commandId}:${link.proposalId}`}>
            {!load || load.state === "loading" ? (
              <p role="status">Loading committed mechanic…</p>
            ) : load.state === "error" ? (
              <p role="alert">Committed mechanic could not be displayed. The durable turn remains authoritative.</p>
            ) : (
              <ReceiptBody receipt={load.receipt} />
            )}
          </article>
        );
      })}
    </section>
  );
}
