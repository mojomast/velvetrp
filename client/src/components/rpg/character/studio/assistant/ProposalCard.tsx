import { useId, useRef, useState } from "react";
import { DiffTable } from "./DiffTable";
import { CARD_WORDS } from "./assistantWords";
import type { ApplyChange, CharacterBuildProposal } from "./assistantTypes";
import type { ProposalMark } from "./useAssistantThread";

export type ProposalCardProps = {
  proposal: CharacterBuildProposal;
  /** The hero moved on since this idea was made, so it may no longer fit. */
  stale: boolean;
  mark: ProposalMark | null;
  onApply: ApplyChange;
  onMark: (mark: ProposalMark) => void;
};

/** One suggested change: why, what changes, and one press to apply it. */
export function ProposalCard({ proposal, stale, mark, onApply, onMark }: ProposalCardProps) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pressed = useRef(false);
  const titleId = useId();

  if (mark === "dismissed")
    return (
      <p className="guide-card-aside" data-proposal={proposal.proposalId}>
        {CARD_WORDS.dismissed}
      </p>
    );

  const applied = mark === "applied";
  const blocked = stale && !applied;

  async function apply() {
    if (pressed.current || applied || blocked) return;
    pressed.current = true;
    setBusy(true);
    setFailed(false);
    try {
      await onApply(proposal.change, proposal.title);
      onMark("applied");
    } catch {
      pressed.current = false;
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <article
      className="guide-card"
      aria-labelledby={titleId}
      data-proposal={proposal.proposalId}
      data-state={applied ? "applied" : blocked ? "stale" : busy ? "busy" : "open"}
    >
      <p className="guide-card-eyebrow">{CARD_WORDS.suggestion}</p>
      <h4 id={titleId} className="guide-card-title">
        {proposal.title}
      </h4>
      <p className="guide-card-why">{proposal.why}</p>
      {proposal.diff.length > 0 && <DiffTable rows={proposal.diff} />}
      <div className="guide-card-status" role="status">
        {applied ? CARD_WORDS.applied : blocked ? CARD_WORDS.stale : failed ? CARD_WORDS.failed : ""}
      </div>
      {!applied && (
        <div className="guide-card-actions">
          <button
            type="button"
            className="guide-button guide-button-primary"
            onClick={apply}
            disabled={blocked}
            aria-disabled={busy || undefined}
            aria-busy={busy || undefined}
          >
            {busy ? CARD_WORDS.applying : CARD_WORDS.apply}
          </button>
          <button type="button" className="guide-button" onClick={() => onMark("dismissed")} disabled={busy}>
            {CARD_WORDS.dismiss}
          </button>
        </div>
      )}
    </article>
  );
}
