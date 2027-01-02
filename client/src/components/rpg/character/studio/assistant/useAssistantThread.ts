import { useCallback, useEffect, useState } from "react";
import {
  ASSISTANT_HISTORY_LIMIT,
  ASSISTANT_HISTORY_TEXT_LIMIT,
  type CharacterBuildAssistantResponse,
  type CharacterBuildAssistantTurn,
} from "./assistantTypes";

export type ProposalMark = "applied" | "dismissed";

export type ThreadTurn =
  | { id: string; role: "player"; text: string }
  | {
      id: string;
      role: "guide";
      text: string;
      response: Omit<CharacterBuildAssistantResponse, "answer">;
      marks: Record<string, ProposalMark>;
    };

/** Kept in the tab only; a conversation about one draft never leaves this browser tab. */
const STORAGE_PREFIX = "velvet.studio.guide.";
/** What the tab keeps; only the last ASSISTANT_HISTORY_LIMIT turns go out with a question. */
const STORED_TURNS = 40;

export const threadStorageKey = (draftId: string) => `${STORAGE_PREFIX}${draftId}`;

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function isTurn(value: unknown): value is ThreadTurn {
  if (typeof value !== "object" || value === null) return false;
  const turn = value as Record<string, unknown>;
  if (typeof turn.id !== "string" || typeof turn.text !== "string") return false;
  if (turn.role === "player") return true;
  if (turn.role !== "guide") return false;
  const response = turn.response as Record<string, unknown> | undefined;
  return (
    typeof response === "object" &&
    response !== null &&
    typeof response.basedOnRevision === "number" &&
    Array.isArray(response.proposals) &&
    typeof turn.marks === "object" &&
    turn.marks !== null
  );
}

export function readThread(draftId: string): ThreadTurn[] {
  const raw = storage()?.getItem(threadStorageKey(draftId));
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    const turns = (parsed as { turns?: unknown })?.turns;
    return Array.isArray(turns) ? turns.filter(isTurn).slice(-STORED_TURNS) : [];
  } catch {
    return [];
  }
}

function writeThread(draftId: string, turns: ThreadTurn[]): void {
  const store = storage();
  if (!store) return;
  try {
    if (turns.length === 0) store.removeItem(threadStorageKey(draftId));
    else store.setItem(threadStorageKey(draftId), JSON.stringify({ version: 1, turns: turns.slice(-STORED_TURNS) }));
  } catch {
    // A full or blocked store only loses the saved conversation, never the one on screen.
  }
}

/** The turns sent along with a question: the last eight, each cut to the allowed length. */
export function historyOf(turns: ThreadTurn[]): CharacterBuildAssistantTurn[] {
  return turns
    .slice(-ASSISTANT_HISTORY_LIMIT)
    .map((turn) => ({ role: turn.role, text: turn.text.slice(0, ASSISTANT_HISTORY_TEXT_LIMIT) }));
}

let counter = 0;
const turnId = () => `t${Date.now().toString(36)}${(counter++).toString(36)}`;

export function useAssistantThread(draftId: string) {
  const [state, setState] = useState(() => ({ draftId, turns: readThread(draftId) }));
  // A different draft has its own conversation.
  const turns = state.draftId === draftId ? state.turns : readThread(draftId);
  useEffect(() => {
    if (state.draftId !== draftId) setState({ draftId, turns: readThread(draftId) });
  }, [draftId, state.draftId]);

  const update = useCallback(
    (change: (turns: ThreadTurn[]) => ThreadTurn[]) =>
      setState((current) => {
        const base = current.draftId === draftId ? current.turns : readThread(draftId);
        const next = change(base);
        writeThread(draftId, next);
        return { draftId, turns: next };
      }),
    [draftId],
  );

  const addPlayer = useCallback(
    (text: string) => update((list) => [...list, { id: turnId(), role: "player", text }]),
    [update],
  );
  const addGuide = useCallback(
    (response: CharacterBuildAssistantResponse) =>
      update((list) => {
        const { answer, ...rest } = response;
        return [...list, { id: turnId(), role: "guide", text: answer, response: rest, marks: {} }];
      }),
    [update],
  );
  const mark = useCallback(
    (turnIdToMark: string, proposalId: string, value: ProposalMark) =>
      update((list) =>
        list.map((turn) =>
          turn.id === turnIdToMark && turn.role === "guide"
            ? { ...turn, marks: { ...turn.marks, [proposalId]: value } }
            : turn,
        ),
      ),
    [update],
  );
  const clear = useCallback(() => update(() => []), [update]);

  return { turns, history: () => historyOf(turns), addPlayer, addGuide, mark, clear };
}
