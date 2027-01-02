import { useEffect, useRef } from "react";

/** The server remembers "writing" for about six seconds, so saying it this often keeps it lit while keys go on. */
export const TYPING_EVERY_MS = 3_000;

export type TellTyping = (campaignId: string, sessionId: string, actorId: string) => Promise<void>;

/**
 * Tells the table that the viewer is writing for their hero, while they write. Only a change in the words counts, so
 * a draft brought back from before says nothing. At most one call every few seconds; none once the words are empty or
 * sent, and none while `active` is false. A failed call is of no interest to anybody.
 */
export function useTypingSignal({
  campaignId,
  sessionId,
  actorId,
  draft,
  active,
  tell,
}: {
  campaignId: string;
  sessionId: string;
  actorId: string;
  draft: string;
  /** Another person plays here and the viewer may write now. */
  active: boolean;
  tell: TellTyping | undefined;
}): void {
  const scope = `${campaignId}:${sessionId}:${actorId}`;
  const seen = useRef({ scope, draft });
  const last = useRef(-Infinity);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wanted = useRef({ campaignId, sessionId, actorId, tell });
  wanted.current = { campaignId, sessionId, actorId, tell };

  const stop = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };

  useEffect(() => {
    const before = seen.current;
    seen.current = { scope, draft };
    if (before.scope !== scope) {
      stop();
      last.current = -Infinity;
      return;
    }
    if (!active || !tell || !actorId || draft.trim() === "") return stop();
    if (before.draft === draft) return;
    const say = () => {
      timer.current = null;
      last.current = Date.now();
      const { campaignId, sessionId, actorId, tell } = wanted.current;
      if (!tell) return;
      try {
        void tell(campaignId, sessionId, actorId).catch(() => {});
      } catch {
        /* Nothing to tell anybody. */
      }
    };
    const wait = last.current + TYPING_EVERY_MS - Date.now();
    if (wait <= 0) {
      stop();
      say();
    } else if (timer.current === null) timer.current = setTimeout(say, wait);
  }, [scope, draft, active, tell, actorId]);

  useEffect(() => stop, []);
}
