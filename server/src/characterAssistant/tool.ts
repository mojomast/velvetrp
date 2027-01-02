/**
 * The one tool the build assistant forces on the model. Option ids are closed enums drawn from the
 * draft's own choice groups, and scores are integers 3-20 keyed by the draft's own ability ids, so a
 * well-behaved model can only name things the player could pick. The server still checks every
 * proposal afterwards: the schema is a hint to the model, never the authority.
 */
import {
  CHARACTER_BUILD_ADVICE_TOOL,
  MAX_CHARACTER_BUILD_ASSISTANT_ANSWER,
  MAX_CHARACTER_BUILD_PROPOSALS,
  type CharacterDraftHttpView,
} from "@velvet/contracts";
import type { CompletionFunctionTool, CompletionJsonValue } from "../provider/index.js";

export type OptionGroupId = "race" | "background" | "class";
export type OptionReference = Extract<
  CharacterDraftHttpView["choiceGroups"][number],
  { id: OptionGroupId }
>["options"][number]["reference"];

export interface DraftOption {
  token: string;
  reference: OptionReference;
  name: string;
  description: string;
}

/** The draft's offered options under the short ids the model sees, and the way back to exact references. */
export interface DraftOptionTokens {
  groups: Record<OptionGroupId, DraftOption[]>;
  abilityIds: string[];
  /** Resolves a model token to the exact pinned reference, or null when it names nothing offered. */
  resolve(group: OptionGroupId, token: unknown): OptionReference | null;
  /** The option behind an exact reference, if the draft offers it. */
  optionFor(reference: { packId: string; packVersion: string; kind: string; definitionId: string }): DraftOption | null;
}

export const OPTION_GROUP_IDS: readonly OptionGroupId[] = ["race", "background", "class"];
const referenceKey = (reference: { packId: string; packVersion: string; kind: string; definitionId: string }) =>
  `${reference.kind}\0${reference.packId}\0${reference.packVersion}\0${reference.definitionId}`;

export function draftOptionTokens(draft: CharacterDraftHttpView): DraftOptionTokens {
  const byKey = new Map<string, DraftOption>();
  const groups = {} as Record<OptionGroupId, DraftOption[]>;
  for (const id of OPTION_GROUP_IDS) {
    const group = draft.choiceGroups.find((candidate) => candidate.id === id);
    const options =
      group && group.id === id
        ? (group.options as { reference: OptionReference; name: string; description: string }[])
        : [];
    const counts = new Map<string, number>();
    for (const option of options)
      counts.set(option.reference.definitionId, (counts.get(option.reference.definitionId) ?? 0) + 1);
    // A definition id is the token unless two pinned packs offer the same one; then the pack names it.
    groups[id] = options.map((option) => {
      const token =
        counts.get(option.reference.definitionId) === 1
          ? option.reference.definitionId
          : `${option.reference.packId}/${option.reference.definitionId}`;
      const entry = { token, reference: option.reference, name: option.name, description: option.description };
      byKey.set(referenceKey(option.reference), entry);
      return entry;
    });
  }
  return {
    groups,
    abilityIds: Object.keys(draft.allocation.scores),
    resolve(group, token) {
      if (typeof token !== "string") return null;
      return groups[group].find((option) => option.token === token)?.reference ?? null;
    },
    optionFor(reference) {
      return byKey.get(referenceKey(reference)) ?? null;
    },
  };
}

const text = (maxLength: number, description: string): CompletionJsonValue => ({
  type: "string",
  minLength: 1,
  maxLength,
  description,
});

/** Builds `submit_build_advice`: top-level additionalProperties false and no `strict`, as every provider accepts. */
export function buildAdviceTool(tokens: DraftOptionTokens): CompletionFunctionTool {
  const selections: Record<string, CompletionJsonValue> = {};
  for (const id of OPTION_GROUP_IDS) {
    const values = tokens.groups[id].map((option) => option.token);
    if (values.length > 0)
      selections[id] = { type: "string", enum: values, description: `A ${id} id from the offered options.` };
  }
  selections.starterGrant = { type: "string", enum: ["kit", "currency"], description: "Starting kit or coins." };
  const scoreProperties = Object.fromEntries(
    tokens.abilityIds.map((id): [string, CompletionJsonValue] => [id, { type: "integer", minimum: 3, maximum: 20 }]),
  );
  return {
    name: CHARACTER_BUILD_ADVICE_TOOL,
    description:
      "Answer the player and, only when they want a change, propose up to three changes to their level-1 character. Nothing is applied until the player presses Apply.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["answer", "proposals"],
      properties: {
        answer: text(MAX_CHARACTER_BUILD_ASSISTANT_ANSWER, "Your reply to the player, in plain friendly words."),
        proposals: {
          type: "array",
          maxItems: MAX_CHARACTER_BUILD_PROPOSALS,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["title", "why", "change"],
            properties: {
              title: text(80, "A short name for the change, like 'Become a dwarf'."),
              why: text(400, "One or two plain sentences on why this helps."),
              change: {
                type: "object",
                additionalProperties: false,
                properties: {
                  selections: {
                    type: "object",
                    additionalProperties: false,
                    properties: selections,
                  },
                  allocation: {
                    type: "object",
                    additionalProperties: false,
                    required: ["method", "scores"],
                    properties: {
                      method: {
                        type: "string",
                        enum: ["standard-array", "point-buy", "manual"],
                        description:
                          "standard-array uses 15,14,13,12,10,8 once each; point-buy spends exactly 27 points on scores 8-15.",
                      },
                      scores: {
                        type: "object",
                        additionalProperties: false,
                        required: tokens.abilityIds,
                        properties: scoreProperties,
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  };
}

/** What the model sent, before any server check: proposals stay unknown until validated one by one. */
export interface RawAdvice {
  answer: string;
  proposals: unknown[];
}

/** Reads the forced call's arguments. Anything but an object with a non-empty answer is bad arguments. */
export function parseAdviceArguments(argumentsText: string): RawAdvice | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(argumentsText);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const { answer, proposals } = parsed as { answer?: unknown; proposals?: unknown };
  if (typeof answer !== "string" || answer.trim().length === 0) return null;
  if (proposals !== undefined && !Array.isArray(proposals)) return null;
  return { answer: answer.trim(), proposals: proposals ?? [] };
}
