import type { ReactNode } from "react";
import { TableIcon } from "./AdventureTable";

/** Stands beside the story until the people, the party and the aims do: the place, its picture and the hero's sheet. */
export function TableCompanion({
  description,
  illustration,
  character,
  onMap,
  onHelp,
}: {
  description?: string;
  illustration: ReactNode;
  character: ReactNode;
  onMap: () => void;
  onHelp: () => void;
}) {
  return (
    <>
      <section className="table-location-card" aria-label="About this place">
        {description && <p>{description}</p>}
        <button type="button" onClick={onMap}>
          Explore the map <TableIcon name="arrow" />
        </button>
      </section>
      {illustration}
      {character}
      <button type="button" className="table-guide-link" data-atlas-tool="help" onClick={onHelp}>
        Open the player’s guide <TableIcon name="arrow" />
      </button>
    </>
  );
}
