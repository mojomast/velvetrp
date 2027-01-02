import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TableView } from "@velvet/contracts";
import { actedWords, playedByOther, playingTogether } from "./togetherWords";

/** How long a notice stays once the viewer can see it. */
export const ALERT_SHOWN_MS = 8_000;
/** How soon the story is read again while the page is hidden and others play. */
export const HIDDEN_READ_MS = 10_000;
/** The longest wait between those reads: each read that finds nothing new doubles the wait, up to this. */
export const HIDDEN_READ_MAX_MS = 60_000;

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
  ownHeroIds = null,
  scope = "",
}: {
  view: TableView | null;
  /** The story as the page has it, oldest first. */
  turns: readonly { turnId: string; actorId: string }[];
  /** The story has been read at least once: what is in it by then is not news. */
  ready: boolean;
  /**
   * Reads the story again; called now and then while the page is hidden, so that news can reach a hidden tab. Answers
   * whether the story changed: while it does not, the reads come further apart.
   */
  refresh?: () => Promise<boolean> | boolean | void;
  /** Every hero a player plays (see OwnHeroes); null for an owner or GM. Their turns are never news to them. */
  ownHeroIds?: readonly string[] | null;
  /**
   * Which story and hero this is (campaign, room, hero). The story as first read is not news; only a change of scope
   * reads it afresh, so a read that fails for a moment loses no turns.
   */
  scope?: string;
}): TurnAlerts {
  const mineKey = ownHeroIds === null ? null : ownHeroIds.join("\n");
  const mine = useMemo(() => (mineKey === null ? null : new Set(mineKey ? mineKey.split("\n") : [])), [mineKey]);
  const together = playingTogether(view, mine);
  const [alert, setAlert] = useState<TurnAlert | null>(null);
  const [announcement, setAnnouncement] = useState<TurnAlert | null>(null);
  const [away, setAway] = useState(0);
  const count = useRef(0);
  /** The notice up now, so that the same words are not put up again on top of it. */
  const shown = useRef<TurnAlert | null>(null);
  const seenTurns = useRef<Set<string> | null>(null);
  const seenScope = useRef(scope);
  /** The last fight turn seen, for the hero the viewer plays then; null until the table has been read once. */
  const lastFight = useRef<{ hero: string | null; yourTurn: boolean } | null>(null);

  useEffect(() => {
    shown.current = alert;
  }, [alert]);

  const raise = useCallback((words: string) => {
    if (hidden()) setAway((value) => value + 1);
    // The same notice is still up: say it once.
    if (shown.current?.words === words) return;
    count.current += 1;
    const said = { id: `alert:${count.current}`, words };
    shown.current = said;
    setAlert(said);
    setAnnouncement(said);
  }, []);

  // A fight's turn coming to the viewer. The first table read, and a switch to another hero, are not news.
  const hasView = view !== null;
  const hero = view?.party.find((member) => member.you)?.actorId ?? null;
  const yourTurn = view?.fight?.yourTurn ?? false;
  useEffect(() => {
    if (!hasView) return;
    const before = lastFight.current;
    lastFight.current = { hero, yourTurn };
    if (together && before && before.hero === hero && !before.yourTurn && yourTurn) raise("Your turn");
  }, [hasView, hero, together, yourTurn, raise]);

  // Another player's turn landing while the page is hidden.
  useEffect(() => {
    if (seenScope.current !== scope) {
      seenScope.current = scope;
      seenTurns.current = null;
    }
    // Not read yet, or a read failed for now: what was known stays known, so turns that land meanwhile are still news.
    if (!ready) return;
    const known = seenTurns.current;
    // The story as first read, after a reload too, is not news.
    if (!known) {
      seenTurns.current = new Set(turns.map((turn) => turn.turnId));
      return;
    }
    // Only turns after the newest one already known are news: an older part of the story read in later never is, and
    // a story with none of the known turns in it is another story, read afresh.
    let newest = -1;
    turns.forEach((turn, at) => {
      if (known.has(turn.turnId)) newest = at;
    });
    const fresh = known.size > 0 && newest === -1 ? [] : turns.slice(newest + 1);
    for (const turn of turns) known.add(turn.turnId);
    if (!together || !view || !hidden()) return;
    for (const turn of fresh) {
      const member = view.party.find((entry) => entry.actorId === turn.actorId);
      if (member && playedByOther(member, view, mine)) raise(actedWords(member));
    }
  }, [turns, ready, together, view, mine, raise, scope]);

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
  // While nothing changes the reads come further apart (10 s, 20 s, 40 s, then each minute); news, or the viewer
  // looking again, starts over.
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    if (!together || visible) return;
    let alive = true;
    let wait = HIDDEN_READ_MS;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      let changed = false;
      try {
        changed = (await refreshRef.current?.()) === true;
      } catch {
        /* nothing new, as far as anyone can tell */
      }
      if (!alive) return;
      wait = changed ? HIDDEN_READ_MS : Math.min(wait * 2, HIDDEN_READ_MAX_MS);
      timer = setTimeout(() => void read(), wait);
    };
    timer = setTimeout(() => void read(), wait);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [together, visible]);

  const dismiss = useCallback(() => setAlert(null), []);
  return { alert: together ? alert : null, announcement: together ? announcement : null, dismiss };
}
