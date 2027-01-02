import { useEffect, useRef, useState } from "react";
import type { CampaignInviteCreateResponse, RoomSeats } from "@velvet/contracts";
import { ApiError } from "../../../../api";
import { joinLinkFor } from "../../../../roleplay/JoinLink";
import "./invite.css";

export interface InvitePlayerApi {
  createPlayerInvite: (campaignId: string, expectedRevision: number) => Promise<CampaignInviteCreateResponse>;
  /** Optional: says up front whether this server can let anybody else sign in. */
  getRoomSeats?: (campaignId: string, sessionId: string) => Promise<RoomSeats>;
}

export interface InvitePlayerProps {
  campaignId: string;
  sessionId: string;
  api: InvitePlayerApi;
  /** Reads the game's latest revision, which a new invite must name. */
  readRevision: () => Promise<number>;
  /** Where this page is served from; the link is built on it. */
  base?: { origin: string; pathname: string };
}

/** Said when this server cannot sign anybody else in. */
export const NOT_SET_UP = "This server isn’t set up to let other people sign in yet, so nobody else can join for now.";
/** One short line on where whoever runs the server finds how to turn it on. */
export const NOT_SET_UP_HELP =
  "Whoever runs the server can turn it on with VELVET_SESSION_SECRET: see docs/operations.md.";

/**
 * Said beside a new link unless the server says that everybody must sign in there: without that, anyone who can reach
 * the server without signing in acts as the owner, and an invite keeps nobody out.
 */
export const OPEN_SERVER_WARNING =
  "On this server, anyone who can reach it without signing in acts as you, the owner. Only invite people you trust, and see docs/operations.md.";

type State =
  | { kind: "idle" }
  | { kind: "making" }
  | { kind: "ready"; link: string; expiresAt: string; safe: boolean }
  | { kind: "not-set-up" }
  | { kind: "failed"; words: string };

const code = (error: unknown) => (error instanceof ApiError ? error.code : null);

/** "Saturday at 14:05", or the date as well once it is more than a few days off. */
function untilWords(expiresAt: string): string {
  const at = new Date(expiresAt);
  const soon = at.getTime() - Date.now() < 6 * 24 * 3_600_000;
  const day = at.toLocaleDateString(
    undefined,
    soon ? { weekday: "long" } : { weekday: "long", month: "long", day: "numeric" },
  );
  const time = at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return `${day} at ${time}`;
}

/**
 * For whoever runs the game: makes a one-use link that lets a friend join as a player, and shows it to copy. The token
 * goes after the link's `#`, which browsers never send to the server.
 */
export function InvitePlayer({ campaignId, sessionId, api, readRevision, base = window.location }: InvitePlayerProps) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const linkRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  async function make() {
    setState({ kind: "making" });
    setCopied(null);
    let safe = false;
    try {
      if (api.getRoomSeats) {
        const seats = await api.getRoomSeats(campaignId, sessionId).catch(() => null);
        safe = seats?.invitesSafe === true;
        if (seats?.invites === false) {
          if (alive.current) setState({ kind: "not-set-up" });
          return;
        }
      }
      let invite: CampaignInviteCreateResponse;
      try {
        invite = await api.createPlayerInvite(campaignId, await readRevision());
      } catch (error) {
        // Something else in the game changed a moment ago: once more with the latest.
        if (code(error) !== "RPG_CAMPAIGN_STALE") throw error;
        invite = await api.createPlayerInvite(campaignId, await readRevision());
      }
      if (!alive.current) return;
      setState({
        kind: "ready",
        link: joinLinkFor(base, { campaignId, sessionId, token: invite.token }),
        expiresAt: invite.expiresAt,
        safe,
      });
    } catch (error) {
      if (!alive.current) return;
      if (code(error) === "RPG_INVITES_NOT_SET_UP") setState({ kind: "not-set-up" });
      else if (code(error) === "RPG_FORBIDDEN")
        setState({ kind: "failed", words: "Only whoever runs the game can invite players." });
      else if (code(error) === "RPG_CAMPAIGN_STALE")
        setState({ kind: "failed", words: "The game changed just now. Try again in a moment." });
      else setState({ kind: "failed", words: "The link couldn’t be made. Try again in a moment." });
    }
  }

  // Pressing either button takes it off the page for a moment, so focus would fall to the page: it goes to the new
  // link once there is one (which selects it), and to the button otherwise.
  const kind = state.kind;
  useEffect(() => {
    if (kind === "ready") linkRef.current?.focus();
    else if (document.activeElement === document.body || document.activeElement === null) buttonRef.current?.focus();
  }, [kind]);

  async function copy(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      if (alive.current) setCopied("yes");
    } catch {
      linkRef.current?.select();
      if (alive.current) setCopied("no");
    }
  }

  return (
    <section className="invite-player" aria-label="Invite a player">
      {state.kind === "ready" ? (
        <>
          <label htmlFor="invite-link">Send this link to a friend</label>
          <div className="invite-link-row">
            <input
              ref={linkRef}
              id="invite-link"
              readOnly
              value={state.link}
              onFocus={(event) => event.currentTarget.select()}
            />
            <button type="button" onClick={() => void copy(state.link)}>
              Copy link
            </button>
          </div>
          <p>It stops working on {untilWords(state.expiresAt)}, or once somebody has used it.</p>
          <p>
            Anyone with this link can join as a player, so only send it to someone you want at the table. Don’t open it
            yourself: this browser would join as the new player.
          </p>
          {!state.safe && <p className="invite-warning">{OPEN_SERVER_WARNING}</p>}
          <button type="button" className="ghost" onClick={() => void make()}>
            Invite someone else
          </button>
        </>
      ) : (
        <>
          {/* aria-disabled, not disabled: a disabled button would drop the focus while the link is being made. */}
          <button
            ref={buttonRef}
            type="button"
            aria-disabled={state.kind === "making" || undefined}
            onClick={() => {
              if (state.kind !== "making") void make();
            }}
          >
            {state.kind === "making" ? "Making a link…" : "Invite a player"}
          </button>
          {state.kind === "not-set-up" && (
            <div role="status">
              <p>{NOT_SET_UP}</p>
              <p className="invite-help">{NOT_SET_UP_HELP}</p>
            </div>
          )}
          {state.kind === "failed" && <p role="alert">{state.words}</p>}
        </>
      )}
      {/* Always on the page, so that what it says is read out when it changes. */}
      <p role="status" className="invite-said">
        {state.kind === "ready"
          ? copied === "yes"
            ? "Copied. Paste it into a message to your friend."
            : copied === "no"
              ? "The link is selected: copy it from there."
              : "Your invite link is ready."
          : ""}
      </p>
    </section>
  );
}
