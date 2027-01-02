import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { AdventureTurnGetResponse } from "@velvet/contracts";
import type { CampaignConversationProps } from "./CampaignConversation";
import { ConversationText } from "./ConversationText";
import { isAuthoredOpening, readLiveTurn } from "./liveTurn";
import { PressableNames } from "./intent/StoryWords";
import type { MechanicReceiptLink } from "./MechanicReceiptCard";
import { HeroWords, StoryTurn } from "./StoryTurn";
import { turnPlaceTag } from "./together/togetherWords";

type Turn = AdventureTurnGetResponse["turn"];
type LiveStatus = ReturnType<typeof readLiveTurn>["status"];

/** Another telling belongs to the turn it tells again. */
const rootOf = (turn: Turn) => (turn.mode === "original" ? turn.turnId : (turn.priorTurnId ?? turn.turnId));

const SETTLING_MS = 4_000;

const waitingWords = (status: LiveStatus, awaiting: boolean): string => {
  if (status === "decision-rejected") return "You left it undone";
  if (status === "expired") return "The question was left open too long";
  if (awaiting || status === "awaiting-confirmation") return "Waiting for your answer";
  return status === "narrating" ? "Writing the reply" : "Working out what happens";
};

const dayOf = (at: string) => new Date(at).toDateString();
const dayWords = (at: string) =>
  new Date(at).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });

/** The reply. Its teller is named for a screen reader; on the screen the place and the type say it. */
function Reply({ text }: { text: string }) {
  return (
    <div className="story-reply">
      <span className="conversation-speaker sr-only">Dungeon Master</span>
      <ConversationText text={text} kind="narration" />
    </div>
  );
}

/** The story: its first page, every turn and scene in order, and the turn being told now. */
export function StoryLog({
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
  receipts,
  turnTools,
  viewer,
}: CampaignConversationProps) {
  const logRef = useRef<HTMLDivElement>(null);
  const [atEnd, setAtEnd] = useState(true);
  const atEndRef = useRef(true);
  const live = readLiveTurn(liveEvents, current, transcript);
  const { activeTurn } = live;
  const activeKey = activeTurn && !live.represented ? `turn:${activeTurn.turnId}` : null;
  const ownKeyRef = useRef<string | null>(null);
  if (activeKey && liveEvents.length > 0) ownKeyRef.current = activeKey;

  // The history does not carry these, so a turn keeps what this page saw of it.
  const linksRef = useRef(new Map<string, readonly MechanicReceiptLink[]>());
  if (current?.receipts.length) linksRef.current.set(rootOf(current.turn), current.receipts);
  if (activeTurn && live.receipts.length) linksRef.current.set(rootOf(activeTurn), live.receipts);
  const linksOf = (turnId: string) => linksRef.current.get(turnId) ?? [];

  const nameOf = (actorId: string) => actorNames.get(actorId) ?? "Adventurer";
  const toolTurn = activeTurn ? rootOf(activeTurn) : null;
  const toolsHere = transcript.some((entry) => entry.turnId === toolTurn);

  // Where the viewer's hero was at each turn: its own last turn before it, or else where the table says it is now.
  const placeTags = new Map<string, string>();
  if (viewer) {
    let mine: string | null = null;
    for (const entry of transcript) {
      if (entry.actorId === viewer.actorId) {
        if (entry.place) mine = entry.place;
        continue;
      }
      const tag = turnPlaceTag(entry.place, mine ?? viewer.place);
      if (tag) placeTags.set(entry.turnId, tag);
    }
  }

  const entries: { key: string; at: string; content: ReactNode }[] = [
    ...transcript.map((entry) => {
      const key = `turn:${entry.turnId}`;
      return {
        key,
        at: entry.completedAt,
        content: (
          <StoryTurn
            actorId={entry.actorId}
            name={nameOf(entry.actorId)}
            words={entry.declaration}
            sheetContext={entry.sheetContext}
            roll={entry.roll}
            changes={entry.changes}
            changeKinds={entry.changeKinds}
            links={linksOf(entry.turnId)}
            receipts={receipts}
            fresh={ownKeyRef.current === key}
            tools={entry.turnId === toolTurn ? turnTools : undefined}
            placeTag={placeTags.get(entry.turnId)}
          >
            <Reply key="final" text={entry.narration} />
          </StoryTurn>
        ),
      };
    }),
    ...(directorHistory?.runs ?? [])
      .filter((run) => run.narration)
      .map((run) => ({
        key: `scene:${run.runId}`,
        at: run.createdAt,
        content: (
          <article className="story-scene director-story-entry">
            <h3>{run.intent === "open" ? "Opening" : "Meanwhile"}</h3>
            <Reply text={run.narration!} />
            {run.receipts.length > 0 && (
              <div className="story-turn-more">
                <details>
                  <summary>Details</summary>
                  <ul>
                    {run.receipts.map((receipt, index) => (
                      <li key={index}>{receipt.summary}</li>
                    ))}
                  </ul>
                </details>
              </div>
            )}
          </article>
        ),
      })),
    // Stable ties preserve the transcript's server-provided order.
  ].sort((a, b) => a.at.localeCompare(b.at));

  if (activeTurn && activeKey) {
    const failed = live.outcome === "error" || activeTurn.state === "failed";
    const stopped = live.outcome === "aborted" || activeTurn.state === "cancelled";
    const asking = live.awaiting > 0 || activeTurn.state === "awaiting-confirmation";
    entries.push({
      key: activeKey,
      at: activeTurn.createdAt,
      content: (
        <StoryTurn
          actorId={activeTurn.actorId}
          name={nameOf(activeTurn.actorId)}
          words={activeTurn.declaration}
          sheetContext={activeTurn.sheetContext}
          links={linksOf(rootOf(activeTurn))}
          receipts={receipts}
          fresh
          tools={turnTools}
        >
          {live.preview ? (
            // Silent inside the polite log: only the final text, a new node, is announced.
            <div key="preview" className="live-narration-preview" aria-live="off">
              <Reply text={live.preview} />
              <span className="story-writing" aria-hidden="true" />
            </div>
          ) : live.narration ? (
            <Reply key="final" text={live.narration} />
          ) : failed || stopped ? (
            <p className="story-note">{failed ? "No reply came for this turn." : "This turn was stopped."}</p>
          ) : (
            // The line above the input says the same to a screen reader.
            <p className="story-note" aria-live="off">
              {waitingWords(live.status, asking)}
              {!asking && <span className="story-writing" aria-hidden="true" />}
            </p>
          )}
        </StoryTurn>
      ),
    });
  }

  const latestKey = entries.at(-1)?.key ?? null;

  /** Where the page was last put, by the reader or by us, and what it measured then. */
  const seenRef = useRef({ top: 0, height: 0, content: 0 });
  const readPosition = useCallback(() => {
    const log = logRef.current;
    if (!log) return;
    seenRef.current = {
      top: log.getBoundingClientRect().top,
      height: log.clientHeight,
      content: log.scrollHeight,
    };
    atEndRef.current = log.scrollHeight - log.scrollTop - log.clientHeight < 48;
    setAtEnd(atEndRef.current);
  }, []);
  /** The end of the story, or the beginning of its last turn where that is too long to show whole. */
  const showLatest = useCallback(() => {
    const log = logRef.current;
    if (!log || log.clientHeight === 0) return;
    const latest = log.querySelector<HTMLElement>('[data-latest="true"]');
    const start = latest
      ? log.scrollTop + latest.getBoundingClientRect().top - log.getBoundingClientRect().top - 16
      : Infinity;
    log.scrollTop = Math.max(0, Math.min(log.scrollHeight - log.clientHeight, start));
    readPosition();
  }, [readPosition]);

  // Only something new moves the page, and only for a reader who had reached the end. A reply that grows does not.
  const shownRef = useRef("");
  // While the page is still filling, what arrives late belongs to the same first look at the end of the story.
  const settlingRef = useRef(true);
  useEffect(() => {
    const settled = () => {
      settlingRef.current = false;
    };
    const timer = setTimeout(settled, SETTLING_MS);
    const log = logRef.current;
    const touched = ["wheel", "touchmove", "pointerdown", "keydown"] as const;
    for (const type of touched) log?.addEventListener(type, settled, { passive: true });
    return () => {
      clearTimeout(timer);
      for (const type of touched) log?.removeEventListener(type, settled);
    };
  }, []);
  useLayoutEffect(() => {
    const log = logRef.current;
    if (!visible || !log || log.clientHeight === 0) return;
    const own = latestKey !== null && latestKey === ownKeyRef.current;
    const shown = `${latestKey ?? ""}:${own}`;
    if (shownRef.current !== shown) {
      shownRef.current = shown;
      if (latestKey && (atEndRef.current || own)) return showLatest();
    }
    if (log.scrollHeight === seenRef.current.content) return;
    if (latestKey && settlingRef.current && atEndRef.current) showLatest();
    else readPosition();
  });

  // A notice, a folded picture or a taller input changes the frame, not the story: the words stay where they are on
  // the screen, and whoever was at the end stays there.
  useEffect(() => {
    const log = logRef.current;
    if (!log || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (log.clientHeight === 0 || log.clientHeight === seenRef.current.height) return;
      if (seenRef.current.height === 0) return readPosition();
      // A first page without a turn is read from its beginning.
      const stayAtEnd = atEndRef.current && log.querySelector('[data-latest="true"]') !== null;
      log.scrollTop += log.getBoundingClientRect().top - seenRef.current.top;
      if (stayAtEnd) log.scrollTop = log.scrollHeight;
      readPosition();
    });
    observer.observe(log);
    return () => observer.disconnect();
  }, [readPosition]);

  const authoredOpening = isAuthoredOpening(legacyMessages);
  const idOfName = new Map([...actorNames].map(([id, name]) => [name, id]));
  const nothingYet = transcriptState === "ready" && transcript.length === 0 && !activeTurn;

  return (
    <section className="story-log" aria-labelledby="campaign-conversation-heading">
      <h2 id="campaign-conversation-heading" className="sr-only">
        The story so far
      </h2>
      <div
        ref={logRef}
        className="campaign-conversation-log"
        role="log"
        aria-live="polite"
        aria-busy={transcriptState === "loading"}
        tabIndex={0}
        aria-label="Adventure history"
        onScroll={readPosition}
      >
        {transcriptState === "error" && (
          <p className="story-note" role="alert">
            The story could not be loaded. It will be tried again in a moment.
          </p>
        )}
        {legacyMessages.length > 0 && (
          <section className="story-opening" aria-labelledby="legacy-campaign-history-heading">
            <h3 id="legacy-campaign-history-heading" className={authoredOpening ? "sr-only" : undefined}>
              {authoredOpening ? "Opening" : "Read-only pre-campaign history"}
            </h3>
            <PressableNames stops={entries.length === 0}>
              {legacyMessages.map((message) => {
                if (message.role === "system") return <Reply key={message.id} text={message.content} />;
                const name =
                  message.role === "user"
                    ? "Player"
                    : (legacyParticipants.find((participant) => participant.id === message.speakerCharacterId)?.name ??
                      "Character");
                return (
                  <HeroWords
                    key={message.id}
                    identity={idOfName.get(name) ?? message.speakerCharacterId ?? message.role}
                    name={name}
                    text={message.content}
                    kind="dialogue"
                  />
                );
              })}
            </PressableNames>
          </section>
        )}
        {entries.map((entry, index) => {
          const before = entries[index - 1];
          return (
            <div
              className="story-entry"
              key={entry.key}
              data-latest={entry.key === latestKey}
              data-own={entry.key === latestKey && entry.key === ownKeyRef.current}
            >
              {before && dayOf(before.at) !== dayOf(entry.at) && (
                <p className="story-day">
                  <time dateTime={entry.at}>{dayWords(entry.at)}</time>
                </p>
              )}
              <PressableNames stops={entry.key === latestKey} off={entry.key === activeKey}>
                {entry.content}
              </PressableNames>
            </div>
          );
        })}
        {/* After the history, where a returning player is reading, and only once the history is there. */}
        {(transcriptState === "ready" || transcript.length > 0) && recap}
        {nothingYet && emptyState}
        {!toolsHere && !activeKey && transcript.length > 0 && turnTools && (
          <div className="story-turn-more" aria-live="off">
            {turnTools}
          </div>
        )}
        {live.choices.length > 0 && (
          <div className="conversation-choices" aria-label="Suggested next actions" role="group">
            {live.choices.map((choice, index) => (
              <button
                type="button"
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
      {!atEnd && (
        <button
          type="button"
          className="conversation-jump"
          aria-label="Jump to latest"
          title="Jump to latest"
          onClick={() => {
            const log = logRef.current;
            if (log) log.scrollTop = log.scrollHeight;
            atEndRef.current = true;
            setAtEnd(true);
          }}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 5v14m-6-6 6 6 6-6" />
          </svg>
        </button>
      )}
    </section>
  );
}
