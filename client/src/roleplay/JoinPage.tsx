import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, ApiInputError } from "../api";
import { redeemInvite } from "../togetherApi";
import { isJoinRoute, parseJoinLink, roomAddressFor, type JoinLink } from "./JoinLink";
import "./join.css";

const NAME_LIMIT = 40;

type Redeem = (token: string, name?: string) => Promise<unknown>;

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
  redeem?: Redeem;
}

/**
 * The page an invite link opens. It takes the token off the address bar straight away, asks the friend for a name, uses
 * the invite up and then takes them to the room they were invited to.
 */
export function JoinPage({ link, onJoined, redeem = redeemInvite }: JoinPageProps) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ words: string; retry: boolean } | null>(
    link ? null : { words: BROKEN, retry: false },
  );
  const inputRef = useRef<HTMLInputElement>(null);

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

  const usable = link !== null && (problem === null || problem.retry);
  return (
    <main className="join-page">
      <section className="join-card" aria-labelledby="join-heading">
        <p className="join-kicker">Velvet</p>
        <h1 id="join-heading">You’re invited to a game</h1>
        {usable ? (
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
export function JoinGate({ children, redeem }: { children: ReactNode; redeem?: Redeem }) {
  const [invite] = useState(() =>
    isJoinRoute(window.location.hash) ? { link: parseJoinLink(window.location.hash) } : null,
  );
  const [joined, setJoined] = useState(false);
  if (!invite || joined) return <>{children}</>;
  return <JoinPage link={invite.link} redeem={redeem} onJoined={() => setJoined(true)} />;
}
