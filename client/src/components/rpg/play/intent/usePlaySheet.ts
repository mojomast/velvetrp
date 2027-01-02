import { useEffect, useState } from "react";
import type { PlaySheet } from "@velvet/contracts";

export type GetPlaySheet = (campaignId: string, sessionId: string, actorId: string) => Promise<PlaySheet>;

/** The sheet a hero is played from. Null until it is known; a failed read keeps the last answer for the same hero. */
export function usePlaySheet(
  campaignId: string,
  sessionId: string,
  actorId: string,
  getPlaySheet: GetPlaySheet | undefined,
  refreshKey: string,
): PlaySheet | null {
  const scope = `${campaignId}:${sessionId}:${actorId}`;
  const [known, setKnown] = useState<{ scope: string; sheet: PlaySheet } | null>(null);
  useEffect(() => {
    if (!getPlaySheet || !actorId) return;
    let current = true;
    getPlaySheet(campaignId, sessionId, actorId).then(
      (sheet) => {
        if (current) setKnown({ scope, sheet });
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [getPlaySheet, campaignId, sessionId, actorId, scope, refreshKey]);
  return known?.scope === scope ? known.sheet : null;
}
