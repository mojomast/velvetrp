import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ProposalCard } from "./ProposalCard";
import { GUIDE_WORDS, SUGGESTED_QUESTIONS, lettersLeft, waitWords } from "./assistantWords";
import {
  ASSISTANT_MESSAGE_LIMIT,
  type ApplyChange,
  type AskAssistant,
  type AssistantDraft,
  type CharacterBuildAssistantRequest,
} from "./assistantTypes";
import { historyOf, useAssistantThread, type ThreadTurn } from "./useAssistantThread";
import "./assistant.css";

export type AssistantPanelProps = {
  /** Posts one question about this draft and resolves to the guide's answer. */
  ask: AskAssistant;
  campaignId: string;
  /** The draft being built; its revision tells which ideas still fit. */
  draft: AssistantDraft;
  /** Applies one suggested change to the draft, as an ordinary save the player can undo. */
  onApply: ApplyChange;
};

type Trouble =
  | { kind: "resting"; seconds: number | null }
  | { kind: "changed" }
  | { kind: "offline"; input: CharacterBuildAssistantRequest }
  | { kind: "wrong"; input: CharacterBuildAssistantRequest };

function newKey(): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `guide:${random}`;
}

/** Seconds to wait, from whatever the failed request carries: a number, or a Retry-After header value. */
export function retryAfterSeconds(error: unknown): number | null {
  if (typeof error !== "object" || error === null) return null;
  const source = error as {
    retryAfterSeconds?: unknown;
    retryAfter?: unknown;
    headers?: { get?: (name: string) => string | null };
  };
  const raw =
    source.retryAfterSeconds ??
    source.retryAfter ??
    (typeof source.headers?.get === "function" ? source.headers.get("retry-after") : null);
  if (typeof raw === "number") return Number.isFinite(raw) && raw >= 0 ? raw : null;
  if (typeof raw !== "string" || raw.trim() === "") return null;
  if (/^\d+$/.test(raw.trim())) return Number(raw.trim());
  const when = Date.parse(raw);
  return Number.isNaN(when) ? null : Math.max(0, Math.round((when - Date.now()) / 1000));
}

function statusOf(error: unknown): number | null {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" && status > 0 ? status : null;
}

/** A warm guide beside the builder: answers questions and suggests changes the player applies with one press. */
export function AssistantPanel({ ask, campaignId, draft, onApply }: AssistantPanelProps) {
  const thread = useAssistantThread(draft.id);
  const [text, setText] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const logEnd = useRef<HTMLDivElement>(null);
  const live = useRef(true);
  const inFlight = useRef(false);
  const hintId = useId();
  const countId = useId();
  const headingId = useId();

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  // A new draft starts with a clear composer and no leftover trouble.
  useEffect(() => {
    setTrouble(null);
    setText("");
  }, [draft.id, campaignId]);
  useEffect(() => {
    logEnd.current?.scrollIntoView?.({ block: "end" });
  }, [thread.turns.length, waiting, trouble]);

  const run = useCallback(
    async (input: CharacterBuildAssistantRequest) => {
      if (inFlight.current) return;
      inFlight.current = true;
      setWaiting(true);
      setTrouble(null);
      try {
        const response = await ask(input);
        if (!live.current) return;
        thread.addGuide(response);
      } catch (error) {
        if (!live.current) return;
        const status = statusOf(error);
        if (status === 429) setTrouble({ kind: "resting", seconds: retryAfterSeconds(error) });
        else if (status === 409) setTrouble({ kind: "changed" });
        else if (status === null) setTrouble({ kind: "offline", input });
        else setTrouble({ kind: "wrong", input });
      } finally {
        inFlight.current = false;
        if (live.current) setWaiting(false);
      }
    },
    [ask, thread],
  );

  const send = useCallback(
    (raw: string) => {
      const message = raw.trim().slice(0, ASSISTANT_MESSAGE_LIMIT);
      if (!message || inFlight.current) return;
      const input: CharacterBuildAssistantRequest = {
        basedOnRevision: draft.revision,
        idempotencyKey: newKey(),
        message,
        history: thread.history(),
      };
      thread.addPlayer(message);
      setText("");
      void run(input);
      composer.current?.focus();
    },
    [draft.revision, run, thread],
  );

  /** After "your hero changed", the same question again, about the hero as it is now. */
  const askAgain = useCallback(() => {
    const last = [...thread.turns].reverse().find((turn) => turn.role === "player");
    if (!last || inFlight.current) return;
    const earlier = thread.turns.slice(0, thread.turns.lastIndexOf(last));
    void run({
      basedOnRevision: draft.revision,
      idempotencyKey: newKey(),
      message: last.text,
      history: historyOf(earlier),
    });
  }, [draft.revision, run, thread.turns]);

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    send(text);
  }

  const left = lettersLeft(text.length, ASSISTANT_MESSAGE_LIMIT);
  const builtIn = thread.turns.some((turn) => turn.role === "guide" && turn.response.source === "guide");
  const empty = thread.turns.length === 0 && !waiting;

  return (
    <section className="guide-panel" aria-labelledby={headingId}>
      <header className="guide-head">
        <h3 id={headingId}>{GUIDE_WORDS.title}</h3>
        {thread.turns.length > 0 && (
          <button
            type="button"
            className="guide-button guide-button-quiet"
            onClick={() => {
              thread.clear();
              setTrouble(null);
            }}
            disabled={waiting}
            aria-label={GUIDE_WORDS.clearLabel}
          >
            {GUIDE_WORDS.clear}
          </button>
        )}
      </header>

      {builtIn && <p className="guide-note">{GUIDE_WORDS.builtInNote}</p>}

      <div className="guide-log" role="log" aria-label={GUIDE_WORDS.logLabel} tabIndex={0}>
        {empty && (
          <div className="guide-welcome">
            <p>{GUIDE_WORDS.greeting}</p>
            <ul className="guide-suggestions" aria-label={GUIDE_WORDS.suggestionsLabel}>
              {SUGGESTED_QUESTIONS.map((question) => (
                <li key={question}>
                  <button type="button" className="guide-suggestion" onClick={() => send(question)}>
                    {question}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {thread.turns.map((turn) => (
          <Turn key={turn.id} turn={turn} draft={draft} onApply={onApply} mark={thread.mark} />
        ))}
        {waiting && (
          <p className="guide-thinking" role="status">
            <span className="guide-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            {GUIDE_WORDS.thinking}
          </p>
        )}
        {trouble && <TroubleNote trouble={trouble} onRetry={run} onAskAgain={askAgain} />}
        <div ref={logEnd} />
      </div>

      <form
        className="guide-composer"
        onSubmit={(event) => {
          event.preventDefault();
          send(text);
        }}
      >
        <label className="sr-only" htmlFor={`${headingId}-input`}>
          {GUIDE_WORDS.composerLabel}
        </label>
        <textarea
          id={`${headingId}-input`}
          ref={composer}
          value={text}
          rows={2}
          maxLength={ASSISTANT_MESSAGE_LIMIT}
          placeholder={GUIDE_WORDS.composerPlaceholder}
          aria-describedby={left ? `${hintId} ${countId}` : hintId}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <div className="guide-composer-row">
          <p id={hintId} className="guide-hint">
            {GUIDE_WORDS.composerHint}
          </p>
          {left && (
            <p id={countId} className="guide-count" aria-live="polite">
              {left}
            </p>
          )}
          <button
            type="submit"
            className="guide-button guide-button-primary"
            disabled={waiting || text.trim().length === 0}
          >
            {GUIDE_WORDS.send}
          </button>
        </div>
      </form>
    </section>
  );
}

function Turn({
  turn,
  draft,
  onApply,
  mark,
}: {
  turn: ThreadTurn;
  draft: AssistantDraft;
  onApply: ApplyChange;
  mark: ReturnType<typeof useAssistantThread>["mark"];
}) {
  if (turn.role === "player")
    return (
      <div className="guide-turn" data-role="player">
        <p className="guide-who">{GUIDE_WORDS.you}</p>
        <p className="guide-text">{turn.text}</p>
      </div>
    );
  const { response } = turn;
  const stale = draft.revision !== response.basedOnRevision;
  return (
    <div className="guide-turn" data-role="guide">
      <p className="guide-who">{GUIDE_WORDS.guide}</p>
      {turn.text
        .split(/\n{2,}/)
        .filter((part) => part.trim())
        .map((part, index) => (
          <p key={index} className="guide-text">
            {part}
          </p>
        ))}
      {response.proposals.map((proposal) => (
        <ProposalCard
          key={proposal.proposalId}
          proposal={proposal}
          stale={stale}
          mark={turn.marks[proposal.proposalId] ?? null}
          onApply={onApply}
          onMark={(value) => mark(turn.id, proposal.proposalId, value)}
        />
      ))}
      {response.droppedProposals > 0 && <p className="guide-aside">{GUIDE_WORDS.leftOut(response.droppedProposals)}</p>}
    </div>
  );
}

function TroubleNote({
  trouble,
  onRetry,
  onAskAgain,
}: {
  trouble: Trouble;
  onRetry: (input: CharacterBuildAssistantRequest) => void;
  onAskAgain: () => void;
}) {
  const words =
    trouble.kind === "resting"
      ? GUIDE_WORDS.resting(waitWords(trouble.seconds))
      : trouble.kind === "changed"
        ? GUIDE_WORDS.changedAskAgain
        : trouble.kind === "offline"
          ? GUIDE_WORDS.offline
          : GUIDE_WORDS.somethingWrong;
  return (
    <div className="guide-trouble" role="alert" data-kind={trouble.kind}>
      <p>{words}</p>
      {trouble.kind === "changed" && (
        <button type="button" className="guide-button" onClick={onAskAgain}>
          {GUIDE_WORDS.askAgain}
        </button>
      )}
      {(trouble.kind === "offline" || trouble.kind === "wrong") && (
        <button type="button" className="guide-button" onClick={() => onRetry(trouble.input)}>
          {GUIDE_WORDS.tryAgain}
        </button>
      )}
    </div>
  );
}
