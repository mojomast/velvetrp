import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import type { StoryReplay } from "@velvet/contracts";
import { heroHues, heroNumber } from "../heroColors";
import { callName, listed } from "../playWords";
import { ScenePicture } from "../scene/ScenePicture";
import { SaveReplay } from "./SaveReplay";
import { digestOf, type Digest } from "./storyDigest";
import "./storyEnding.css";

export interface StoryReplayApi {
  getStoryReplay: (campaignId: string, sessionId: string) => Promise<StoryReplay>;
}
type Reading = { kind: "reading" } | { kind: "failed" } | { kind: "here"; story: StoryReplay };

const times = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** What the sitting came to. Whatever was not recorded is not mentioned. */
function Today({ story, digest }: { story: StoryReplay; digest: Digest }) {
  const hues = heroHues(story.heroes.map((hero) => hero.actorId));
  const speaker = story.heroes.find((hero) => hero.name === digest.best?.hero);
  return (
    <>
      <h3>{digest.today ? "What happened today" : "What happened last time"}</h3>
      <ol className="ending-lines">
        {digest.lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ol>
      {digest.best && (
        <figure
          className="ending-quote"
          style={speaker && ({ "--hero": `var(--hero-${heroNumber(hues, speaker.actorId)})` } as CSSProperties)}
        >
          <blockquote>“{digest.best.words}”</blockquote>
          <figcaption>{digest.best.hero}</figcaption>
        </figure>
      )}
      <dl className="ending-facts">
        {digest.people.length > 0 && (
          <div>
            <dt>People you met</dt>
            <dd>{listed(digest.people)}</dd>
          </div>
        )}
        {digest.won + digest.lost > 0 && (
          <div>
            <dt>Rolls</dt>
            <dd>
              {digest.won} won, {digest.lost} lost
            </dd>
          </div>
        )}
        {digest.open.map((aim) => (
          <div key={`${aim.hero}:${aim.title}`}>
            <dt>Still open for {callName(aim.hero)}</dt>
            <dd>
              {aim.title}: {aim.open.map((step) => step.charAt(0).toLowerCase() + step.slice(1)).join("; ")}
            </dd>
          </div>
        ))}
      </dl>
    </>
  );
}

/** The last page of a sitting, over the whole screen. `saving` opens it at the saving part. */
function EndingPage({
  campaignId,
  sessionId,
  getStoryReplay,
  saving = false,
  onClose,
}: StoryReplayApi & { campaignId: string; sessionId: string; saving?: boolean; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const saveRef = useRef<HTMLDivElement>(null);
  const [reading, setReading] = useState<Reading>({ kind: "reading" });
  const [save, setSave] = useState(saving);

  const read = useCallback(() => {
    let current = true;
    setReading({ kind: "reading" });
    getStoryReplay(campaignId, sessionId).then(
      (story) => current && setReading({ kind: "here", story }),
      () => current && setReading({ kind: "failed" }),
    );
    return () => {
      current = false;
    };
  }, [campaignId, getStoryReplay, sessionId]);
  useEffect(read, [read]);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal?.();
    headingRef.current?.focus();
  }, []);
  const ready = reading.kind === "here";
  useEffect(() => {
    if (save && ready && !saving) saveRef.current?.scrollIntoView?.({ block: "start" });
  }, [ready, save, saving]);

  const story = reading.kind === "here" ? reading.story : null;
  const last = story?.turns.at(-1);
  const at = last?.heroes[last.hero]?.place ?? null;
  const place = at === null ? null : story!.places[at]!;
  const digest = story && last ? digestOf(story) : null;
  const when = last?.time ? `Day ${last.time.day}, ${last.time.words}` : null;
  return (
    <dialog
      ref={dialogRef}
      className="story-ending"
      aria-labelledby="story-ending-heading"
      onClose={onClose}
      onCancel={onClose}
    >
      {place && (
        <div className="ending-picture">
          <ScenePicture
            view={{
              place: place.name,
              time: last!.time,
              look: place.look,
              description: place.description ?? undefined,
            }}
            label={[place.name, last!.time?.words].filter(Boolean).join(", ")}
          />
        </div>
      )}
      <header data-picture={place !== null}>
        <h2 id="story-ending-heading" ref={headingRef} tabIndex={-1}>
          {saving ? "Replay" : "End for today"}
        </h2>
        {story && <p>{[story.title, place?.name, when].filter(Boolean).join(". ")}</p>}
      </header>
      <div className="ending-page">
        {reading.kind === "reading" && <p role="status">Reading the story back.</p>}
        {reading.kind === "failed" && (
          <div role="alert">
            <p>The story could not be read back. Nothing is lost.</p>
            <button type="button" onClick={read}>
              Try again
            </button>
          </div>
        )}
        {story && !digest && <p>Nothing has happened yet. After the first turn there is something to look back on.</p>}
        {digest && !saving && <Today story={story!} digest={digest} />}
        {digest && saving && (
          <p>
            {times(story!.turns.length, "turn")} with {listed(story!.heroes.map((hero) => callName(hero.name)))}.
          </p>
        )}
        {digest && save && (
          <div ref={saveRef}>
            <SaveReplay story={story!} />
          </div>
        )}
      </div>
      <footer>
        <button type="button" onClick={onClose}>
          {saving ? "Close" : "Keep playing"}
        </button>
        {digest && !save && (
          <button type="button" className="ending-main" onClick={() => setSave(true)}>
            Save the replay
          </button>
        )}
      </footer>
    </dialog>
  );
}

/** A button that opens the last page: "End for today" at the table, "Replay" on the campaign's page. */
export function StoryEndingButton({
  saving = false,
  className,
  ...page
}: StoryReplayApi & { campaignId: string; sessionId: string; saving?: boolean; className?: string }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={button}
        type="button"
        className={className}
        aria-haspopup="dialog"
        onClick={() => {
          button.current?.closest("dialog")?.close();
          setOpen(true);
        }}
      >
        {saving ? "Replay" : "End for today"}
      </button>
      {open &&
        createPortal(
          <EndingPage
            {...page}
            saving={saving}
            onClose={() => {
              setOpen(false);
              // The menu this was opened from is closed by now; its own button is the way back.
              const from = button.current?.closest("dialog")
                ? document.querySelector<HTMLElement>(".table-menu-button")
                : button.current;
              queueMicrotask(() => from?.focus());
            }}
          />,
          document.body,
        )}
    </>
  );
}
