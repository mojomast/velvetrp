import { useEffect, useRef, useState } from "react";
import type { StorySoFar } from "@velvet/contracts";
import { callName, listed } from "./playWords";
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

const openedKey = (sessionId: string) => `velvet.story-opened.v1:${sessionId}`;

/** Whether this device has shown this room before; from now on it has. */
function firstTimeHere(sessionId: string): boolean {
  try {
    const known = localStorage.getItem(openedKey(sessionId)) !== null;
    localStorage.setItem(openedKey(sessionId), "1");
    return !known;
  } catch {
    return false;
  }
}

/** Another welcome has already told this device the story so far, so the recap need not come for a new device. */
export function markStoryOpened(sessionId: string): void {
  try {
    localStorage.setItem(openedKey(sessionId), "1");
  } catch {
    /* best effort */
  }
}

const clipped = (words: string): string =>
  words.length > 200 ? `${words.slice(0, 198).replace(/\s+\S*$/u, "")}…` : words;

/** With fewer turns than this there is nothing yet to be reminded of. */
const ENOUGH_TURNS = 3;
const MOST_SENTENCES = 5;
const MOST_AIMS = 3;

/** The last chapter in a few sentences; without one, what the latest turns changed. */
function remind(story: StorySoFar): string {
  const chapter = story.chapters.at(-1)?.text;
  if (chapter) {
    const sentences = chapter.replace(/\s+/gu, " ").match(/[^.!?]+(?:[.!?]+["”’]?|$)\s*/gu) ?? [chapter];
    return sentences.slice(-MOST_SENTENCES).join("").trim();
  }
  const changes = story.latest.flatMap((turn) => turn.changes).filter((line) => !/^\d+ minutes? pass/u.test(line));
  return [...new Set(changes)]
    .slice(-MOST_SENTENCES)
    .map((line) => (/[.!?]$/u.test(line) ? line : `${line}.`))
    .join(" ");
}

/** The story so far in one sentence, the newest; null while there is nothing to tell. */
export function storyLine(story: StorySoFar): string | null {
  const words = remind(story);
  if (!words) return null;
  const sentences = words.match(/[^.!?]+(?:[.!?]+["”’]?|$)\s*/gu) ?? [words];
  return clipped(sentences.at(-1)!.trim());
}

/** "Orra and Tessel are at Slake-Head. Wren is at Cold Kiln." */
function whereabouts(story: StorySoFar): string {
  const places = [...new Set(story.heroes.flatMap((hero) => hero.place ?? []))];
  return [
    ...places.map((place) => {
      const there = story.heroes.filter((hero) => hero.place === place).map((hero) => callName(hero.name));
      return `${listed(there)} ${there.length > 1 ? "are" : "is"} at ${place}.`;
    }),
    ...(story.companions.length ? [`Travelling with you: ${listed(story.companions)}.`] : []),
  ].join(" ");
}

/** For whoever comes back: a few sentences, where everybody is, what is open, and one button. */
function WelcomeBack({ story, onGoOn }: { story: StorySoFar; onGoOn: () => void }) {
  const open = story.heroes.flatMap((hero) => hero.aims.filter((aim) => aim.open.length > 0));
  const last = story.latest.at(-1);
  return (
    <>
      <h3>Previously</h3>
      {Date.now() - Date.parse(story.lastPlayedAt) >= AWAY_MS && (
        <p className="story-so-far-away">You last played {away(story.lastPlayedAt)} ago.</p>
      )}
      <p>{remind(story)}</p>
      <p>
        {whereabouts(story)}
        {last && ` The last thing ${callName(last.hero)} did: ${clipped(last.declaration)}`}
      </p>
      {(open.length > 0 || story.clocks.length > 0) && (
        <>
          <h4>Still open</h4>
          <ul>
            {open.slice(0, MOST_AIMS).map((aim, index) => (
              <li key={`aim:${index}`}>
                <strong>{aim.title}</strong>: {aim.open[0]}
              </li>
            ))}
            {story.clocks.slice(0, 2).map((clock, index) => (
              <li key={`clock:${index}`}>
                {clock.name}: {clock.filled} of {clock.segments}
              </li>
            ))}
          </ul>
        </>
      )}
      <button type="button" onClick={onGoOn}>
        Go on
      </button>
    </>
  );
}

/**
 * The story so far. As a welcome back (`returning`) it shows itself once, only after some time away or on a device
 * that is new to this story, and goes as soon as the player goes on. In the Journal it is always there and follows
 * the latest turn.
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
  const [newHere, setNewHere] = useState(false);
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
    if (returning && firstTimeHere(sessionId)) setNewHere(true);
  }, [returning, sessionId]);
  useEffect(() => {
    if (returning && playing) setDismissed(true);
  }, [playing, returning]);

  const due =
    story !== null &&
    (Date.now() - Date.parse(story.lastPlayedAt) >= AWAY_MS || (newHere && story.latest.length >= ENOUGH_TURNS));
  const shown = !dismissed && (!returning || due) ? story : null;
  useEffect(() => {
    // Inside the conversation, start at the top of the recap instead of the end of it.
    const card = cardRef.current;
    const log = card?.closest('[role="log"]');
    if (returning && shown && card && log)
      log.scrollTop += card.getBoundingClientRect().top - log.getBoundingClientRect().top;
  }, [returning, shown]);
  if (!shown) return null;

  if (returning)
    return (
      <section className="story-so-far" data-returning="true" aria-label="Previously" ref={cardRef}>
        <WelcomeBack
          story={shown}
          onGoOn={() => {
            setDismissed(true);
            document.getElementById("table-action")?.focus();
          }}
        />
      </section>
    );

  const earlier = shown.chapters.slice(0, -1);
  const latest = shown.chapters.at(-1);
  const aims = shown.heroes.flatMap((hero) => hero.aims.map((aim) => ({ ...aim, hero: hero.name })));
  const places = shown.heroes.filter((hero) => hero.place);
  return (
    <section className="story-so-far" aria-label="Previously" ref={cardRef}>
      <h3>Previously</h3>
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
