import { useEffect, useState } from "react";
import type { WorldStateProjection, WorldTime } from "@velvet/contracts";

/** "Day 2, evening" beside the place name. Shows nothing where the room keeps no time of day. */
export function DayTime({
  campaignId,
  sessionId,
  getCampaignWorldState,
  refreshKey,
}: {
  campaignId: string;
  sessionId: string;
  getCampaignWorldState: (campaignId: string, sessionId: string) => Promise<WorldStateProjection>;
  refreshKey: string;
}) {
  const [time, setTime] = useState<WorldTime | null>(null);
  useEffect(() => {
    let current = true;
    getCampaignWorldState(campaignId, sessionId).then(
      (value) => {
        if (current) setTime(value.time ?? null);
      },
      // The last known time is better than an error over a line this small.
      () => {},
    );
    return () => {
      current = false;
    };
  }, [getCampaignWorldState, campaignId, sessionId, refreshKey]);
  return time && <p className="table-day-time">{`Day ${time.day}, ${time.words}`}</p>;
}
