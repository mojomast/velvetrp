import { useCallback, useEffect, useRef, useState } from "react";
import {
  CHARACTER_BUILDER_ATTRIBUTE_IDS,
  CHARACTER_BUILDER_STANDARD_ARRAY,
  type CharacterBuilderAttributeScores,
  type CharacterDraftHttpFinalizationResult,
} from "@velvet/contracts";
import { createClientId } from "../../../../utils/clientId";
import { InlinePersonaCreator } from "../InlinePersonaCreator";
import { AssistantPanel } from "./assistant/AssistantPanel";
import { BuildStudio } from "./BuildStudio";
import { SheetPreview } from "./SheetPreview";
import type { StudioApi } from "./studioApi";
import type { StudioCandidate, StudioChange, StudioDraftSummary, StudioPreset } from "./studioTypes";
import { usePreview } from "./usePreview";
import { useStudioDraft } from "./useStudioDraft";
import "./studioContainer.css";

/** The standard array in the canonical order; the server maps it onto the game's own abilities. */
const STARTING_SCORES = Object.fromEntries(
  CHARACTER_BUILDER_ATTRIBUTE_IDS.map((id, index) => [id, CHARACTER_BUILDER_STANDARD_ARRAY[index]]),
) as CharacterBuilderAttributeScores;

export const CONTAINER_WORDS = {
  opening: "Opening your hero…",
  openFailed: "Your hero could not be opened just now.",
  tryAgain: "Try again",
  startOver: "Start a new hero",
  notSaved: "That change was not saved. Try it again.",
} as const;

export interface StudioContainerProps {
  campaignId: string;
  personas: ReadonlyArray<{ id: string; name: string }>;
  api: StudioApi;
  /** A draft to open straight away (one remembered from before). */
  initialDraftId?: string;
  /** Told whenever the open draft changes, and null once there is none or it is finished. */
  onDraftIdentity?: (draftId: string | null) => void;
  /** After the hero is finished. */
  onFinished?: (result: CharacterDraftHttpFinalizationResult) => void | Promise<void>;
  /** The button on the finished screen. */
  onDone?: () => void;
  /** A way back out of the studio, with its words. */
  onExit?: () => void;
  exitLabel?: string;
  /** Whether the build guide is offered. */
  guide?: boolean;
  /** Preview and merge timings, for tests. */
  previewDelay?: number;
  mergeDelay?: number;
}

const key = (kind: string) => `studio-${kind}-${createClientId()}`;

/** The character studio with everything wired: saving, the live preview, the sheet, the guide and making a character. */
export function StudioContainer({
  campaignId,
  personas,
  api,
  initialDraftId,
  onDraftIdentity,
  onFinished,
  onDone,
  onExit,
  exitLabel = "Back",
  guide = true,
  previewDelay,
  mergeDelay,
}: StudioContainerProps) {
  const [draftId, setDraftId] = useState<string | null>(initialDraftId ?? null);
  const [made, setMade] = useState<Array<{ id: string; name: string }>>([]);
  const [candidates, setCandidates] = useState<StudioCandidate[]>([]);
  const [presets, setPresets] = useState<ReadonlyArray<StudioPreset> | null | undefined>(undefined);
  const [resumable, setResumable] = useState<ReadonlyArray<StudioDraftSummary>>([]);
  const identity = useRef(onDraftIdentity);
  identity.current = onDraftIdentity;
  const createKeys = useRef(new Map<string, string>());
  const finalizeKey = useRef<{ at: string; key: string } | null>(null);

  const handle = useStudioDraft(api, campaignId, draftId, mergeDelay === undefined ? {} : { mergeDelay });
  const loaded = handle.draft;
  /** Only a draft still being made is shown; a finished or closed one is forgotten below. */
  const draft = loaded?.status === "active" ? loaded : null;
  const preview = usePreview(api, draft, candidates, previewDelay === undefined ? {} : { delay: previewDelay });

  const open = useCallback((id: string | null) => {
    setDraftId(id);
    identity.current?.(id);
  }, []);

  // A remembered draft that is gone or already finished: start over, and forget it.
  useEffect(() => {
    if (handle.status === "missing" || (loaded && loaded.status !== "active")) open(null);
  }, [handle.status, loaded, open]);

  // Unfinished heroes to pick up again, read once per game.
  const listRef = useRef(api.list);
  listRef.current = api.list;
  useEffect(() => {
    let active = true;
    listRef.current(campaignId).then(
      ({ drafts }) => active && setResumable(drafts),
      () => active && setResumable([]),
    );
    return () => {
      active = false;
    };
  }, [campaignId]);

  // Ready-made heroes for the open draft.
  const openId = draft?.id ?? null;
  const presetsRef = useRef(api.presets);
  presetsRef.current = api.presets;
  useEffect(() => {
    setPresets(undefined);
    if (!openId) return;
    let active = true;
    presetsRef.current(campaignId, openId).then(
      ({ presets: found }) => active && setPresets(found),
      () => active && setPresets(null),
    );
    return () => {
      active = false;
    };
  }, [campaignId, openId]);

  const everyone = [...personas, ...made.filter((persona) => !personas.some((known) => known.id === persona.id))];
  const heroName = everyone.find((persona) => persona.id === draft?.personaId)?.name;

  const onStart = async (personaId: string) => {
    // One key per character until it works, so trying again can never make two heroes.
    const idempotencyKey = createKeys.current.get(personaId) ?? key("create");
    createKeys.current.set(personaId, idempotencyKey);
    const result = await api.create(campaignId, {
      personaId,
      durability: "durable",
      allocation: { method: "standard-array", scores: STARTING_SCORES },
      idempotencyKey,
    });
    createKeys.current.delete(personaId);
    handle.adopt(result.draft);
    open(result.draft.id);
  };

  const onReroll = async () => {
    await handle.mutate((current) =>
      api.reroll(campaignId, current.id, { expectedRevision: current.revision, idempotencyKey: key("reroll") }),
    );
  };

  const onFinish = async () => {
    const saved = await handle.flush();
    if (!saved) throw new Error("The hero is not saved yet");
    const at = `${saved.id}@${saved.revision}`;
    if (finalizeKey.current?.at !== at) finalizeKey.current = { at, key: key("finalize") };
    const result = await api.finalize(campaignId, saved.id, {
      expectedRevision: saved.revision,
      idempotencyKey: finalizeKey.current.key,
    });
    identity.current?.(null);
    await onFinished?.(result);
  };

  /** For the guide: a change it suggests is saved like any other, and the guide hears whether it was. */
  const applyProposal = async (change: StudioChange, label: string) => {
    if (!(await handle.apply(change, label))) throw new Error(CONTAINER_WORDS.notSaved);
  };

  return (
    <div className="studio-container">
      {onExit ? (
        <button type="button" className="studio-exit" onClick={onExit}>
          {exitLabel}
        </button>
      ) : null}
      {handle.status === "loading" ? (
        <p role="status" className="studio-muted">
          {CONTAINER_WORDS.opening}
        </p>
      ) : null}
      {handle.status === "failed" ? (
        <div role="alert" className="studio-container__trouble">
          <p>{CONTAINER_WORDS.openFailed}</p>
          <button type="button" className="studio-secondary" onClick={() => void handle.refresh()}>
            {CONTAINER_WORDS.tryAgain}
          </button>
          <button type="button" className="studio-secondary" onClick={() => open(null)}>
            {CONTAINER_WORDS.startOver}
          </button>
        </div>
      ) : null}
      <BuildStudio
        personas={everyone}
        resumable={resumable}
        studio={draft ? handle.controller : null}
        preview={preview}
        onCandidatesChange={setCandidates}
        presets={presets}
        onStart={onStart}
        onResume={(id) => open(id)}
        onReroll={onReroll}
        canRoll={draft?.allocation.method === "server-roll"}
        onFinish={onFinish}
        onDone={onDone}
        renderSheet={({ draft: shown, entry, current, highlight, placement }) => (
          <SheetPreview
            draft={shown}
            entry={entry}
            current={current}
            highlight={highlight}
            placement={placement}
            heroName={heroName}
          />
        )}
        renderGuide={
          guide
            ? ({ draft: shown }) => (
                <AssistantPanel
                  ask={(input) => api.ask(campaignId, shown.id, input)}
                  campaignId={campaignId}
                  draft={{ id: shown.id, revision: shown.revision }}
                  onApply={applyProposal}
                />
              )
            : undefined
        }
        renderPersonaCreator={({ onSelect, onBusy, disabled }) => (
          <InlinePersonaCreator
            disabled={disabled}
            onBusy={onBusy}
            onSelect={(persona) => {
              setMade((current) => [...current.filter((item) => item.id !== persona.id), persona]);
              onSelect(persona);
            }}
          />
        )}
      />
    </div>
  );
}
