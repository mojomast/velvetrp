import { useEffect, useRef, useState } from "react";
import type { TableView } from "@velvet/contracts";

export interface TableViewApi {
  getTableView: (campaignId: string, sessionId: string, actorId: string) => Promise<TableView>;
}

/** The moment of reading is not news: two reads that differ only in it show the same screen. */
const shown = (view: TableView) => JSON.stringify({ ...view, at: "" });

/**
 * Everything the screen shows beside the story, for one hero. Null until it is known, and in a room whose server does
 * not offer it. A failed read keeps the last answer for the same hero, never another hero's. Only one read for a hero
 * is under way at a time: a refresh asked for meanwhile follows it.
 */
export function useTableView(
  campaignId: string,
  sessionId: string,
  actorId: string,
  getTableView: TableViewApi["getTableView"] | undefined,
  refreshKey: string,
): TableView | null {
  const scope = `${campaignId}:${sessionId}:${actorId}`;
  const [known, setKnown] = useState<{ scope: string; view: TableView } | null>(null);
  const wanted = useRef({ scope, campaignId, sessionId, actorId, getTableView });
  wanted.current = { scope, campaignId, sessionId, actorId, getTableView };
  const flight = useRef<{ scope: string; again: boolean } | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    const read = () => {
      const { scope, campaignId, sessionId, actorId, getTableView } = wanted.current;
      if (!getTableView || !actorId) return;
      if (flight.current?.scope === scope) {
        flight.current.again = true;
        return;
      }
      const mine = { scope, again: false };
      flight.current = mine;
      const done = () => {
        if (flight.current !== mine) return;
        flight.current = null;
        if (mine.again && mounted.current) read();
      };
      getTableView(campaignId, sessionId, actorId).then(
        (view) => {
          if (mounted.current && flight.current === mine && wanted.current.scope === scope)
            setKnown((last) => (last?.scope === scope && shown(last.view) === shown(view) ? last : { scope, view }));
          done();
        },
        () => done(),
      );
    };
    read();
  }, [getTableView, scope, refreshKey]);
  return known?.scope === scope ? known.view : null;
}
