import type {
  CharacterBuilderAllocationRequest,
  CharacterDerivedStats,
  CharacterDraftHttpView,
  UpdateCharacterDraftHttpInput,
} from "@velvet/contracts";

/**
 * The shapes the studio screens need from the data layer (useStudioDraft, usePreview) and the guide. They are written
 * structurally so the screens build before the studio contracts land; character-build-studio-http.ts types fit them.
 */
export type StudioDraft = CharacterDraftHttpView;
export type StudioSelectionPatch = NonNullable<UpdateCharacterDraftHttpInput["selections"]>;
/** A new allocation; rolling is never a change, it goes through `onReroll`. */
export type StudioAllocationChange = Exclude<CharacterBuilderAllocationRequest, { method: "server-roll" }>;
export interface StudioChange {
  selections?: StudioSelectionPatch;
  allocation?: StudioAllocationChange;
}
/** The reference of an ancestry, past or calling card. */
export type StudioReference = Extract<
  StudioDraft["choiceGroups"][number],
  { id: "race" }
>["options"][number]["reference"];

export type StudioSaveState = "idle" | "saving" | "saved" | "stale" | "failed";

/** What useStudioDraft(api, campaignId, draftId) returns. */
export interface StudioController {
  draft: StudioDraft;
  saveState: StudioSaveState;
  apply: (change: StudioChange, label: string) => void | Promise<unknown>;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  refresh: () => void | Promise<unknown>;
}

/** One entry of the server's preview of a draft, as is or with one change. */
export interface StudioPreviewEntry {
  valid: boolean;
  issues: ReadonlyArray<{ path?: string; message: string; code?: string }>;
  normalizedChange: StudioChange | null;
  finalScores: Readonly<Record<string, number>> | null;
  derived: CharacterDerivedStats | null;
  completion: StudioDraft["completion"];
}

/** usePreview returns the entry of each candidate key, and of the draft as it is under this key. */
export const CURRENT_PREVIEW_KEY = "current";
export type StudioPreviewMap = ReadonlyMap<string, StudioPreviewEntry>;
export interface StudioCandidate {
  key: string;
  change: StudioChange;
}

export interface StudioPreset {
  id: string;
  name: string;
  pitch: string;
  change: StudioChange;
  derived: CharacterDerivedStats | null;
}

/** A draft that can be picked up again (the list route). */
export interface StudioDraftSummary {
  id: string;
  personaId: string;
  status: string;
  revision: number;
  updatedAt: string;
  complete: boolean;
  raceName: string | null;
  className: string | null;
}

export type StudioStepId = "who" | "start" | "ancestry" | "calling" | "abilities" | "background" | "spells" | "review";
