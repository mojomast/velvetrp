import type {
  CharacterBuildAssistantRequest,
  CharacterBuildAssistantResponse,
  CharacterDraftChange,
} from "@velvet/contracts";

export type {
  CharacterBuildAssistantRequest,
  CharacterBuildAssistantResponse,
  CharacterBuildAssistantTurn,
  CharacterBuildProposal,
  CharacterBuildProposalDiffRow as CharacterBuildDiffRow,
  CharacterDraftChange,
} from "@velvet/contracts";
export {
  MAX_CHARACTER_BUILD_ASSISTANT_HISTORY as ASSISTANT_HISTORY_LIMIT,
  MAX_CHARACTER_BUILD_ASSISTANT_HISTORY_TEXT as ASSISTANT_HISTORY_TEXT_LIMIT,
  MAX_CHARACTER_BUILD_ASSISTANT_MESSAGE as ASSISTANT_MESSAGE_LIMIT,
} from "@velvet/contracts";

/** What the panel needs of the draft view: which draft, and how far along it is. */
export type AssistantDraft = { id: string; revision: number };

export type AskAssistant = (input: CharacterBuildAssistantRequest) => Promise<CharacterBuildAssistantResponse>;
export type ApplyChange = (change: CharacterDraftChange, label: string) => Promise<unknown>;
