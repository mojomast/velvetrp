import { useEffect, useRef, useState } from "react";
import type { WorldStateProjection } from "@velvet/contracts";
import { groupWorld, searchWorld } from "./worldWords";
import "./worldState.css";

/** Player-safe living-world reads for one room. */
export interface WorldStatePanelApi {
  getCampaignWorldState: (campaignId: string, sessionId: string) => Promise<WorldStateProjection>;
}

type LoadState = { state: "loading" } | { state: "error" } | { state: "ready"; value: WorldStateProjection };

/** Below this many entries everything fits at a glance, and a search field would be in the way. */
const SEARCH_FROM = 10;
const CLOCK_STATUS_LABEL: Record<WorldStateProjection["clocks"][number]["status"], string> = {
  active: "in progress",
  complete: "complete",
  cancelled: "cancelled",
};

/**
 * What the world knows: people, places, companions and progress clocks. Reloads when `refreshKey`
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
    <section className="world-state-panel" aria-label="What the world knows">
      <h4>What the world knows</h4>
      {load.state === "loading" && <p role="status">Loading what the world knows…</p>}
      {load.state === "error" && (
        <p role="alert">This could not be loaded. Your story is unaffected; reload the page to try again.</p>
      )}
      {load.state === "ready" && <WorldStateBody value={load.value} />}
    </section>
  );
}

function WorldStateBody({ value }: { value: WorldStateProjection }) {
  const [query, setQuery] = useState("");
  const companions = value.companions ?? [];
  const empty = [value.facts, value.statuses, value.clocks, companions].every((list) => list.length === 0);
  if (empty) return <p>Nothing has been settled in the world yet. What play establishes will appear here.</p>;
  const groups = groupWorld(value.facts, value.statuses);
  const found = searchWorld(groups, query);
  return (
    <>
      {value.facts.length + value.statuses.length > SEARCH_FROM && (
        <label className="world-state-search">
          <span>Search people, places and news</span>
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
      )}
      {query.trim() && !found.length && <p role="status">Nothing matches.</p>}
      {companions.length > 0 && !query.trim() && (
        <>
          <h5>Travelling with you</h5>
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
      {found.map((group) => (
        <div key={group.title}>
          <h5>{group.title}</h5>
          <ul>
            {group.subjects.map((subject) => (
              <li key={subject.name}>
                <span className="world-state-subject">{subject.name}</span>
                {subject.states.length > 0 && <small> ({subject.states.join(", ")})</small>}
                {subject.lines.length > 0 && (
                  <ul>
                    {subject.lines.map((line, index) => (
                      <li key={`${line}:${index}`}>{line}</li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {value.clocks.length > 0 && !query.trim() && (
        <>
          <h5>Something is coming</h5>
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
