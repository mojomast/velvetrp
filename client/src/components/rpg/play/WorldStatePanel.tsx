import { useEffect, useRef, useState } from "react";
import type { WorldStateProjection } from "@velvet/contracts";

/** Player-safe living-world reads for one room. */
export interface WorldStatePanelApi {
  getCampaignWorldState: (campaignId: string, sessionId: string) => Promise<WorldStateProjection>;
}

type LoadState = { state: "loading" } | { state: "error" } | { state: "ready"; value: WorldStateProjection };

const STATUS_KIND_LABEL: Record<WorldStateProjection["statuses"][number]["kind"], string> = {
  npc: "Character",
  location: "Place",
  route: "Route",
  shop: "Shop",
};
const CLOCK_STATUS_LABEL: Record<WorldStateProjection["clocks"][number]["status"], string> = {
  active: "in progress",
  complete: "complete",
  cancelled: "cancelled",
};

/**
 * Public world facts, notable statuses and progress clocks. Reloads when `refreshKey`
 * changes (the play page passes the completed turn) and keeps the last good view
 * on screen while a refresh is in flight.
 */
export function WorldStatePanel({
  campaignId,
  sessionId,
  api,
  refreshKey,
}: {
  campaignId: string;
  sessionId: string;
  api: WorldStatePanelApi;
  refreshKey: string;
}) {
  const [load, setLoad] = useState<LoadState>({ state: "loading" });
  const alive = useRef(true);
  const generation = useRef(0);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    const current = ++generation.current;
    const read = api.getCampaignWorldState;
    read(campaignId, sessionId)
      .then((value) => {
        if (alive.current && current === generation.current) setLoad({ state: "ready", value });
      })
      .catch(() => {
        if (alive.current && current === generation.current) setLoad({ state: "error" });
      });
  }, [api.getCampaignWorldState, campaignId, sessionId, refreshKey]);

  return (
    <section className="world-state-panel" aria-label="World state">
      <h4>World state</h4>
      {load.state === "loading" && <p role="status">Loading world state…</p>}
      {load.state === "error" && (
        <p role="alert">World state could not be loaded. The turn history is unaffected; refresh to try again.</p>
      )}
      {load.state === "ready" && <WorldStateBody value={load.value} />}
    </section>
  );
}

function WorldStateBody({ value }: { value: WorldStateProjection }) {
  const companions = value.companions ?? [];
  const empty = [value.facts, value.statuses, value.clocks, companions].every((list) => list.length === 0);
  if (empty)
    return (
      <p>Nothing has been settled in the world yet. Facts, statuses and clocks appear here as play establishes them.</p>
    );
  return (
    <>
      {companions.length > 0 && (
        <>
          <h5>Your companions</h5>
          <ul>
            {companions.map((companion, index) => (
              <li key={`${companion.name}:${index}`}>
                <span className="world-state-subject">{companion.name}</span> <small>({companion.feeling})</small>
                {companion.principles.length > 0 && (
                  <ul>
                    {companion.principles.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {value.facts.length > 0 && (
        <>
          <h5>Known facts</h5>
          <ul>
            {value.facts.map((fact, index) => (
              <li key={`${fact.subject}:${fact.predicate}:${index}`}>
                <span className="world-state-subject">{fact.subject}</span> {fact.predicate}: {fact.value}
              </li>
            ))}
          </ul>
        </>
      )}
      {value.statuses.length > 0 && (
        <>
          <h5>Notable statuses</h5>
          <ul>
            {value.statuses.map((entry, index) => (
              <li key={`${entry.kind}:${entry.entity}:${index}`}>
                {entry.entity} <small>({STATUS_KIND_LABEL[entry.kind]})</small>: {entry.status}
              </li>
            ))}
          </ul>
        </>
      )}
      {value.clocks.length > 0 && (
        <>
          <h5>Clocks</h5>
          <ul>
            {value.clocks.map((clock, index) => (
              <li key={`${clock.name}:${index}`}>
                <span>{clock.name}</span>: <span>{`${clock.filled} of ${clock.segments}`}</span>{" "}
                <small>{CLOCK_STATUS_LABEL[clock.status]}</small>
                {clock.segments > 0 && (
                  <progress
                    className="world-state-clock"
                    max={clock.segments}
                    value={Math.min(clock.filled, clock.segments)}
                    aria-hidden="true"
                  />
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
