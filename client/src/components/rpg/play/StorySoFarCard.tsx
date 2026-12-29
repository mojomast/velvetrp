import { useEffect, useRef, useState } from "react";
import type { StorySoFar } from "@velvet/contracts";
import "./storySoFar.css";

export interface StorySoFarApi {
  getStorySoFar: (campaignId: string, sessionId: string) => Promise<StorySoFar | null>;
}

/** Someone who only reloaded the page still knows what happened. */
const AWAY_MS = 2 * 60 * 60 * 1000;

const away = (since: string): string => {
  const hours = Math.floor((Date.now() - Date.parse(since)) / 3_600_000);
  if (hours < 48) return `${hours} hours`;
  return `${Math.floor(hours / 24)} days`;
};

/**
 * The story so far. As a welcome back (`returning`) it shows itself once, only after some time away, and goes as
 * soon as the player carries on. In the Journal it is always there and follows the latest turn.
 */
export function StorySoFarCard({
  campaignId,
  sessionId,
  getStorySoFar,
  returning = false,
  playing = false,
  refreshKey = "",
}: StorySoFarApi & {
  campaignId: string;
  sessionId: string;
  returning?: boolean;
  /** A turn is under way, so the player has picked the story up. */
  playing?: boolean;
  refreshKey?: string;
}) {
  const [story, setStory] = useState<StorySoFar | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const cardRef = useRef<HTMLElement>(null);

  useEffect(() => {
    let current = true;
    getStorySoFar(campaignId, sessionId)
      .then((value) => {
        if (current) setStory(value);
      })
      // A recap is a courtesy: without one the room works as ever, and an earlier one stays.
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [campaignId, getStorySoFar, refreshKey, sessionId]);

  useEffect(() => {
    if (returning && playing) setDismissed(true);
  }, [playing, returning]);

  const shown =
    story && !dismissed && !(returning && Date.now() - Date.parse(story.lastPlayedAt) < AWAY_MS) ? story : null;
  useEffect(() => {
    // Inside the conversation, start at the top of the recap instead of the end of it.
    const card = cardRef.current;
    const log = card?.closest('[role="log"]');
    if (returning && shown && card && log)
      log.scrollTop += card.getBoundingClientRect().top - log.getBoundingClientRect().top;
  }, [returning, shown]);
  if (!shown) return null;

  const earlier = shown.chapters.slice(0, -1);
  const latest = shown.chapters.at(-1);
  const aims = shown.heroes.flatMap((hero) => hero.aims.map((aim) => ({ ...aim, hero: hero.name })));
  const places = shown.heroes.filter((hero) => hero.place);
  return (
    <section className="story-so-far" aria-label="Previously" ref={cardRef}>
      <header>
        <h3>Previously</h3>
        {returning && (
          <button type="button" onClick={() => setDismissed(true)}>
            Carry on
          </button>
        )}
      </header>
      {returning && <p className="story-so-far-away">Welcome back. You last played {away(shown.lastPlayedAt)} ago.</p>}
      {earlier.length > 0 && (
        <details>
          <summary>Earlier</summary>
          {earlier.map((chapter, index) => (
            <p key={`${chapter.createdAt}:${index}`}>{chapter.text}</p>
          ))}
        </details>
      )}
      {latest && <p>{latest.text}</p>}
      <h4>Where you left off</h4>
      <ul>
        {shown.latest.map((turn, index) => (
          <li key={index}>
            <strong>{turn.hero}:</strong> {turn.declaration}
            {turn.changes.length > 0 && <small> {turn.changes.join(". ")}</small>}
          </li>
        ))}
      </ul>
      {places.length > 0 && (
        <p>
          {places.map((hero) => `${hero.name} is at ${hero.place}`).join("; ")}.
          {shown.companions.length > 0 && ` Travelling with you: ${shown.companions.join(", ")}.`}
        </p>
      )}
      {(aims.length > 0 || shown.clocks.length > 0) && (
        <>
          <h4>Still open</h4>
          <ul>
            {aims.map((aim, index) => (
              <li key={`aim:${index}`}>
                <strong>{aim.title}</strong> ({aim.hero}): {aim.open.join("; ")}
              </li>
            ))}
            {shown.clocks.map((clock, index) => (
              <li key={`clock:${index}`}>
                {clock.name}: {clock.filled} of {clock.segments}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
