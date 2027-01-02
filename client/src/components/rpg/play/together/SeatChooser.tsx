import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { RoomSeats, TakeSeatRequest } from "@velvet/contracts";
import { ApiError } from "../../../../api";
import "./seatChooser.css";

export interface SeatChooserApi {
  getRoomSeats: (campaignId: string, sessionId: string) => Promise<RoomSeats>;
  takeRoomSeat: (campaignId: string, sessionId: string, input: TakeSeatRequest) => Promise<{ actorId: string }>;
}

/** Brings a hero the player has just made: given to the creator, which calls it once the hero is finished. */
export type BringHero = (campaignCharacterId: string) => Promise<{ actorId: string }>;

export interface SeatChooserProps {
  campaignId: string;
  sessionId: string;
  api: SeatChooserApi;
  /** Called once a hero is theirs; the page reads the room again so they play it. */
  onSeated: (actorId: string) => void | Promise<void>;
  /** Optional: the hero maker, for "Make my own hero". It calls `bring` with the finished hero. */
  creator?: (bring: BringHero, close: () => void) => ReactNode;
  /** Bumps when the table changes, for instance when a fight ends. */
  refreshKey?: number | string;
  /** Shown instead whenever there is nothing to choose: the ordinary composer. */
  children?: ReactNode;
  /** Told whether the chooser stands in the composer's place now (true) or has given way to `children` (false). */
  onShown?: (shown: boolean) => void;
}

const TAKEN = "Someone else just took that hero. Pick another one.";

/**
 * For a player who has just joined and has no hero here yet: the heroes nobody plays, each with a button to play it,
 * and a way to make one of their own when there is room. It stands where the composer is, and gives way to it as soon
 * as there is nothing to choose.
 */
export function SeatChooser({
  campaignId,
  sessionId,
  api,
  onSeated,
  creator,
  refreshKey,
  children,
  onShown,
}: SeatChooserProps) {
  const [seats, setSeats] = useState<RoomSeats | null | "failed">(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [words, setWords] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  /** A hero they finished that has not joined the room yet. */
  const [made, setMade] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  const read = useCallback(async () => {
    try {
      const value = await api.getRoomSeats(campaignId, sessionId);
      if (alive.current) setSeats(value);
      return value;
    } catch {
      if (alive.current) setSeats("failed");
      return null;
    }
  }, [api, campaignId, sessionId]);
  useEffect(() => {
    void read();
  }, [read, refreshKey]);

  /** Takes a seat; a lost race reads the list again and says so. */
  const take = useCallback(
    async (input: TakeSeatRequest, key: string): Promise<{ actorId: string }> => {
      setBusy(key);
      setWords(null);
      let seat: { actorId: string };
      try {
        seat = await api.takeRoomSeat(campaignId, sessionId, input);
      } catch (error) {
        const fresh = await read();
        if (alive.current) {
          const taken = error instanceof ApiError && error.code === "RPG_SEAT_TAKEN";
          setWords(
            fresh && typeof fresh === "object" && fresh.fighting
              ? null
              : taken
                ? "actorId" in input
                  ? TAKEN
                  : "Your hero couldn’t join this room just now. Try again in a moment."
                : "That didn’t work. Try again in a moment.",
          );
        }
        if (alive.current) setBusy(null);
        throw error;
      }
      try {
        await onSeated(seat.actorId);
      } catch {
        if (alive.current) setWords("The hero is yours. Reload the page to start playing.");
      }
      if (alive.current) setBusy(null);
      return seat;
    },
    [api, campaignId, sessionId, onSeated, read],
  );

  // A failed look-up keeps the chooser up with a way to look again: the composer is no use without a hero.
  const gaveWay = seats !== null && seats !== "failed" && !seats.choosing;
  const onShownRef = useRef(onShown);
  onShownRef.current = onShown;
  useEffect(() => onShownRef.current?.(!gaveWay), [gaveWay]);

  if (seats === null)
    return (
      <p className="seat-chooser-wait" role="status">
        Looking for a hero for you…
      </p>
    );
  if (seats === "failed")
    return (
      <section className="seat-chooser" aria-label="Choose your hero">
        <p role="alert">The free heroes couldn’t be looked up just now.</p>
        <button type="button" onClick={() => void read()}>
          Look again
        </button>
      </section>
    );
  if (!seats.choosing) return <>{children}</>;

  if (making && creator)
    return (
      <section className="seat-chooser seat-chooser-making" aria-label="Make your hero">
        {creator(
          (campaignCharacterId) => {
            setMade(campaignCharacterId);
            return take({ campaignCharacterId }, "own");
          },
          () => setMaking(false),
        )}
      </section>
    );

  const canMake = seats.room && Boolean(creator);
  return (
    <section className="seat-chooser" aria-labelledby="seat-chooser-heading">
      <h2 id="seat-chooser-heading">Choose your hero</h2>
      {seats.fighting ? (
        <>
          <p>A fight is going on right now. You can pick a hero and join in as soon as it ends.</p>
          <button type="button" onClick={() => void read()}>
            Look again
          </button>
        </>
      ) : (
        <>
          <p>
            {seats.heroes.length > 0
              ? "These heroes are free for you to play."
              : canMake
                ? "Every hero here already has a player, but you can make your own."
                : "Every hero here already has a player and the table is full. Ask whoever runs the game to make room."}
          </p>
          {words && <p role="alert">{words}</p>}
          {seats.heroes.length > 0 && (
            <ul className="seat-chooser-heroes">
              {seats.heroes.map((hero) => (
                <li key={hero.actorId}>
                  <div>
                    <strong>{hero.name}</strong>
                    {hero.about && <span>{hero.about}</span>}
                  </div>
                  <button
                    type="button"
                    className="primary"
                    disabled={busy !== null}
                    aria-label={`Play this hero: ${hero.name}`}
                    onClick={() => void take({ actorId: hero.actorId }, hero.actorId).catch(() => {})}
                  >
                    {busy === hero.actorId ? "Joining…" : "Play this hero"}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {made ? (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void take({ campaignCharacterId: made }, "own").catch(() => {})}
            >
              {busy === "own" ? "Joining…" : "Bring in the hero you made"}
            </button>
          ) : (
            canMake && (
              <button type="button" disabled={busy !== null} onClick={() => setMaking(true)}>
                Make my own hero
              </button>
            )
          )}
        </>
      )}
    </section>
  );
}
