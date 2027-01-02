import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  ApiInputError,
  askCharacterBuildAssistant,
  getCharacterDraftPresets,
  listCharacterDrafts,
  previewCharacterDraft,
  retryAfterSecondsFrom,
  updateCharacterDraft,
} from "./api";
import { characterDerivedStatisticSchema } from "@velvet/contracts";
import { derived as looseDerived, makeDraft } from "./components/rpg/character/studio/studioFixture.testing";

/** Derived numbers the strict contract accepts: nine explanations, one per statistic. */
const derived = (maxHp: number) => ({
  ...looseDerived(maxHp),
  explanations: characterDerivedStatisticSchema.options.map((statistic) => ({
    statistic,
    formula: "given",
    inputs: {},
    result: 0,
  })),
});

const BASE = "/api/rpg/v1/campaigns/campaign-1/character-drafts";
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
function stubFetch(...responses: Response[]) {
  const fetchMock = vi.fn(async () => responses.shift() ?? json({}, 500));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
const sent = (fetchMock: ReturnType<typeof stubFetch>, index = 0) => {
  const [url, init] = fetchMock.mock.calls[index] as unknown as [string, RequestInit];
  return { url, init, body: init.body ? JSON.parse(String(init.body)) : undefined };
};
const completion = { complete: true, issues: [] };
const entry = (maxHp: number | null) => ({
  valid: true,
  issues: [],
  normalizedChange: null,
  finalScores: null,
  derived: maxHp === null ? null : derived(maxHp),
  completion,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("character studio api", () => {
  it("lists active drafts and refuses a list that breaks the contract", async () => {
    const item = {
      id: "draft-1",
      personaId: "persona-1",
      status: "active",
      revision: 4,
      updatedAt: "2027-01-02T10:00:00.000Z",
      complete: false,
      raceName: "Dwarf",
      className: null,
    };
    const fetchMock = stubFetch(json({ drafts: [item] }), json({ drafts: [{ ...item, controllerPrincipalId: "x" }] }));
    await expect(listCharacterDrafts("campaign-1")).resolves.toEqual({ drafts: [item] });
    expect(sent(fetchMock).url).toBe(BASE);
    expect(sent(fetchMock).init.cache).toBe("no-store");
    await expect(listCharacterDrafts("campaign-1")).rejects.toThrow();
  });

  it("posts a preview with the abort signal and checks the answer matches the question", async () => {
    const change = { selections: { starterGrant: "kit" as const } };
    const answer = { basedOnRevision: 3, current: entry(10), candidates: [{ key: "gear-kit", ...entry(11) }] };
    const fetchMock = stubFetch(
      json(answer),
      json({ ...answer, basedOnRevision: 4 }),
      json({ ...answer, candidates: [{ key: "other", ...entry(11) }] }),
    );
    const controller = new AbortController();
    const input = { basedOnRevision: 3, candidates: [{ key: "gear-kit", change }] };
    await expect(previewCharacterDraft("campaign-1", "draft-1", input, { signal: controller.signal })).resolves.toEqual(
      answer,
    );
    const first = sent(fetchMock);
    expect(first.url).toBe(`${BASE}/draft-1/preview`);
    expect(first.init.method).toBe("POST");
    expect(first.init.signal).toBe(controller.signal);
    expect(first.body).toEqual(input);
    await expect(previewCharacterDraft("campaign-1", "draft-1", input)).rejects.toThrow(/did not match/);
    await expect(previewCharacterDraft("campaign-1", "draft-1", input)).rejects.toThrow(/did not match/);
  });

  it("refuses a preview question the contract does not allow before sending it", async () => {
    const fetchMock = stubFetch();
    const change = { selections: { starterGrant: "kit" as const } };
    await expect(
      previewCharacterDraft("campaign-1", "draft-1", {
        basedOnRevision: 1,
        candidates: [
          { key: "same", change },
          { key: "same", change },
        ],
      }),
    ).rejects.toBeInstanceOf(ApiInputError);
    await expect(
      previewCharacterDraft("campaign-1", "draft-1", {
        basedOnRevision: 1,
        candidates: [{ key: "roll", change: { allocation: { method: "server-roll" } } as never }],
      }),
    ).rejects.toBeInstanceOf(ApiInputError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads presets", async () => {
    const preset = {
      id: "preset-fighter",
      name: "Stout fighter",
      pitch: "A tough front-line fighter.",
      change: { selections: { starterGrant: "kit" } },
      derived: derived(12),
    };
    const fetchMock = stubFetch(json({ presets: [preset] }));
    await expect(getCharacterDraftPresets("campaign-1", "draft-1")).resolves.toEqual({ presets: [preset] });
    expect(sent(fetchMock).url).toBe(`${BASE}/draft-1/presets`);
  });

  it("asks the guide and checks the revision it answered for", async () => {
    const answer = { basedOnRevision: 3, source: "guide", answer: "Try a dwarf.", proposals: [], droppedProposals: 0 };
    const fetchMock = stubFetch(json(answer), json({ ...answer, basedOnRevision: 2 }));
    const input = { basedOnRevision: 3, idempotencyKey: "ask-1", message: "  make me tougher  ", history: [] };
    await expect(askCharacterBuildAssistant("campaign-1", "draft-1", input)).resolves.toEqual(answer);
    const first = sent(fetchMock);
    expect(first.url).toBe(`${BASE}/draft-1/assistant-messages`);
    expect(first.body.message).toBe("make me tougher");
    await expect(askCharacterBuildAssistant("campaign-1", "draft-1", input)).rejects.toThrow(/did not match/);
  });

  it("rejects a rate-limited question with the status and Retry-After seconds", async () => {
    stubFetch(
      json(
        {
          type: "about:blank",
          title: "Too many requests",
          status: 429,
          detail: "Slow down",
          code: "CHARACTER_ASSISTANT_RATE_LIMITED",
        },
        429,
        { "Retry-After": "42" },
      ),
    );
    const failure = await askCharacterBuildAssistant("campaign-1", "draft-1", {
      basedOnRevision: 3,
      idempotencyKey: "ask-1",
      message: "hello",
      history: [],
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).status).toBe(429);
    expect((failure as ApiError).retryAfterSeconds).toBe(42);
  });

  it("reads Retry-After as seconds or as a date, and keeps older ApiErrors working", () => {
    expect(retryAfterSecondsFrom("7")).toBe(7);
    expect(retryAfterSecondsFrom(null)).toBeNull();
    expect(retryAfterSecondsFrom("soon")).toBeNull();
    const now = Date.parse("2027-01-02T12:00:00.000Z");
    expect(retryAfterSecondsFrom("Sat, 02 Jan 2027 12:00:30 GMT", now)).toBe(30);
    expect(new ApiError(500, "boom").retryAfterSeconds).toBeNull();
  });

  it("saves a new allocation through the update", async () => {
    const scores = { strength: 14, dexterity: 15, constitution: 13, intelligence: 12, wisdom: 10, charisma: 8 };
    const draft = makeDraft({}, { revision: 4, allocation: { method: "standard-array", scores } as never });
    const fetchMock = stubFetch(
      json({
        draft,
        receipt: {
          draftId: "draft-1",
          idempotencyKey: "save-1",
          type: "update",
          revisionBefore: 3,
          revisionAfter: 4,
          occurredAt: "2027-01-02T10:00:00.000Z",
        },
      }),
    );
    const allocation = { method: "standard-array" as const, scores };
    const saved = await updateCharacterDraft("campaign-1", "draft-1", {
      expectedRevision: 3,
      idempotencyKey: "save-1",
      allocation,
    });
    expect(saved.draft.allocation).toEqual(allocation);
    expect(sent(fetchMock).body).toEqual({ expectedRevision: 3, idempotencyKey: "save-1", allocation });
    await expect(
      updateCharacterDraft("campaign-1", "draft-1", {
        expectedRevision: 3,
        idempotencyKey: "save-2",
        allocation: { method: "server-roll" } as never,
      }),
    ).rejects.toBeInstanceOf(ApiInputError);
  });
});
