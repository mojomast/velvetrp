import { describe, expect, it } from "vitest";
import {
  CHARACTER_BUILD_ADVICE_TOOL,
  characterBuildAssistantRequestSchema,
  characterBuildAssistantResponseSchema,
  characterBuildProposalSchema,
  characterDraftChangeSchema,
  characterDraftListHttpResponseSchema,
  characterDraftPresetsHttpResponseSchema,
  characterDraftPreviewHttpInputSchema,
  characterDraftPreviewHttpResponseSchema,
  updateCharacterDraftHttpInputSchema,
  updateCharacterDraftInputSchema,
} from "../src/index.js";

const at = "2030-01-01T00:00:00.000Z";
const dwarf = { packId: "srd-5.1", packVersion: "1.0.0", kind: "race", definitionId: "srd-5.1:race:dwarf" };
const standard = {
  method: "standard-array",
  scores: { strength: 15, dexterity: 14, constitution: 13, intelligence: 12, wisdom: 10, charisma: 8 },
};
const derived = {
  maxHp: 10,
  defenses: { guard: 10, evasion: 10, will: 10 },
  initiative: 0,
  speed: 30,
  carryingLimit: 100,
  spellAttack: 0,
  saveDc: 10,
  explanations: [
    "max-hp",
    "defense-guard",
    "defense-evasion",
    "defense-will",
    "initiative",
    "speed",
    "carrying-limit",
    "spell-attack",
    "save-dc",
  ].map((statistic) => ({ statistic, formula: "base", inputs: {}, result: 0 })),
};
const completion = {
  complete: false,
  issues: [{ code: "missing-class", path: "selections.class", message: "Pick a class" }],
};
const entry = { valid: true, issues: [], normalizedChange: null, finalScores: null, derived: null, completion };
const proposal = {
  proposalId: "a".repeat(64),
  title: "Go dwarf",
  why: "Dwarves are sturdy.",
  change: { selections: { race: dwarf } },
  diff: [{ path: "selections.race", label: "Ancestry", before: "Human", after: "Dwarf" }],
};

describe("characterDraftChangeSchema", () => {
  it("accepts selections, allocation, or both", () => {
    expect(characterDraftChangeSchema.safeParse({ selections: { race: dwarf } }).success).toBe(true);
    expect(characterDraftChangeSchema.safeParse({ allocation: standard }).success).toBe(true);
    expect(
      characterDraftChangeSchema.safeParse({ selections: { starterGrant: "kit" }, allocation: standard }).success,
    ).toBe(true);
  });
  it("rejects an empty change, an empty selection patch, extra keys and a server roll", () => {
    expect(characterDraftChangeSchema.safeParse({}).success).toBe(false);
    expect(characterDraftChangeSchema.safeParse({ selections: {} }).success).toBe(false);
    expect(characterDraftChangeSchema.safeParse({ selections: { race: dwarf }, extra: 1 }).success).toBe(false);
    expect(characterDraftChangeSchema.safeParse({ allocation: { method: "server-roll" } }).success).toBe(false);
    expect(
      characterDraftChangeSchema.safeParse({ allocation: { ...standard, scores: { ...standard.scores, charisma: 9 } } })
        .success,
    ).toBe(false);
  });
});

describe("widened draft updates", () => {
  const base = { expectedRevision: 2, idempotencyKey: "key-1" };
  it("keeps selection-only updates and adds allocation updates", () => {
    for (const schema of [updateCharacterDraftHttpInputSchema, updateCharacterDraftInputSchema]) {
      expect(schema.safeParse({ ...base, selections: { race: dwarf } }).success).toBe(true);
      expect(schema.safeParse({ ...base, allocation: standard }).success).toBe(true);
      expect(schema.safeParse(base).success).toBe(false);
      expect(schema.safeParse({ ...base, allocation: { method: "server-roll" } }).success).toBe(false);
      expect(schema.safeParse({ ...base, selections: { race: dwarf }, extra: true }).success).toBe(false);
    }
  });
});

describe("preview", () => {
  it("accepts zero to 24 unique candidates", () => {
    expect(characterDraftPreviewHttpInputSchema.safeParse({ basedOnRevision: 0, candidates: [] }).success).toBe(true);
    const candidates = Array.from({ length: 24 }, (_, index) => ({
      key: `race:${index}`,
      change: { selections: { race: dwarf } },
    }));
    expect(characterDraftPreviewHttpInputSchema.safeParse({ basedOnRevision: 3, candidates }).success).toBe(true);
  });
  it("rejects 25 candidates, duplicate or long keys, bad changes and extra keys", () => {
    const one = (key: string) => ({ key, change: { selections: { race: dwarf } } });
    const parse = (value: unknown) => characterDraftPreviewHttpInputSchema.safeParse(value).success;
    expect(parse({ basedOnRevision: 0, candidates: Array.from({ length: 25 }, (_, index) => one(`k${index}`)) })).toBe(
      false,
    );
    expect(parse({ basedOnRevision: 0, candidates: [one("a"), one("a")] })).toBe(false);
    expect(parse({ basedOnRevision: 0, candidates: [one("k".repeat(41))] })).toBe(false);
    expect(parse({ basedOnRevision: 0, candidates: [one("")] })).toBe(false);
    expect(parse({ basedOnRevision: 0, candidates: [{ key: "a", change: {} }] })).toBe(false);
    expect(
      parse({ basedOnRevision: 0, candidates: [{ key: "a", change: { allocation: { method: "server-roll" } } }] }),
    ).toBe(false);
    expect(parse({ basedOnRevision: 0, candidates: [], extra: 1 })).toBe(false);
  });
  it("accepts a response and ties valid to issues", () => {
    const response = {
      basedOnRevision: 3,
      current: entry,
      candidates: [
        {
          key: "race:dwarf",
          ...entry,
          normalizedChange: { selections: { race: dwarf } },
          finalScores: { strength: 15, constitution: 15 },
          derived,
        },
      ],
    };
    expect(characterDraftPreviewHttpResponseSchema.safeParse(response).success).toBe(true);
    const bad = { ...response, current: { ...entry, valid: false } };
    expect(characterDraftPreviewHttpResponseSchema.safeParse(bad).success).toBe(false);
    const invalid = {
      ...entry,
      valid: false,
      issues: [{ code: "option-unavailable", path: "selections.race", message: "Not offered here" }],
    };
    expect(
      characterDraftPreviewHttpResponseSchema.safeParse({ ...response, candidates: [{ key: "x", ...invalid }] })
        .success,
    ).toBe(true);
  });
});

describe("list and presets", () => {
  const item = {
    id: "draft-1",
    personaId: "persona-1",
    status: "active",
    revision: 4,
    updatedAt: at,
    complete: false,
    raceName: "Dwarf",
    className: null,
  };
  it("accepts up to 20 active drafts", () => {
    expect(characterDraftListHttpResponseSchema.safeParse({ drafts: [item] }).success).toBe(true);
    expect(characterDraftListHttpResponseSchema.safeParse({ drafts: Array(21).fill(item) }).success).toBe(false);
    expect(characterDraftListHttpResponseSchema.safeParse({ drafts: [{ ...item, status: "finalized" }] }).success).toBe(
      false,
    );
  });
  it("limits presets", () => {
    const preset = {
      id: "preset-cleric",
      name: "Stout healer",
      pitch: "Stands firm.",
      change: { allocation: standard },
      derived,
    };
    expect(characterDraftPresetsHttpResponseSchema.safeParse({ presets: [preset] }).success).toBe(true);
    expect(characterDraftPresetsHttpResponseSchema.safeParse({ presets: Array(17).fill(preset) }).success).toBe(false);
    expect(
      characterDraftPresetsHttpResponseSchema.safeParse({ presets: [{ ...preset, name: "n".repeat(61) }] }).success,
    ).toBe(false);
  });
});

describe("assistant", () => {
  const request = { basedOnRevision: 1, idempotencyKey: "ask-1", message: "Make me tougher", history: [] };
  it("names the advice tool", () => {
    expect(CHARACTER_BUILD_ADVICE_TOOL).toBe("submit_build_advice");
  });
  it("accepts a trimmed message and up to eight turns", () => {
    const parsed = characterBuildAssistantRequestSchema.parse({
      ...request,
      message: "  hi  ",
      history: Array.from({ length: 8 }, (_, index) => ({ role: index % 2 ? "guide" : "player", text: "ok" })),
    });
    expect(parsed.message).toBe("hi");
  });
  it("rejects bad message length, long history, long turns and extra keys", () => {
    const parse = (value: unknown) => characterBuildAssistantRequestSchema.safeParse(value).success;
    expect(parse({ ...request, message: "   " })).toBe(false);
    expect(parse({ ...request, message: "m".repeat(801) })).toBe(false);
    expect(parse({ ...request, message: "m".repeat(800) })).toBe(true);
    expect(parse({ ...request, history: Array(9).fill({ role: "player", text: "x" }) })).toBe(false);
    expect(parse({ ...request, history: [{ role: "player", text: "x".repeat(1201) }] })).toBe(false);
    expect(parse({ ...request, history: [{ role: "system", text: "x" }] })).toBe(false);
    expect(parse({ ...request, secret: true })).toBe(false);
  });
  it("limits proposals and validates each one", () => {
    const response = {
      basedOnRevision: 1,
      source: "model",
      answer: "Try a dwarf.",
      proposals: [proposal],
      droppedProposals: 0,
    };
    const parse = (value: unknown) => characterBuildAssistantResponseSchema.safeParse(value).success;
    expect(parse(response)).toBe(true);
    expect(parse({ ...response, proposals: Array(3).fill(proposal), droppedProposals: 3 })).toBe(true);
    expect(parse({ ...response, proposals: Array(4).fill(proposal) })).toBe(false);
    expect(parse({ ...response, droppedProposals: 4 })).toBe(false);
    expect(parse({ ...response, answer: "a".repeat(1501) })).toBe(false);
    expect(parse({ ...response, source: "other" })).toBe(false);
    const proposalOk = (value: unknown) => characterBuildProposalSchema.safeParse(value).success;
    expect(proposalOk({ ...proposal, proposalId: "A".repeat(64) })).toBe(false);
    expect(proposalOk({ ...proposal, title: "t".repeat(81) })).toBe(false);
    expect(proposalOk({ ...proposal, why: "w".repeat(401) })).toBe(false);
    expect(proposalOk({ ...proposal, diff: Array(25).fill(proposal.diff[0]) })).toBe(false);
    expect(proposalOk({ ...proposal, change: { allocation: { method: "server-roll" } } })).toBe(false);
    expect(proposalOk({ ...proposal, change: {} })).toBe(false);
  });
});
