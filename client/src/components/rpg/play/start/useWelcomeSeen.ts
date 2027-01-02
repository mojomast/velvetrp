import { useCallback, useEffect, useState } from "react";

const keyOf = (campaignId: string, actorId: string) => `velvet.welcome-seen.v1:${campaignId}:${actorId}`;

function read(campaignId: string, actorId: string): boolean {
  if (!actorId) return false;
  try {
    return localStorage.getItem(keyOf(campaignId, actorId)) !== null;
  } catch {
    // Without storage the welcome may come again; that is all.
    return false;
  }
}

/**
 * Whether this hero's player has put the welcome away in this campaign, remembered on this device. Starting to play
 * puts it away too.
 */
export function useWelcomeSeen(campaignId: string, actorId: string, playing: boolean): [boolean, () => void] {
  const [seen, setSeen] = useState(() => read(campaignId, actorId));
  useEffect(() => setSeen(read(campaignId, actorId)), [campaignId, actorId]);
  const markSeen = useCallback(() => {
    setSeen(true);
    if (!actorId) return;
    try {
      localStorage.setItem(keyOf(campaignId, actorId), "1");
    } catch {
      /* best effort */
    }
  }, [campaignId, actorId]);
  useEffect(() => {
    if (playing) markSeen();
  }, [playing, markSeen]);
  return [seen, markSeen];
}
