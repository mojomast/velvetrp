import type { TableView } from "@velvet/contracts";
import type { TurnAlert } from "./useTurnAlerts";
import { writingWords, type OwnHeroes } from "./togetherWords";
import "./together.css";

/**
 * Beside the input, when others play here: who else is writing, quietly, and a polite line for a screen reader when
 * the viewer's turn comes or somebody acted while they were away. Empty in a game alone.
 */
export function TogetherLine({
  view,
  announcement,
  mine = null,
}: {
  view: TableView | null;
  announcement: TurnAlert | null;
  /** See OwnHeroes. */
  mine?: OwnHeroes;
}) {
  const writing = writingWords(view, mine);
  return (
    <>
      <p className="sr-only" aria-live="polite">
        {announcement && <span key={announcement.id}>{announcement.words}</span>}
      </p>
      {writing && (
        // Changes every few seconds; reading it out each time would drown the story.
        <p className="together-writing" aria-live="off">
          <span className="together-writing-dots" aria-hidden="true" />
          {writing}
        </p>
      )}
    </>
  );
}
