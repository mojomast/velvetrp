import type { ReactNode } from "react";
import type { TableView } from "@velvet/contracts";
import { TableIcon } from "./AdventureTable";
import { CharacterEssentials, type CharacterEssentialsProps } from "./CharacterEssentials";
import { Followers, HereNow, Party } from "./PanelPeople";
import { Aims, Clocks, FightCard, Wanted } from "./PanelProgress";
import type { PanelPick } from "./panelWords";
import { freshWords, useFreshPeople } from "./useFreshPeople";
import "./tablePanel.css";

export interface TablePanelProps {
  /** Null until it is known, and in a room that does not offer it: then only the place and the character stand. */
  view: TableView | null;
  /** Null when the viewer plays nobody. */
  character: Omit<CharacterEssentialsProps, "conditions"> | null;
  /** Puts a person into the player's sentence. Without it, people are not buttons. */
  onPick?: (reference: PanelPick) => void;
  description?: string;
  illustration?: ReactNode;
  onMap: () => void;
  onHelp: () => void;
}

/** The living side of the table: what presses now comes first. Parts with nothing to say are left out. */
export function TablePanel({ view, character, onPick, description, illustration, onMap, onHelp }: TablePanelProps) {
  const marks = useFreshPeople(view);
  return (
    <div className="table-panel">
      <p className="sr-only" aria-live="polite">
        {freshWords(marks)}
      </p>
      {view && (
        <>
          <FightCard fight={view.fight} />
          <HereNow view={view} marks={marks} onPick={onPick} />
          <Party view={view} onPick={onPick} />
          <Followers view={view} marks={marks} onPick={onPick} />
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
