import type {
  AdventureTurnGetResponse,
  AdventureTurnStreamEvent,
  AdventureTurnTranscriptEntry,
  CampaignDmHistory,
} from "@velvet/contracts";
import type { ChatMessage } from "../../../api";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ConversationText, SpeakerName } from "./ConversationText";
import { isAuthoredOpening, readLiveTurn } from "./liveTurn";
import type { MechanicReceiptApi } from "./MechanicReceiptCard";
import { StoryLog } from "./StoryLog";
import { SentSheetContext } from "./SheetContextList";
import { TurnChanges } from "./TurnChanges";

export interface CampaignConversationProps {
  transcript: readonly AdventureTurnTranscriptEntry[];
  transcriptState: "loading" | "ready" | "error";
  legacyMessages: readonly ChatMessage[];
  legacyParticipants: readonly { id: string; name: string }[];
  current: AdventureTurnGetResponse | null;
  liveEvents: readonly AdventureTurnStreamEvent[];
  actorNames: ReadonlyMap<string, string>;
  onPrefillChoice: (choice: string) => void;
  canPrefill: boolean;
  /** Public Director narration joins the main story; private proposals never enter this feed. */
  directorHistory?: CampaignDmHistory | null;
  emptyState?: ReactNode;
  /** Shown once after the history, for a player who comes back. */
  recap?: ReactNode;
  storyMode?: boolean;
  visible?: boolean;
  /** Reads what a turn decided, for the roll and the numbers behind it. Story mode only. */
  receipts?: { campaignId: string; api: MechanicReceiptApi };
  /** Offered under the turn the player took last. Story mode only. */
  turnTools?: ReactNode;
  /**
   * The viewer's hero and where the table says it is, set only when another person plays here: a turn told somewhere
   * else then carries a small place tag. Story mode only.
   */
  viewer?: { actorId: string; place: string | null } | null;
}

const statusLabel = (status: string) => status.replaceAll("-", " ");

/** One chronological, read-only rendering of legacy history, durable turns, and live delivery. */
export function CampaignConversation(props: CampaignConversationProps) {
  return props.storyMode ? <StoryLog {...props} /> : <ConversationLog {...props} />;
}

function ConversationLog({
  transcript,
  transcriptState,
  legacyMessages,
  legacyParticipants,
  current,
  liveEvents,
  actorNames,
  onPrefillChoice,
  canPrefill,
  directorHistory,
  emptyState,
  recap,
  visible = true,
}: CampaignConversationProps) {
  const logRef = useRef<HTMLDivElement>(null);
  const followLatestRef = useRef(true);
  const [following, setFollowing] = useState(true);
  const { activeTurn, represented, narration, preview, proposals, receipts, choices, awaiting, outcome, status } =
    readLiveTurn(liveEvents, current, transcript);
  const authoredOpening = isAuthoredOpening(legacyMessages);
  const legacySpeaker = (message: ChatMessage) =>
    message.role === "user"
      ? "Player"
      : message.role === "system"
        ? "System"
        : (legacyParticipants.find((participant) => participant.id === message.speakerCharacterId)?.name ??
          "Character");
  const story = [
    ...transcript.map((entry) => ({
      key: `turn:${entry.turnId}`,
      at: entry.completedAt,
      content: (
        <article className="conversation-turn">
          <div className="conversation-exchange declaration">
            <SpeakerName identity={entry.actorId} name={actorNames.get(entry.actorId) ?? "Adventurer"} />
            <ConversationText text={entry.declaration} kind="action" />
            <SentSheetContext entries={entry.sheetContext} />
          </div>
          <div className="conversation-exchange dm">
            <SpeakerName identity="dungeon-master" name="Dungeon Master" />
            <ConversationText text={entry.narration} kind="narration" />
            <TurnChanges changes={entry.changes} />
            <time dateTime={entry.completedAt}>{new Date(entry.completedAt).toLocaleString()}</time>
          </div>
        </article>
      ),
    })),
    ...(directorHistory?.runs ?? [])
      .filter((run) => run.narration)
      .map((run) => ({
        key: `dm:${run.runId}`,
        at: run.createdAt,
        content: (
          <article className="conversation-exchange dm director-story-entry">
            <SpeakerName
              identity="dungeon-master"
              name={run.intent === "open" ? "Dungeon Master · Opening scene" : "Dungeon Master · Scene continuation"}
            />
            <ConversationText text={run.narration!} kind="narration" />
            {run.receipts.length > 0 && (
              <details className="sent-sheet-context">
                <summary>Scene results · {run.receipts.length}</summary>
                <ul>
                  {run.receipts.map((receipt, index) => (
                    <li key={index}>{receipt.summary}</li>
                  ))}
                </ul>
              </details>
            )}
          </article>
        ),
      })),
    // Stable ties preserve the transcript's server-provided order.
  ].sort((a, b) => a.at.localeCompare(b.at));
  useEffect(() => {
    const log = logRef.current;
    if (visible && log && log.clientHeight > 0 && followLatestRef.current) log.scrollTop = log.scrollHeight;
  }, [liveEvents.length, transcript, directorHistory, visible]);

  return (
    <section className="campaign-conversation" aria-labelledby="campaign-conversation-heading">
      <header>
        <div>
          <p className="eyebrow">AUTHORITATIVE ADVENTURE</p>
          <h2 id="campaign-conversation-heading">Campaign conversation</h2>
        </div>
        {transcriptState === "loading" && <span role="status">Loading transcript...</span>}
        {transcriptState === "error" && <span role="alert">Transcript unavailable.</span>}
      </header>
      <div
        ref={logRef}
        className="campaign-conversation-log"
        role="log"
        aria-live="polite"
        aria-busy={transcriptState === "loading"}
        tabIndex={0}
        aria-label="Adventure history"
        onScroll={(event) => {
          const log = event.currentTarget;
          followLatestRef.current = log.scrollHeight - log.scrollTop - log.clientHeight < 48;
          setFollowing(followLatestRef.current);
        }}
      >
        {legacyMessages.length > 0 && (
          <section className="legacy-campaign-history" aria-labelledby="legacy-campaign-history-heading">
            {authoredOpening ? (
              <h3 id="legacy-campaign-history-heading">Opening</h3>
            ) : (
              <>
                <h3 id="legacy-campaign-history-heading">Read-only pre-campaign history</h3>
                <p>
                  These legacy room messages are historical context only. Continue play with the action composer below.
                </p>
              </>
            )}
            {legacyMessages.map((message) => (
              <article className="conversation-exchange legacy" key={message.id}>
                <SpeakerName identity={message.speakerCharacterId ?? message.role} name={legacySpeaker(message)} />
                <ConversationText text={message.content} kind={message.role === "system" ? "system" : "dialogue"} />
              </article>
            ))}
          </section>
        )}
        {story.map((entry) => (
          <div className="story-entry" key={entry.key}>
            {entry.content}
          </div>
        ))}
        {/* After the history, where a returning player is reading, and only once the history is there. */}
        {(transcriptState === "ready" || transcript.length > 0) && recap}
        {transcriptState === "ready" &&
          transcript.length === 0 &&
          legacyMessages.length === 0 &&
          !activeTurn &&
          (emptyState ?? <p className="quick-empty">The adventure is ready for its first declaration.</p>)}
        {activeTurn && !represented && (
          <article className="conversation-turn is-current">
            <div className="conversation-exchange declaration">
              <SpeakerName identity={activeTurn.actorId} name={actorNames.get(activeTurn.actorId) ?? "Adventurer"} />
              <ConversationText text={activeTurn.declaration} kind="action" />
              <SentSheetContext entries={activeTurn.sheetContext} />
            </div>
            <div className="conversation-exchange dm">
              <SpeakerName identity="dungeon-master" name="Dungeon Master" />
              {status && <p className="live-agent-status">{statusLabel(status)}...</p>}
              {proposals.map((proposal) => (
                <p className="live-proposal" key={proposal.proposalId}>
                  Proposed mechanic: {statusLabel(proposal.toolName)}
                </p>
              ))}
              {awaiting > 0 && (
                <p className="live-confirmation">
                  Waiting for confirmation of {awaiting} proposed {awaiting === 1 ? "action" : "actions"}.
                </p>
              )}
              {receipts.length > 0 && (
                <p className="live-receipts">
                  {receipts.length} mechanic {receipts.length === 1 ? "receipt" : "receipts"} committed.
                </p>
              )}
              {preview ? (
                // Silent inside the polite log: only the final text, a new node, is announced.
                <div key="preview" className="live-narration-preview" aria-live="off">
                  <ConversationText text={preview} kind="narration" />
                  <p className="live-narration-placeholder">Still writing...</p>
                </div>
              ) : narration ? (
                <ConversationText key="final" text={narration} kind="narration" />
              ) : (
                <p className="live-narration-placeholder">Awaiting narration...</p>
              )}
              {choices.length > 0 && (
                <div className="conversation-choices" aria-label="Suggested next actions">
                  {choices.map((choice, index) => (
                    <button
                      type="button"
                      className="ghost"
                      key={`${choice.family}:${choice.label}:${index}`}
                      aria-label={`Suggested action: ${choice.label}`}
                      disabled={!canPrefill}
                      onClick={() => onPrefillChoice(choice.label)}
                    >
                      {choice.label}
                    </button>
                  ))}
                </div>
              )}
              {outcome && <p className="live-terminal">Turn {outcome}.</p>}
            </div>
          </article>
        )}
        {represented && choices.length > 0 && (
          <div className="conversation-choices durable-choices" aria-label="Suggested next actions">
            {choices.map((choice, index) => (
              <button
                type="button"
                className="ghost"
                key={`${choice.family}:${choice.label}:${index}`}
                aria-label={`Suggested action: ${choice.label}`}
                disabled={!canPrefill}
                onClick={() => onPrefillChoice(choice.label)}
              >
                {choice.label}
              </button>
            ))}
          </div>
        )}
      </div>
      {!following && (
        <button
          type="button"
          className="ghost conversation-jump"
          onClick={() => {
            const log = logRef.current;
            if (log) log.scrollTop = log.scrollHeight;
            followLatestRef.current = true;
            setFollowing(true);
          }}
        >
          Jump to latest
        </button>
      )}
    </section>
  );
}
