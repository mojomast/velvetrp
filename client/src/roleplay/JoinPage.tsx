import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, ApiInputError, getCampaignPlayBootstrap } from "../api";
import { redeemInvite } from "../togetherApi";
import { isJoinRoute, madeInviteHere, parseJoinLink, roomAddressFor, type JoinLink } from "./JoinLink";
import "./join.css";

const NAME_LIMIT = 40;

type Redeem = (token: string, name?: string) => Promise<unknown>;

/** The part this browser already has in the game the link is for, or null when it has none or nobody can tell. */
export type PartHere = (campaignId: string, sessionId: string) => Promise<string | null>;

/** How long the join page waits to learn whether this browser is already in the game, before it lets them join. */
export const PART_CHECK_MS = 4_000;

/**
 * Reads the room as whoever this browser is signed in as now, and changes nothing. A browser that is in no game, or an
 * answer that never comes, reads as null. Without remote sign-in, every browser with no session reads as the owner, a
 * friend's too; so "owner" counts only in a browser that made an invite to this game.
 */
export const partHere: PartHere = async (campaignId, sessionId) => {
  try {
    const { role } = (await getCampaignPlayBootstrap(campaignId, sessionId)).principal;
    return role === "owner" && !madeInviteHere(campaignId) ? null : role;
  } catch {
    return null;
  }
};

/** What happens to this browser if it joins with the link anyway, for the part it already has. */
export function alreadyHereWords(role: string): string {
  if (role === "owner" || role === "gm")
    return "This browser already runs this game. If you join with this link here, this browser becomes the new player and stops running the game. To invite a friend, send the link to them instead.";
  if (role === "player")
    return "This browser already plays in this game. Joining again here makes a new player and leaves your hero behind.";
  return "This browser is already in this game. Joining again here makes it a new player.";
}

/** What went wrong with an invite, in words for the friend who opened it. */
export function joinProblemWords(error: unknown): string {
  if (error instanceof ApiInputError) return BROKEN;
  if (error instanceof ApiError) {
    if (error.code === "RPG_INVITE_INVALID")
      return "This link has been used already or has run out. Ask whoever sent it for a new one.";
    if (error.code === "RPG_INVITES_NOT_SET_UP")
      return "This game can’t let other people join yet. Let whoever sent the link know, so they can set it up.";
    if (error.status === 400) return BROKEN;
    if (error.status === 404) return "This game isn’t open for joining right now. Ask whoever sent the link.";
  }
  return "The game couldn’t be reached. Check your connection and try again.";
}
const BROKEN = "This link doesn’t look right. Open the link you were sent again, and check that all of it was copied.";

/** Whether trying again could help, or only a new link will. */
const canRetry = (error: unknown) =>
  !(error instanceof ApiInputError) && !(error instanceof ApiError && error.status >= 400 && error.status < 500);

export interface JoinPageProps {
  /** The invite read from the address, or null when the address was a broken one. */
  link: JoinLink | null;
  onJoined: (link: JoinLink) => void;
  /** Back to the game this browser already has, without using the invite up. Defaults to onJoined. */
  onBack?: (link: JoinLink) => void;
  redeem?: Redeem;
  /** See partHere. */
  part?: PartHere;
}

/**
 * The page an invite link opens. It takes the token off the address bar straight away, asks the friend for a name, uses
 * the invite up and then takes them to the room they were invited to.
 */
export function JoinPage({ link, onJoined, onBack = onJoined, redeem = redeemInvite, part = partHere }: JoinPageProps) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ words: string; retry: boolean } | null>(
    link ? null : { words: BROKEN, retry: false },
  );
  const inputRef = useRef<HTMLInputElement>(null);
  /** The part this browser already has here, once known; cleared when they choose to join anyway. */
  const [already, setAlready] = useState<string | null>(null);
  const joinAnyway = useRef(false);
  // Asked once, before anything is used up: the owner opening their own link must not quietly become the new player.
  const [check] = useState<Promise<string | null>>(() =>
    link
      ? Promise.race([
          part(link.campaignId, link.sessionId).catch(() => null),
          new Promise<null>((done) => setTimeout(() => done(null), PART_CHECK_MS)),
        ])
      : Promise.resolve(null),
  );
  useEffect(() => {
    let alive = true;
    void check.then((role) => {
      if (alive && role && !joinAnyway.current) setAlready(role);
    });
    return () => {
      alive = false;
    };
  }, [check]);

  useEffect(() => {
    // The token is kept in memory from here on; history, tabs and shared screens never show it again.
    try {
      window.history.replaceState(null, "", `${window.location.pathname}#/join`);
    } catch {
      /* the address bar is a convenience */
    }
    inputRef.current?.focus();
  }, []);

  async function join(event: FormEvent) {
    event.preventDefault();
    const called = name.trim();
    if (!link || busy || !called) return;
    setBusy(true);
    setProblem(null);
    const role = await check;
    if (role && !joinAnyway.current) {
      setAlready(role);
      setBusy(false);
      return;
    }
    try {
      await redeem(link.token, called);
      try {
        window.history.replaceState(null, "", roomAddressFor(window.location.pathname, link));
      } catch {
        /* the room still opens */
      }
      onJoined(link);
    } catch (error) {
      setProblem({ words: joinProblemWords(error), retry: canRetry(error) });
      setBusy(false);
    }
  }

  function goBack() {
    if (!link) return;
    try {
      window.history.replaceState(null, "", roomAddressFor(window.location.pathname, link));
    } catch {
      /* the game still opens */
    }
    onBack(link);
  }

  const usable = link !== null && (problem === null || problem.retry);
  return (
    <main className="join-page">
      <section className="join-card" aria-labelledby="join-heading">
        <p className="join-kicker">Velvet</p>
        <h1 id="join-heading">You’re invited to a game</h1>
        {link && already ? (
          <div className="join-already">
            <p role="alert">{alreadyHereWords(already)}</p>
            <div className="join-choices">
              <button type="button" className="primary" onClick={goBack}>
                Go back to the game
              </button>
              <button
                type="button"
                onClick={() => {
                  joinAnyway.current = true;
                  setAlready(null);
                  requestAnimationFrame(() => inputRef.current?.focus());
                }}
              >
                Join anyway
              </button>
            </div>
          </div>
        ) : usable ? (
          <form onSubmit={(event) => void join(event)}>
            <label htmlFor="join-name">What should the others call you?</label>
            <input
              ref={inputRef}
              id="join-name"
              value={name}
              maxLength={NAME_LIMIT}
              autoComplete="nickname"
              disabled={busy}
              onChange={(event) => setName(event.target.value.slice(0, NAME_LIMIT))}
            />
            <p className="join-hint">You can pick or make your hero next.</p>
            {problem && <p role="alert">{problem.words}</p>}
            <button type="submit" className="primary" disabled={busy || !name.trim()}>
              {busy ? "Joining…" : problem ? "Try again" : "Join the game"}
            </button>
          </form>
        ) : (
          <p role="alert">{problem?.words ?? BROKEN}</p>
        )}
      </section>
    </main>
  );
}

/**
 * Shows the join page instead of the app while the address is an invite link. Once the invite is used the app starts,
 * signed in, at the room. The app itself only starts then, so it never reads anything as the wrong person.
 */
let invitesOpened = 0;

export function JoinGate({ children, redeem, part }: { children: ReactNode; redeem?: Redeem; part?: PartHere }) {
  const readInvite = (hash: string) =>
    isJoinRoute(hash) ? { link: parseJoinLink(hash), opened: ++invitesOpened } : null;
  const [invite, setInvite] = useState(() => readInvite(window.location.hash));
  const [joined, setJoined] = useState(false);
  const showing = useRef(false);
  showing.current = invite !== null && !joined;
  const handled = useRef(window.location.hash);
  useEffect(() => {
    // An invite pasted into a tab that is already open only changes the hash, so the gate listens for it too. A browser
    // can send both popstate and hashchange for one change, and the join page itself rewrites the address to `#/join`;
    // neither of those opens the page again.
    const onAddress = () => {
      const hash = window.location.hash;
      if (hash === handled.current || (hash === "#/join" && showing.current)) return;
      handled.current = hash;
      if (isJoinRoute(hash)) {
        setInvite(readInvite(hash));
        setJoined(false);
      } else if (showing.current) {
        // Leaving the join page with Back, before joining, goes back to the app.
        setInvite(null);
      }
    };
    window.addEventListener("hashchange", onAddress);
    window.addEventListener("popstate", onAddress);
    return () => {
      window.removeEventListener("hashchange", onAddress);
      window.removeEventListener("popstate", onAddress);
    };
  }, []);
  if (!invite || joined) return <>{children}</>;
  return (
    <JoinPage
      key={invite.opened}
      link={invite.link}
      redeem={redeem}
      part={part}
      onJoined={() => {
        // The join page has just rewritten the address without an event; the same link pasted again must still count.
        handled.current = window.location.hash;
        setJoined(true);
      }}
    />
  );
}
