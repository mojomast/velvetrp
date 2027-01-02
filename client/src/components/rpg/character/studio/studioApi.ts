import type {
  CharacterBuildAssistantRequest,
  CharacterBuildAssistantResponse,
  CharacterDraftListHttpResponse,
  CharacterDraftPresetsHttpResponse,
  CharacterDraftPreviewHttpInput,
  CharacterDraftPreviewHttpResponse,
} from "@velvet/contracts";
import {
  askCharacterBuildAssistant,
  createCharacterDraft,
  finalizeCharacterDraft,
  getCharacterDraft,
  getCharacterDraftPresets,
  getCharacterSheet,
  listCharacterDrafts,
  previewCharacterDraft,
  rerollCharacterDraft,
  updateCharacterDraft,
} from "../../../../api";
import type { CharacterBuilderApi } from "../CharacterBuilderPage";

/** What the studio adds to the builder's calls: the resume list, the live preview, ready-made heroes and the guide. */
export interface StudioExtras {
  list: (campaignId: string) => Promise<CharacterDraftListHttpResponse>;
  preview: (
    campaignId: string,
    draftId: string,
    input: CharacterDraftPreviewHttpInput,
    options?: { signal?: AbortSignal },
  ) => Promise<CharacterDraftPreviewHttpResponse>;
  presets: (campaignId: string, draftId: string) => Promise<CharacterDraftPresetsHttpResponse>;
  ask: (
    campaignId: string,
    draftId: string,
    input: CharacterBuildAssistantRequest,
  ) => Promise<CharacterBuildAssistantResponse>;
}

/** Every call the character studio makes. A CharacterBuilderApi with the studio's extras. */
export type StudioApi = CharacterBuilderApi & StudioExtras;

export const studioExtras: StudioExtras = {
  list: listCharacterDrafts,
  preview: previewCharacterDraft,
  presets: getCharacterDraftPresets,
  ask: askCharacterBuildAssistant,
};

/** The real calls, straight to the server. */
export const studioApi: StudioApi = {
  create: createCharacterDraft,
  get: getCharacterDraft,
  update: updateCharacterDraft,
  reroll: rerollCharacterDraft,
  finalize: finalizeCharacterDraft,
  getSheet: getCharacterSheet,
  ...studioExtras,
};

/** Fills in whichever studio extras a builder api lacks with the real calls, keeping everything it already has. */
export function withStudioExtras(api: CharacterBuilderApi & Partial<StudioExtras>): StudioApi {
  return {
    ...api,
    list: api.list ?? studioExtras.list,
    preview: api.preview ?? studioExtras.preview,
    presets: api.presets ?? studioExtras.presets,
    ask: api.ask ?? studioExtras.ask,
  };
}
