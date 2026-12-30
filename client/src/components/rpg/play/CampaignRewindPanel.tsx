import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type {
  CampaignAdministrationHttpResponse,
  CampaignHistoryHttpCheckpoint,
  CampaignHistoryHttpCheckpointRequest,
  CampaignHistoryHttpCheckpointResponse,
  CampaignHistoryHttpTimelinesResponse,
} from "@velvet/contracts";
import {
  ApiError,
  ApiInputError,
  type CampaignHistoryHttpRestoreRequest,
  type CampaignHistoryHttpRestoreResponse,
} from "../../../api";
import { createClientId } from "../../../utils/clientId";
import "./campaignRewindPanel.css";

/** Narrow campaign-history transport used by the table's Rewind tool. Owner and GM only. */
export interface CampaignRewindApi {
  getAdministration: (campaignId: string) => Promise<CampaignAdministrationHttpResponse>;
  listTimelines: (campaignId: string) => Promise<CampaignHistoryHttpTimelinesResponse>;
  listCheckpoints: (campaignId: string) => Promise<{ checkpoints: CampaignHistoryHttpCheckpoint[] }>;
  createCheckpoint: (
    campaignId: string,
    input: CampaignHistoryHttpCheckpointRequest,
  ) => Promise<CampaignHistoryHttpCheckpointResponse>;
  restoreCheckpoint: (
    campaignId: string,
    input: CampaignHistoryHttpRestoreRequest,
    checkpoint: Pick<CampaignHistoryHttpCheckpoint, "id" | "timelineId" | "timelineRevision">,
  ) => Promise<CampaignHistoryHttpRestoreResponse>;
}

export interface CampaignRewindPanelProps {
  campaignId: string;
  api: CampaignRewindApi;
  /** Plain reason the rewind is unavailable right now; null when a rewind may be started. */
  blockedReason: string | null;
  /** Called once a rewind has committed so the play page can reload the story and world. */
  onRestored: () => void;
}

/*
 * Mirrors the fixed lists in the server's checkpoint restore (campaignAdmin/checkpointState).
 * The exact final lists arrive only in the restore response, so they are shown after a rewind.
 */
const REWIND_GOES_BACK = [
  "Health, resources, attributes and conditions",
  "Inventory, equipment, money and shop stock",
  "Character levels and experience",
  "Where characters and NPCs are, and who is alive",
  "Relationships, factions and reputation",
  "Places, routes, world facts, clocks, scheduled events and time",
  "Quest and story progress",
];
const REWIND_DOES_NOT_GO_BACK = [
  "Characters, places, quests and storylines added after the checkpoint still exist.",
  "The story transcript starts fresh on the rewound timeline. Earlier turns are kept but not shown.",
];
const REWIND_CONDITIONAL_NOTE =
  "A fight in progress at the checkpoint is not resumed, and companions who joined or left since are not changed back when that applies.";

const DAY_SECONDS = 86_400;
const relativeFormat = typeof Intl !== "undefined" ? new Intl.RelativeTimeFormat("en", { numeric: "auto" }) : null;

/** Plain relative time such as "3 hours ago"; falls back to a calendar date beyond thirty days. */
export function relativeTime(iso: string, now: number): string {
  const seconds = Math.round((Date.parse(iso) - now) / 1000);
  if (Math.abs(seconds) >= 30 * DAY_SECONDS) return new Date(iso).toLocaleDateString();
  if (!relativeFormat) return new Date(iso).toLocaleString();
  if (Math.abs(seconds) < 60) return "just now";
  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ["day", DAY_SECONDS],
    ["hour", 3600],
    ["minute", 60],
  ];
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) return relativeFormat.format(Math.round(seconds / size), unit);
  }
  return "just now";
}

type Pending = {
  key: string;
  checkpointId?: string;
  label?: string;
  expectedRevision: number;
  timelineId?: string;
  timelineRevision?: number;
};
type Outcome = "conflict" | "rejected" | "unknown";

/** A 409 means the story moved on; a 4xx means nothing committed; anything else may have committed. */
function outcomeOf(error: unknown): Outcome {
  if (error instanceof ApiError && error.status === 409) return "conflict";
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return "rejected";
  if (error instanceof ApiInputError) return "rejected";
  return "unknown";
}

export function CampaignRewindPanel({ campaignId, api, blockedReason, onRestored }: CampaignRewindPanelProps) {
  const [revision, setRevision] = useState<number | null>(null);
  const [activeTimeline, setActiveTimeline] = useState<{ id: string; revision: number } | null>(null);
  const [checkpoints, setCheckpoints] = useState<CampaignHistoryHttpCheckpoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const [reviewing, setReviewing] = useState<CampaignHistoryHttpCheckpoint | null>(null);
  const [lastRewind, setLastRewind] = useState<CampaignHistoryHttpRestoreResponse | null>(null);
  const saveRef = useRef<Pending | null>(null);
  const restoreRef = useRef<Pending | null>(null);
  const activeRef = useRef(false);
  const loadRef = useRef(0);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const confirmRef = useRef<HTMLHeadingElement>(null);
  const triggers = useRef(new Map<string, HTMLButtonElement>());
  const now = Date.now();

  const load = useCallback(async (): Promise<boolean> => {
    const request = ++loadRef.current;
    setLoadError("");
    try {
      const [administration, timelines, checkpointData] = await Promise.all([
        api.getAdministration(campaignId),
        api.listTimelines(campaignId),
        api.listCheckpoints(campaignId),
      ]);
      if (!activeRef.current || request !== loadRef.current) return false;
      const active = timelines.timelines.find((timeline) => timeline.id === timelines.activeTimelineId);
      setRevision(administration.campaign.revision);
      setActiveTimeline(active ? { id: active.id, revision: active.revision } : null);
      setCheckpoints(checkpointData.checkpoints);
      return true;
    } catch {
      if (activeRef.current && request === loadRef.current)
        setLoadError("Rewind points could not be loaded. Refresh the table before trying again.");
      return false;
    } finally {
      if (activeRef.current && request === loadRef.current) setLoading(false);
    }
  }, [api, campaignId]);

  useEffect(() => {
    activeRef.current = true;
    void load();
    return () => {
      activeRef.current = false;
    };
  }, [load]);

  useEffect(() => {
    if (reviewing) confirmRef.current?.focus({ preventScroll: true });
  }, [reviewing]);

  const locked = busy || loading || Boolean(blockedReason) || revision === null || activeTimeline === null;
  const ordered = [...checkpoints].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const activeTimelineId = activeTimeline?.id ?? "";

  function closeReview() {
    const target = reviewing;
    setReviewing(null);
    if (target) queueMicrotask(() => triggers.current.get(target.id)?.focus({ preventScroll: true }));
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const text = label.trim();
    if (!text || locked || revision === null || activeTimeline === null) return;
    const previous = saveRef.current;
    // Same words against the same snapshot reuse the key, so a retry after a lost response converges.
    const pending: Pending =
      previous &&
      previous.label === text &&
      previous.expectedRevision === revision &&
      previous.timelineId === activeTimeline.id &&
      previous.timelineRevision === activeTimeline.revision
        ? previous
        : {
            key: `rewind-save-${createClientId()}`,
            label: text,
            expectedRevision: revision,
            timelineId: activeTimeline.id,
            timelineRevision: activeTimeline.revision,
          };
    saveRef.current = pending;
    setBusy(true);
    setProblem("");
    try {
      await api.createCheckpoint(campaignId, {
        label: text,
        timelineId: pending.timelineId!,
        timelineRevision: pending.timelineRevision!,
        expectedRevision: pending.expectedRevision,
        idempotencyKey: pending.key,
      });
      if (!activeRef.current) return;
      saveRef.current = null;
      setLabel("");
      setNotice(`Saved a point here: “${text}”.`);
      await load();
    } catch (error) {
      if (!activeRef.current) return;
      const kind = outcomeOf(error);
      if (kind !== "unknown") saveRef.current = null;
      if (kind === "conflict") {
        setProblem("The story changed before this point was saved. The list was refreshed. Nothing was saved.");
        await load();
      } else if (kind === "rejected") {
        setProblem("This point could not be saved. Nothing changed.");
      } else {
        setProblem(
          "Save status is unknown. Choose Save again to reuse the same request, or refresh before changing anything.",
        );
      }
    } finally {
      if (activeRef.current) setBusy(false);
    }
  }

  async function confirmRestore(checkpoint: CampaignHistoryHttpCheckpoint) {
    if (locked || revision === null) return;
    const previous = restoreRef.current;
    const pending: Pending =
      previous && previous.checkpointId === checkpoint.id && previous.expectedRevision === revision
        ? previous
        : { key: `rewind-restore-${createClientId()}`, checkpointId: checkpoint.id, expectedRevision: revision };
    restoreRef.current = pending;
    setBusy(true);
    setProblem("");
    try {
      const response = await api.restoreCheckpoint(
        campaignId,
        { checkpointId: checkpoint.id, expectedRevision: pending.expectedRevision, idempotencyKey: pending.key },
        checkpoint,
      );
      if (!activeRef.current) return;
      restoreRef.current = null;
      setReviewing(null);
      setLastRewind(response);
      // Announced once: this text is set only when a rewind commits.
      setNotice(`Rewound to “${checkpoint.label}”. The current story line is set aside as an earlier timeline.`);
      headingRef.current?.focus({ preventScroll: true });
      await load();
      onRestored();
    } catch (error) {
      if (!activeRef.current) return;
      const kind = outcomeOf(error);
      if (kind !== "unknown") restoreRef.current = null;
      if (kind === "conflict") {
        setReviewing(null);
        setProblem("The story changed or another rewind is running, so nothing was rewound. The list was refreshed.");
        await load();
      } else if (kind === "rejected") {
        setReviewing(null);
        setProblem("This rewind was refused. Nothing changed. Review the points again.");
      } else {
        setProblem(
          "The rewind status is unknown. Try again reuses the same request, so it cannot apply twice. Refresh before changing anything else.",
        );
      }
    } finally {
      if (activeRef.current) setBusy(false);
    }
  }

  const retryingRestore = reviewing !== null && restoreRef.current?.checkpointId === reviewing.id;

  return (
    <section className="rewind-panel" aria-labelledby="rewind-heading">
      <header className="rewind-heading">
        <p className="eyebrow">KEEPERS ONLY</p>
        <h3 id="rewind-heading" ref={headingRef} tabIndex={-1}>
          Rewind
        </h3>
      </header>
      <p className="admin-help">
        Save a point to return to later. Rewinding never erases history: the current story line is set aside as an
        earlier timeline.
      </p>
      {blockedReason && (
        <p className="rewind-blocked" role="note" id="rewind-blocked">
          {blockedReason}
        </p>
      )}
      {loading && <p className="empty-state">Loading rewind points…</p>}
      {loadError && (
        <p role="alert" className="rewind-problem">
          {loadError}
        </p>
      )}
      {!loading && !loadError && (
        <form className="checkpoint-create" onSubmit={save}>
          <label className="field">
            <span>Point label</span>
            <input
              required
              maxLength={200}
              value={label}
              disabled={locked}
              aria-describedby={blockedReason ? "rewind-blocked" : undefined}
              onChange={(event) => setLabel(event.target.value)}
            />
          </label>
          <button className="primary" type="submit" disabled={locked || !label.trim()}>
            Save a point here
          </button>
        </form>
      )}
      <p role="status" className="rewind-status">
        {notice}
      </p>
      {problem && (
        <p role="alert" className="rewind-problem">
          {problem}
        </p>
      )}
      {reviewing && (
        <section className="rewind-confirm" aria-labelledby="rewind-confirm-heading">
          <p className="eyebrow">CONFIRM REWIND</p>
          <h4 id="rewind-confirm-heading" ref={confirmRef} tabIndex={-1}>
            Rewind to “{reviewing.label}”?
          </h4>
          <p>Saved {relativeTime(reviewing.createdAt, now)}. The story world goes back to this point.</p>
          <div>
            <h5>What goes back</h5>
            <ul>
              {REWIND_GOES_BACK.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
          <div>
            <h5>What does not go back</h5>
            <ul>
              {REWIND_DOES_NOT_GO_BACK.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
            <p className="admin-help">{REWIND_CONDITIONAL_NOTE}</p>
          </div>
          <p>The current story line is set aside, not erased. It stays available as an earlier timeline.</p>
          <div className="rewind-actions">
            <button
              type="button"
              className="primary"
              disabled={locked}
              aria-describedby={blockedReason ? "rewind-blocked" : undefined}
              onClick={() => void confirmRestore(reviewing)}
            >
              {retryingRestore ? "Try again" : "Rewind to this point"}
            </button>
            <button type="button" disabled={busy} onClick={closeReview}>
              Cancel
            </button>
          </div>
        </section>
      )}
      {lastRewind && !reviewing && (
        <section className="rewind-last" aria-labelledby="rewind-last-heading">
          <h4 id="rewind-last-heading">Last rewind</h4>
          {lastRewind.notRestored.length > 0 && (
            <>
              <p>Not rewound:</p>
              <ul>
                {lastRewind.notRestored.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
      {!loading && !loadError && (
        <>
          {ordered.length > 0 && <p className="admin-help">Newest first.</p>}
          {ordered.length === 0 ? (
            <p className="empty-state">No rewind points yet. Save a point here to return to this moment later.</p>
          ) : (
            <ol className="checkpoint-list" aria-label="Rewind points">
              {ordered.map((checkpoint) => (
                <li key={checkpoint.id}>
                  <div>
                    <strong>{checkpoint.label}</strong>
                    <small>
                      {checkpoint.timelineId === activeTimelineId ? "Current timeline" : "Earlier timeline"} ·{" "}
                      <time dateTime={checkpoint.createdAt}>{relativeTime(checkpoint.createdAt, now)}</time>
                    </small>
                  </div>
                  <button
                    type="button"
                    className="ghost"
                    disabled={locked}
                    aria-label={`Review rewind to ${checkpoint.label}`}
                    ref={(node) => {
                      if (node) triggers.current.set(checkpoint.id, node);
                      else triggers.current.delete(checkpoint.id);
                    }}
                    onClick={() => setReviewing(checkpoint)}
                  >
                    Review rewind
                  </button>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </section>
  );
}
