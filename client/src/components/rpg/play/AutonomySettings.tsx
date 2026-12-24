import { useEffect, useId, useRef, useState } from "react";
import type { CampaignAutonomy, CampaignAutonomyLevel, SetCampaignAutonomyRequest } from "@velvet/contracts";
import { ApiError } from "../../../api";

/** Autonomy reads and optimistic-concurrency writes used by the Director drawer. */
export interface AutonomySettingsApi {
  getCampaignAutonomy: (campaignId: string) => Promise<CampaignAutonomy>;
  setCampaignAutonomy: (campaignId: string, input: SetCampaignAutonomyRequest) => Promise<CampaignAutonomy>;
}

export const AUTONOMY_OPTIONS: readonly {
  level: CampaignAutonomyLevel;
  label: string;
  description: string;
}[] = [
  {
    level: "assisted",
    label: "Assisted",
    description: "The game asks before spending, resting or fighting, and you run enemy turns",
  },
  {
    level: "autopilot",
    label: "Autopilot",
    description: "The AI runs the game. It asks only before you lose something for good",
  },
  {
    level: "full",
    label: "Full",
    description: "The AI never interrupts. What you type is what you do",
  },
];

const CONFLICT_MESSAGE =
  "These autonomy settings changed in another session. The latest settings are loaded below; choose again to apply your change.";
const SAVE_FAILED_MESSAGE = "Autonomy could not be saved. Nothing changed; try again.";
const LOAD_FAILED_MESSAGE = "Autonomy settings could not be loaded. Refresh to try again.";

/** Owner/GM control for how much the AI runs the table, plus Director beats per turn. */
export function AutonomySettings({
  campaignId,
  api,
  canManage,
  onSaved,
}: {
  campaignId: string;
  api: AutonomySettingsApi;
  canManage: boolean;
  onSaved?: (level: CampaignAutonomyLevel) => void;
}) {
  const groupId = useId();
  const beatsId = useId();
  const [loaded, setLoaded] = useState<CampaignAutonomy | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [draftLevel, setDraftLevel] = useState<CampaignAutonomyLevel>("assisted");
  const [draftBeats, setDraftBeats] = useState("0");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ kind: "status" | "alert"; text: string } | null>(null);
  const alive = useRef(true);
  const readGeneration = useRef(0);

  const applyLoaded = (value: CampaignAutonomy) => {
    setLoaded(value);
    setDraftLevel(value.level);
    setDraftBeats(String(value.maxBeatsPerTurn));
  };

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    const generation = ++readGeneration.current;
    const read = api.getCampaignAutonomy;
    setLoaded(null);
    setLoadFailed(false);
    setNotice(null);
    read(campaignId)
      .then((value) => {
        if (!alive.current || generation !== readGeneration.current) return;
        setLoaded(value);
        setDraftLevel(value.level);
        setDraftBeats(String(value.maxBeatsPerTurn));
      })
      .catch(() => {
        if (!alive.current || generation !== readGeneration.current) return;
        setLoadFailed(true);
      });
  }, [api.getCampaignAutonomy, campaignId]);

  const beats = Number(draftBeats);
  const beatsValid = draftBeats.trim() !== "" && Number.isInteger(beats) && beats >= 0 && beats <= 5;
  const dirty = !!loaded && (draftLevel !== loaded.level || (beatsValid && beats !== loaded.maxBeatsPerTurn));

  async function save() {
    if (!loaded || !canManage || !beatsValid || saving) return;
    setSaving(true);
    setNotice(null);
    try {
      const next = await api.setCampaignAutonomy(campaignId, {
        level: draftLevel,
        maxBeatsPerTurn: beats,
        expectedRevision: loaded.revision,
      });
      if (!alive.current) return;
      applyLoaded(next);
      onSaved?.(next.level);
      setNotice({ kind: "status", text: "Autonomy saved for this campaign." });
    } catch (error) {
      if (!alive.current) return;
      if (error instanceof ApiError && error.status === 409) {
        setNotice({ kind: "alert", text: CONFLICT_MESSAGE });
        try {
          const latest = await api.getCampaignAutonomy(campaignId);
          if (alive.current) {
            applyLoaded(latest);
            onSaved?.(latest.level);
          }
        } catch {
          if (alive.current) setLoadFailed(true);
        }
      } else {
        setNotice({ kind: "alert", text: SAVE_FAILED_MESSAGE });
      }
    } finally {
      if (alive.current) setSaving(false);
    }
  }

  if (loadFailed)
    return (
      <section className="autonomy-settings" aria-label="Campaign autonomy">
        <h4>Game autonomy</h4>
        <p role="alert">{LOAD_FAILED_MESSAGE}</p>
      </section>
    );
  if (!loaded)
    return (
      <section className="autonomy-settings" aria-label="Campaign autonomy">
        <h4>Game autonomy</h4>
        <p role="status">Loading autonomy settings…</p>
      </section>
    );

  return (
    <section className="autonomy-settings" aria-label="Campaign autonomy">
      <h4>Game autonomy</h4>
      <fieldset className="autonomy-options" disabled={!canManage || saving}>
        <legend>How the game runs</legend>
        {AUTONOMY_OPTIONS.map((option) => {
          const inputId = `${groupId}-${option.level}`;
          const descriptionId = `${inputId}-description`;
          return (
            <div className="autonomy-option" key={option.level}>
              <input
                id={inputId}
                type="radio"
                name={`${groupId}-level`}
                value={option.level}
                checked={draftLevel === option.level}
                aria-describedby={descriptionId}
                onChange={() => setDraftLevel(option.level)}
              />
              <label htmlFor={inputId}>{option.label}</label>
              <p id={descriptionId} className="autonomy-description">
                {option.description}
              </p>
            </div>
          );
        })}
      </fieldset>
      <label htmlFor={beatsId}>Director beats after each turn</label>
      <input
        id={beatsId}
        type="number"
        min={0}
        max={5}
        step={1}
        inputMode="numeric"
        value={draftBeats}
        disabled={!canManage || saving}
        aria-invalid={!beatsValid}
        onChange={(event) => setDraftBeats(event.target.value)}
      />
      {!beatsValid && <p role="alert">Choose a whole number from 0 to 5.</p>}
      {canManage ? (
        <button type="button" disabled={!dirty || !beatsValid || saving} onClick={() => void save()}>
          {saving ? "Saving autonomy…" : "Save autonomy"}
        </button>
      ) : (
        <p>Only the owner or GM can change autonomy.</p>
      )}
      {notice && (
        <p role={notice.kind} className="autonomy-notice">
          {notice.text}
        </p>
      )}
    </section>
  );
}
