import { useEffect, useId, useState } from "react";
import type { StorySoFar } from "@velvet/contracts";
import { callName } from "../playWords";
import { storyLine } from "../StorySoFarCard";
import { FirstMoves } from "./FirstMoves";
import { HOW_TO_PLAY, type FirstMove } from "./firstMoves";
import "./start.css";

const firstSentence = (text: string): string => {
  const sentence =
    text
      .replace(/\s+/gu, " ")
      .trim()
      .match(/^[^.!?]+[.!?]*/u)?.[0] ?? "";
  return sentence.length > 160 ? `${sentence.slice(0, 158).replace(/\s+\S*$/u, "")}…` : sentence;
};

/** What is going on, in a sentence: the story so far where there is one, or else where the hero stands. */
export function welcomeLine({
  story,
  place,
  description,
}: {
  story?: StorySoFar | null;
  place?: string | null;
  description?: string | null;
}): string {
  const previously = story ? storyLine(story) : null;
  if (previously) return `So far: ${previously}`;
  if (place && description) return `You are at ${place}. ${firstSentence(description)}`;
  if (place) return `You are at ${place}. The story is about to begin.`;
  return "The story is about to begin.";
}

/**
 * A first hello for a player who has not played here yet: who they play, what is going on, how to play in three
 * lines, and a few moves to start from. It goes when they put it away or start playing.
 */
export function WelcomeCard({
  heroName,
  campaignId,
  sessionId,
  place,
  description,
  getStorySoFar,
  moves,
  disabled,
  onPick,
  onDismiss,
  onHelp,
}: {
  heroName: string;
  campaignId: string;
  sessionId: string;
  place?: string | null;
  description?: string | null;
  getStorySoFar?: (campaignId: string, sessionId: string) => Promise<StorySoFar | null>;
  moves: readonly FirstMove[];
  disabled: boolean;
  onPick: (text: string) => void;
  onDismiss: () => void;
  onHelp: () => void;
}) {
  const id = useId();
  const [story, setStory] = useState<StorySoFar | null>(null);
  useEffect(() => {
    if (!getStorySoFar) return;
    let current = true;
    getStorySoFar(campaignId, sessionId)
      .then((value) => {
        if (current) setStory(value);
      })
      // Without the story so far the place still says enough.
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [campaignId, getStorySoFar, sessionId]);

  return (
    <section className="welcome-card" aria-labelledby={`${id}-title`}>
      <div className="welcome-card-head">
        <h2 id={`${id}-title`}>
          You are playing <strong>{callName(heroName)}</strong>
        </h2>
        <button type="button" className="welcome-card-close" onClick={onDismiss}>
          Got it
        </button>
      </div>
      <p className="welcome-card-line">{welcomeLine({ story, place, description })}</p>
      <ul className="welcome-card-how" aria-label="How to play">
        {HOW_TO_PLAY.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <FirstMoves moves={moves} disabled={disabled} onPick={onPick} label="Ways to start">
        <button type="button" className="first-moves-help" onClick={onHelp}>
          More help
        </button>
      </FirstMoves>
    </section>
  );
}
