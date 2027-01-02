import type { CombatLogEntryPublic } from "@velvet/contracts";

export interface CombatLogProps {
  entries: readonly CombatLogEntryPublic[];
  nextAfterSequence: number | null;
  loading?: boolean;
  error?: string;
  onLoadMore?: () => void;
  onRetry?: () => void;
}

function title(entry: CombatLogEntryPublic): string {
  switch (entry.event.kind) {
    case "encounter_created":
      return "The fight was set up";
    case "combatant_joined":
      return "Someone joined the fight";
    case "initiative_resolved":
      return "Quickness rolled";
    case "round_advanced":
      return `Round ${entry.event.round}`;
    case "turn_advanced":
      return "Next turn";
    case "combat_terminal":
      return "The fight ended";
    case "encounter_completed":
      return "The fight is over";
    case "action_resolved":
      return `${entry.event.action.replace("-", " ")} resolved`;
    case "combatant_state_changed":
      return "Someone changed";
    case "rewards_granted":
      return "Rewards given";
    case "reward_claimed":
      return "Reward taken";
  }
}

function detail(entry: CombatLogEntryPublic): string | null {
  const event = entry.event;
  if (event.kind === "combatant_joined" || event.kind === "initiative_resolved" || event.kind === "turn_advanced")
    return event.combatantId;
  if (event.kind === "action_resolved") return `Action ${event.action} · receipt ${event.actionId}`;
  if (event.kind === "combatant_state_changed")
    return `${event.combatantId} · ${event.hitPoints} health · ${event.status}`;
  if (event.kind === "rewards_granted")
    return `${event.rewardBundleIds.length} reward${event.rewardBundleIds.length === 1 ? "" : "s"}`;
  if (event.kind === "reward_claimed") return `Claim ${event.rewardClaimId}`;
  return null;
}

export function CombatLog({
  entries,
  nextAfterSequence,
  loading = false,
  error = "",
  onLoadMore,
  onRetry,
}: CombatLogProps) {
  return (
    <section className="combat-panel combat-log" aria-labelledby="combat-log-heading" aria-busy={loading}>
      <div className="combat-panel-heading">
        <div>
          <p className="eyebrow">The fight so far</p>
          <h2 id="combat-log-heading">Move by move</h2>
        </div>
        <span>{entries.length}</span>
      </div>
      {entries.length === 0 && !loading && !error && <p className="combat-empty">Nothing has happened yet.</p>}
      <ol>
        {entries.map((entry) => (
          <li key={entry.logEntryId}>
            <div>
              <strong>{title(entry)}</strong>
              <span>#{entry.sequence}</span>
            </div>
            <p className="combat-narration">{entry.narration}</p>
            {detail(entry) && (
              <p>
                <bdi dir="auto">{detail(entry)}</bdi>
              </p>
            )}
            <time dateTime={entry.occurredAt}>{entry.occurredAt}</time>
          </li>
        ))}
      </ol>
      {error && (
        <div className="combat-inline-error" role="alert">
          <p>{error}</p>
          {onRetry && (
            <button type="button" className="ghost" onClick={onRetry}>
              Try again
            </button>
          )}
        </div>
      )}
      {loading && <p role="status">Loading…</p>}
      {!error && nextAfterSequence !== null && onLoadMore && (
        <button type="button" className="ghost combat-log-more" disabled={loading} onClick={onLoadMore}>
          Show later moves
        </button>
      )}
    </section>
  );
}
