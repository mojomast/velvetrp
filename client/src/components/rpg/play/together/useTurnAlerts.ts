import { useCallback, useEffect, useRef, useState } from "react";
import type { TableView } from "@velvet/contracts";
import { actedWords, playedByOther, playingTogether } from "./togetherWords";

/** How long a notice stays once the viewer can see it. */
export const ALERT_SHOWN_MS = 8_000;
/** How often the story is read again while the page is hidden and others play. */
export const HIDDEN_READ_MS = 10_000;

const PREFIX = /^\(\d+\) /;

export interface TurnAlert {
  /** New for every alert, so that a dismissed one never comes back by itself. */
  id: string;
  words: string;
}

export interface TurnAlerts {
  /** The brief notice to show; null when there is nothing to say. */
  alert: TurnAlert | null;
  /** The last thing said, for a polite live region that stays on the page; it outlasts the notice. */
  announcement: TurnAlert | null;
  dismiss: () => void;
}

const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";

/**
 * Tells the viewer, quietly, when their turn comes in a fight and when another player's hero acts while they are away:
 * a brief notice, a line for a screen reader, and a count before the page's title while the tab is hidden. It asks for
 * no permission and makes no sound. Nothing at all happens unless another person plays here.
 */
export function useTurnAlerts({
  view,
  turns,
  ready,
  refresh,
}: {
  view: TableView | null;
  /** The story as the page has it, oldest first. */
  turns: readonly { turnId: string; actorId: string }[];
  /** The story has been read at least once: what is in it by then is not news. */
  ready: boolean;
  /** Reads the story again; called now and then while the page is hidden, so that news can reach a hidden tab. */
  refresh?: () => void;
}): TurnAlerts {
  const together = playingTogether(view);
  const [alert, setAlert] = useState<TurnAlert | null>(null);
  const [announcement, setAnnouncement] = useState<TurnAlert | null>(null);
  const [away, setAway] = useState(0);
  const count = useRef(0);
  const seenTurns = useRef<Set<string> | null>(null);
  const wasYourTurn = useRef<boolean | null>(null);

  const raise = useCallback((words: string) => {
    count.current += 1;
    const said = { id: `alert:${count.current}`, words };
    setAlert(said);
    setAnnouncement(said);
    if (hidden()) setAway((value) => value + 1);
  }, []);

  // A fight's turn coming to the viewer.
  const yourTurn = view?.fight?.yourTurn ?? false;
  useEffect(() => {
    const before = wasYourTurn.current;
    wasYourTurn.current = yourTurn;
    if (together && before === false && yourTurn) raise("Your turn");
  }, [together, yourTurn, raise]);

  // Another player's turn landing while the page is hidden.
  useEffect(() => {
    if (!ready) seenTurns.current = null;
    if (!seenTurns.current) {
      if (ready) seenTurns.current = new Set(turns.map((turn) => turn.turnId));
      return;
    }
    const known = seenTurns.current;
    const fresh = turns.filter((turn) => !known.has(turn.turnId));
    for (const turn of fresh) known.add(turn.turnId);
    if (!together || !view || !hidden()) return;
    for (const turn of fresh) {
      const member = view.party.find((entry) => entry.actorId === turn.actorId);
      if (member && playedByOther(member, view)) raise(actedWords(member));
    }
  }, [turns, ready, together, view, raise]);

  // The count before the title, while the tab is hidden; gone again once the viewer looks.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const base = document.title.replace(PREFIX, "");
    document.title = away > 0 && hidden() ? `(${away}) ${base}` : base;
  }, [away]);
  useEffect(() => {
    const back = () => {
      if (hidden()) return;
      setAway(0);
      if (PREFIX.test(document.title)) document.title = document.title.replace(PREFIX, "");
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => {
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
      if (PREFIX.test(document.title)) document.title = document.title.replace(PREFIX, "");
    };
  }, []);

  // A notice goes a while after it can be seen. One raised in a hidden tab waits for the viewer to come back.
  const [visible, setVisible] = useState(() => !hidden());
  useEffect(() => {
    const changed = () => setVisible(!hidden());
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);
  useEffect(() => {
    if (!alert || !visible) return;
    const timer = setTimeout(() => setAlert((current) => (current?.id === alert.id ? null : current)), ALERT_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [alert, visible]);

  // A hidden tab reads nothing by itself; while others play, read the story now and then so their turns can arrive.
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    if (!together || visible) return;
    const timer = setInterval(() => refreshRef.current?.(), HIDDEN_READ_MS);
    return () => clearInterval(timer);
  }, [together, visible]);

  const dismiss = useCallback(() => setAlert(null), []);
  return { alert: together ? alert : null, announcement: together ? announcement : null, dismiss };
}
