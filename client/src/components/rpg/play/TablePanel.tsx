import type { ReactNode } from "react";
import type { TableView } from "@velvet/contracts";
import { TableIcon } from "./AdventureTable";
import { CharacterEssentials, type CharacterEssentialsProps } from "./CharacterEssentials";
import { Followers, HereNow, Party } from "./PanelPeople";
import type { OwnHeroes } from "./together/togetherWords";
import { Aims, Clocks, FightCard, Wanted } from "./PanelProgress";
import { freshWords, useFreshPeople } from "./useFreshPeople";
import "./tablePanel.css";

export interface TablePanelProps {
  /** Null until it is known, and in a room that does not offer it: then only the place and the character stand. */
  view: TableView | null;
  /** The heroes a player plays, so that none of theirs shows as somebody else's (see OwnHeroes). */
  mine?: OwnHeroes;
  /** Null when the viewer plays nobody. */
  character: Omit<CharacterEssentialsProps, "conditions"> | null;
  /** Called just before a pressed person goes into the sentence, such as to close a sheet that covers it. */
  onPicked?: () => void;
  description?: string;
  illustration?: ReactNode;
  onMap: () => void;
  onHelp: () => void;
}

/** The living side of the table: what presses now comes first. Parts with nothing to say are left out. */
export function TablePanel({
  view,
  mine = null,
  character,
  onPicked,
  description,
  illustration,
  onMap,
  onHelp,
}: TablePanelProps) {
  const marks = useFreshPeople(view);
  return (
    <div className="table-panel">
      <p className="sr-only" aria-live="polite">
        {freshWords(marks)}
      </p>
      {view && (
        <>
          <FightCard fight={view.fight} />
          <HereNow view={view} marks={marks} onPicked={onPicked} />
          <Party view={view} mine={mine} onPicked={onPicked} />
          <Followers view={view} marks={marks} onPicked={onPicked} />
          <Aims aims={view.aims} />
          <Clocks clocks={view.clocks} />
          <Wanted wanted={view.wanted} />
        </>
      )}
      {character && (
        <CharacterEssentials {...character} conditions={view?.party.find((member) => member.you)?.conditions ?? []} />
      )}
      <section className="table-location-card" aria-label="About this place">
        {description && <p>{description}</p>}
        <button type="button" onClick={onMap}>
          Explore the map <TableIcon name="arrow" />
        </button>
      </section>
      {illustration}
      <button type="button" className="table-guide-link" data-atlas-tool="help" onClick={onHelp}>
        Open the player’s guide <TableIcon name="arrow" />
      </button>
    </div>
  );
}
