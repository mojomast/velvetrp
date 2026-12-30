import { useEffect, useState } from "react";
import type { TableView } from "@velvet/contracts";

export interface TableViewApi {
  getTableView: (campaignId: string, sessionId: string, actorId: string) => Promise<TableView>;
}

/**
 * Everything the screen shows beside the story, for one hero. Null until it is known, and in a room whose server does
 * not offer it. A failed read keeps the last answer for the same hero, never another hero's.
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
  useEffect(() => {
    if (!getTableView || !actorId) return;
    let current = true;
    getTableView(campaignId, sessionId, actorId).then(
      (view) => {
        if (current) setKnown({ scope, view });
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [getTableView, campaignId, sessionId, actorId, scope, refreshKey]);
  return known?.scope === scope ? known.view : null;
}
