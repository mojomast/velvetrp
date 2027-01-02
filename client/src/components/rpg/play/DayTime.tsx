import { useEffect, useState } from "react";
import type { WorldStateProjection, WorldTime } from "@velvet/contracts";

/** The day and time of day in this room, or null where the room keeps none. */
export function useDayTime({
  campaignId,
  sessionId,
  getCampaignWorldState,
  refreshKey,
}: {
  campaignId: string;
  sessionId: string;
  getCampaignWorldState?: (campaignId: string, sessionId: string) => Promise<WorldStateProjection>;
  refreshKey: string;
}): WorldTime | null {
  const room = `${campaignId}:${sessionId}`;
  const [known, setKnown] = useState<{ room: string; time: WorldTime | null } | null>(null);
  useEffect(() => {
    if (!getCampaignWorldState) return;
    let current = true;
    getCampaignWorldState(campaignId, sessionId).then(
      (value) => {
        if (current) setKnown({ room, time: value.time ?? null });
      },
      // The last known time is better than an error over a line this small.
      () => {},
    );
    return () => {
      current = false;
    };
  }, [getCampaignWorldState, campaignId, sessionId, room, refreshKey]);
  return known?.room === room ? known.time : null;
}
