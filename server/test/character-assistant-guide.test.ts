/** The deterministic guide, the tool schema and the in-memory limits of the build assistant. */
import { describe, expect, it } from "vitest";
import type { CharacterDraftHttpView, CharacterDraftPreset, CharacterDraftPreviewEntry } from "@velvet/contracts";
import {
  HELP_ANSWER,
  guideIntent,
  quickBuildReply,
  raceToughness,
  swapIntoToughness,
  toughnessAbility,
  tougherReply,
} from "../src/characterAssistant/guide.js";
import {
  createCharacterAssistantLimiter,
  createCharacterAssistantReplayCache,
} from "../src/characterAssistant/limits.js";
import { buildAssistantMessages } from "../src/characterAssistant/prompt.js";
import {
  guideReply,
  modelProposalToCandidate,
  proposalIdFor,
  validateProposals,
} from "../src/characterAssistant/service.js";
import { buildAdviceTool, draftOptionTokens, parseAdviceArguments } from "../src/characterAssistant/tool.js";

const pack = { packId: "srd-5.1", packVersion: "1.0.0" };
const ref = <Kind extends string>(kind: Kind, id: string) => ({ kind, ...pack, definitionId: `srd-5.1:${kind}:${id}` });
const option = (kind: "race" | "background" | "class", id: string, name: string, description: string) => ({
  reference: ref(kind, id) as never,
  name,
  description,
});
const completion = {
  complete: false,
  issues: [{ code: "missing-race" as const, path: "selections.race", message: "Choose an ancestry" }],
};

function draftFixture(overrides: Partial<CharacterDraftHttpView> = {}): CharacterDraftHttpView {
  return {
    id: "draft-1",
    campaignId: "campaign-1",
    personaId: "persona-1",
    status: "active",
    durability: "durable",
    expiresAt: null,
    effectivelyExpired: false,
    revision: 4,
    rulesProfileId: "srd-5.1",
    rulesetId: "dnd-5e",
    rulesetVersion: "5.1",
    pins: [{ ...pack, publicationDigest: "a".repeat(64) }],
    allocation: {
      method: "standard-array",
      scores: { strength: 15, dexterity: 14, constitution: 13, intelligence: 12, wisdom: 10, charisma: 8 },
    },
    selections: { race: null, background: null, class: null, starterGrant: null, preparedSpells: [] },
    choiceGroups: [
      {
        id: "race",
        required: true,
        options: [
          option("race", "human", "Human", "Adaptable people found everywhere."),
          option("race", "dwarf", "Dwarf", "Stout and hardy folk of the deep halls. ".repeat(20)),
          option("race", "hill-dwarf", "Hill Dwarf", "Dwarves with keen senses and deep resilience."),
        ],
      },
      {
        id: "background",
        required: true,
        options: [option("background", "acolyte", "Acolyte", "You served a temple.")],
      },
      {
        id: "class",
        required: true,
        options: [
          option("class", "fighter", "Fighter", "A master of weapons and armor."),
          option("class", "wizard", "Wizard", "A scholar of arcane magic."),
        ],
      },
      { id: "starter-grant", required: true, options: ["kit", "currency"] },
    ],
    completion,
    derivedPreview: null,
    startingGrants: [],
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
    ...overrides,
  } as CharacterDraftHttpView;
}

const entry = (finalScores: Record<string, number> | null, change: unknown = null): CharacterDraftPreviewEntry => ({
  valid: true,
  issues: [],
  normalizedChange: change as never,
  finalScores,
  derived: null,
  completion,
});

describe("the guide", () => {
  const draft = draftFixture();
  const tokens = draftOptionTokens(draft);

  it("tells an option question from a toughness, quick-build or general one", () => {
    expect(guideIntent("What does a wizard do?", draft, tokens)).toMatchObject({ kind: "explain", name: "Wizard" });
    expect(guideIntent("what is a hill dwarf", draft, tokens)).toMatchObject({ kind: "explain", name: "Hill Dwarf" });
    expect(guideIntent("Make me tougher", draft, tokens)).toEqual({ kind: "tougher" });
    expect(guideIntent("I want more HP to survive", draft, tokens)).toEqual({ kind: "tougher" });
    expect(guideIntent("Just pick for me", draft, tokens)).toEqual({ kind: "quick" });
    expect(guideIntent("quick build please", draft, tokens)).toEqual({ kind: "quick" });
    expect(guideIntent("hello", draft, tokens)).toEqual({ kind: "help" });
  });

  it("explains an option from its own description, and otherwise lists what it can do", () => {
    const explained = guideReply(
      {
        draft,
        preview: () => {
          throw new Error("unused");
        },
        presets: null,
        request: { message: "What does a fighter do?" } as never,
      },
      tokens,
    );
    expect(explained).toEqual({ answer: "Fighter: A master of weapons and armor.", proposals: [] });
    const help = guideReply(
      {
        draft,
        preview: () => {
          throw new Error("unused");
        },
        presets: null,
        request: { message: "hi" } as never,
      },
      tokens,
    );
    expect(help).toEqual({ answer: HELP_ANSWER, proposals: [] });
  });

  it("moves the best score into Constitution and picks the ancestry with the best Constitution bonus", () => {
    expect(toughnessAbility(tokens.abilityIds)).toBe("constitution");
    expect(toughnessAbility(["might", "agility", "resolve", "insight", "presence", "craft"])).toBe("resolve");
    const entries = new Map([
      ["srd-5.1:race:human", entry({ constitution: 14 })],
      ["srd-5.1:race:dwarf", entry({ constitution: 15 })],
      ["srd-5.1:race:hill-dwarf", entry({ constitution: 15 })],
    ]);
    const races = raceToughness(draft, tokens, "constitution", entries);
    expect(races.map((race) => [race.name, race.bonus])).toEqual([
      ["Human", 1],
      ["Dwarf", 2],
      ["Hill Dwarf", 2],
    ]);
    const reply = tougherReply(draft, tokens, races);
    expect(reply.proposals).toHaveLength(1);
    expect(reply.proposals[0]!.change).toEqual({
      selections: { race: ref("race", "dwarf") },
      allocation: {
        method: "standard-array",
        scores: { strength: 13, dexterity: 14, constitution: 15, intelligence: 12, wisdom: 10, charisma: 8 },
      },
    });
    expect(reply.proposals[0]!.why).toContain("Dwarf");
  });

  it("leaves a rolled allocation alone and says so when nothing would help", () => {
    const rolled = draftFixture({
      allocation: {
        method: "server-roll",
        algorithm: "srd-5.1-4d6-drop-lowest-v1",
        scores: { strength: 10, dexterity: 10, constitution: 16, intelligence: 10, wisdom: 10, charisma: 10 },
        terms: [],
      } as never,
      selections: {
        race: ref("race", "dwarf") as never,
        background: null,
        class: null,
        starterGrant: null,
        preparedSpells: [],
      },
    });
    expect(swapIntoToughness(rolled, "constitution")).toBeNull();
    const rolledTokens = draftOptionTokens(rolled);
    const reply = tougherReply(rolled, rolledTokens, [
      { reference: ref("race", "dwarf") as never, name: "Dwarf", bonus: 2, maxHp: null },
      { reference: ref("race", "human") as never, name: "Human", bonus: 1, maxHp: null },
    ]);
    expect(reply.proposals).toEqual([]);
    expect(reply.answer).toContain("already");
  });

  it("offers the preset for the chosen class, else the first", () => {
    const preset = (id: string, klass: string): CharacterDraftPreset => ({
      id,
      name: id,
      pitch: `A ${id}.`,
      change: { selections: { class: ref("class", klass) as never } },
      derived: {} as never,
    });
    const presets = [preset("Bruiser", "fighter"), preset("Scholar", "wizard")];
    expect(quickBuildReply(draft, presets).proposals[0]!.title).toBe("Use the Bruiser build");
    const wizard = draftFixture({
      selections: {
        race: null,
        background: null,
        class: ref("class", "wizard") as never,
        starterGrant: null,
        preparedSpells: [],
      },
    });
    expect(quickBuildReply(wizard, presets).proposals[0]!.title).toBe("Use the Scholar build");
    expect(quickBuildReply(draft, []).answer).toBe(HELP_ANSWER);
  });
});

describe("the advice tool and the server's checks", () => {
  const draft = draftFixture();
  const tokens = draftOptionTokens(draft);

  it("closes option ids and ability ids into enums, with no strict flag", () => {
    const tool = buildAdviceTool(tokens);
    expect(tool.name).toBe("submit_build_advice");
    expect(tool.parameters.additionalProperties).toBe(false);
    expect(JSON.stringify(tool)).not.toContain("strict");
    const change = (tool.parameters as any).properties.proposals.items.properties.change.properties;
    expect(change.selections.properties.race.enum).toEqual([
      "srd-5.1:race:human",
      "srd-5.1:race:dwarf",
      "srd-5.1:race:hill-dwarf",
    ]);
    expect(change.allocation.properties.scores.properties.constitution).toEqual({
      type: "integer",
      minimum: 3,
      maximum: 20,
    });
    expect(change.allocation.properties.scores.required).toEqual(tokens.abilityIds);
  });

  it("cuts descriptions to 300 characters and keeps ids of people and places out", () => {
    const [system] = buildAssistantMessages(draft, tokens, "Wren", { message: "hi", history: [] });
    expect(system!.content).toContain("Wren");
    expect(system!.content).not.toContain("campaign-1");
    expect(system!.content).not.toContain("persona-1");
    const about = JSON.parse(system!.content!.slice(system!.content!.indexOf("{"))).options.Ancestry[1].about as string;
    expect(about.length).toBeLessThanOrEqual(300);
  });

  it("reads only well-formed arguments", () => {
    expect(parseAdviceArguments("{nope")).toBeNull();
    expect(parseAdviceArguments(JSON.stringify({ answer: "  " }))).toBeNull();
    expect(parseAdviceArguments(JSON.stringify({ answer: "Hi", proposals: {} }))).toBeNull();
    expect(parseAdviceArguments(JSON.stringify({ answer: " Hi " }))).toEqual({ answer: "Hi", proposals: [] });
  });

  it("maps tokens to exact references and drops anything forged", () => {
    expect(
      modelProposalToCandidate(
        { title: "Dwarf", why: "Hardy.", change: { selections: { race: "srd-5.1:race:dwarf" } } },
        tokens,
      )?.change,
    ).toEqual({ selections: { race: ref("race", "dwarf") } });
    for (const change of [
      { selections: { race: "srd-5.1:race:orc" } },
      { selections: { race: ref("race", "dwarf") } },
      { selections: { preparedSpells: [] } },
      { allocation: { method: "server-roll" } },
      {
        allocation: {
          method: "manual",
          scores: { strength: 2, dexterity: 14, constitution: 13, intelligence: 12, wisdom: 10, charisma: 8 },
        },
      },
      { extra: true },
    ])
      expect(modelProposalToCandidate({ title: "t", why: "w", change }, tokens), JSON.stringify(change)).toBeNull();
  });

  it("keeps what the preview accepts, with server-built rows and a stable id", () => {
    const change = { selections: { race: ref("race", "dwarf") as never } };
    const preview = (input: { candidates: { key: string; change: unknown }[] }) => ({
      basedOnRevision: 4,
      current: entry({ strength: 15, dexterity: 14, constitution: 13, intelligence: 12, wisdom: 10, charisma: 8 }),
      candidates: input.candidates.map((candidate, index) =>
        index === 0
          ? {
              key: candidate.key,
              ...entry(
                { strength: 15, dexterity: 14, constitution: 15, intelligence: 12, wisdom: 10, charisma: 8 },
                candidate.change,
              ),
            }
          : {
              key: candidate.key,
              valid: false,
              issues: [{ code: "option-unavailable" as const, path: "selections", message: "no" }],
              normalizedChange: null,
              finalScores: null,
              derived: null,
              completion,
            },
      ),
    });
    const result = validateProposals({ draft, preview: preview as never }, tokens, [
      { title: "Dwarf", why: "Hardy.", change },
      { title: "Human", why: "Flexible.", change: { selections: { race: ref("race", "human") as never } } },
      null,
    ]);
    expect(result.droppedProposals).toBe(2);
    expect(result.proposals).toHaveLength(1);
    expect(result.proposals[0]!.proposalId).toBe(proposalIdFor(4, change));
    expect(result.proposals[0]!.diff).toEqual([
      { path: "selections.race", label: "Ancestry", before: null, after: "Dwarf" },
      { path: "finalScores.constitution", label: "Constitution with ancestry", before: "13", after: "15" },
    ]);
  });
});

describe("the assistant's limits", () => {
  it("allows eight a minute and sixty a day per person, and one question at a time per draft", () => {
    const limiter = createCharacterAssistantLimiter();
    const start = 1_000_000;
    for (let index = 0; index < 8; index += 1) {
      const slot = limiter.acquire("p", "d", start + index);
      expect(slot.allowed).toBe(true);
      if (slot.allowed) slot.release();
    }
    const ninth = limiter.acquire("p", "d", start + 10);
    expect(ninth).toEqual({ allowed: false, retryAfterSeconds: 60 });
    expect(limiter.acquire("q", "d2", start).allowed).toBe(true);
    expect(limiter.acquire("r", "d2", start)).toMatchObject({ allowed: false });

    const daily = createCharacterAssistantLimiter();
    for (let index = 0; index < 60; index += 1) {
      const slot = daily.acquire("p", "d", start + index * 61_000);
      expect(slot.allowed, `question ${index}`).toBe(true);
      if (slot.allowed) slot.release();
    }
    const over = daily.acquire("p", "d", start + 60 * 61_000);
    expect(over.allowed).toBe(false);
    if (!over.allowed) expect(over.retryAfterSeconds).toBeGreaterThan(60);
  });

  it("replays one key's answer, refuses a different body and forgets problems", async () => {
    const cache = createCharacterAssistantReplayCache<string>({ entries: 2, ttlMs: 1_000 });
    expect(cache.lookup("k", "a", 0)).toEqual({ kind: "miss" });
    cache.remember("k", "a", 0, Promise.resolve({ kind: "answer", body: "yes" }));
    const hit = cache.lookup("k", "a", 10);
    expect(hit.kind).toBe("hit");
    if (hit.kind === "hit") expect(await hit.outcome).toEqual({ kind: "answer", body: "yes" });
    expect(cache.lookup("k", "b", 10)).toEqual({ kind: "conflict" });
    expect(cache.lookup("k", "a", 2_000)).toEqual({ kind: "miss" });
    const failed = Promise.resolve({ kind: "problem" as const, status: 409, code: "STALE", detail: "stale" });
    cache.remember("s", "a", 0, failed);
    await failed;
    await Promise.resolve();
    expect(cache.lookup("s", "a", 1)).toEqual({ kind: "miss" });
  });
});
