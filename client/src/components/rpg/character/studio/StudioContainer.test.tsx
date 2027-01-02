import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACOLYTE, classRef, entry, makeDraft, raceRef } from "./studioFixture.testing";
import { StudioContainer } from "./StudioContainer";
import type { StudioApi } from "./studioApi";
import type { StudioChange, StudioDraft } from "./studioTypes";

beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const personas = [{ id: "persona-1", name: "Brannoch Oake" }];
type Update = { expectedRevision: number; idempotencyKey: string } & StudioChange;

/** A server in memory: it keeps one draft, works out what is left with the test fixture, and previews hit points. */
function fakeApi() {
  let stored: StudioDraft = makeDraft({}, { revision: 0 });
  const save = (change: StudioChange) => {
    stored = makeDraft(
      { ...stored.selections, ...change.selections },
      { revision: stored.revision + 1, allocation: (change.allocation as never) ?? stored.allocation },
    );
    return { draft: stored, receipt: {} as never };
  };
  const hp = (race: unknown) =>
    (race as { definitionId?: string } | null)?.definitionId === "srd-5.1:race:dwarf" ? 12 : 10;
  const api = {
    list: vi.fn(async () => ({ drafts: [] })),
    create: vi.fn(async () => ({ draft: stored, receipt: {} as never })),
    get: vi.fn(async () => stored),
    update: vi.fn(async (_campaignId: string, _draftId: string, input: Update) => save(input)),
    reroll: vi.fn(),
    finalize: vi.fn(async () => ({ character: { id: "campaign-character-1" } }) as never),
    getSheet: vi.fn(),
    presets: vi.fn(async () => ({ presets: [] })),
    preview: vi.fn(
      async (
        _campaignId: string,
        _draftId: string,
        input: { basedOnRevision: number; candidates: Array<{ key: string; change: StudioChange }> },
      ) => ({
        basedOnRevision: input.basedOnRevision,
        current: {
          ...entry(stored.selections.race ? hp(stored.selections.race) : null),
          completion: stored.completion,
        },
        candidates: input.candidates.map(({ key, change }) => ({
          key,
          ...entry(hp(change.selections?.race ?? stored.selections.race)),
          normalizedChange: change,
        })),
      }),
    ),
    ask: vi.fn(async (_campaignId: string, _draftId: string, input: { basedOnRevision: number }) => ({
      basedOnRevision: input.basedOnRevision,
      source: "model" as const,
      answer: "A fighter in a ready pack keeps you standing.",
      proposals: [
        {
          proposalId: "a".repeat(64),
          title: "Become a fighter",
          why: "Fighters are tough and simple to play.",
          change: { selections: { class: classRef(0), background: ACOLYTE, starterGrant: "kit" } } as StudioChange,
          diff: [{ path: "selections.class", label: "Calling", before: null, after: "Fighter" }],
        },
      ],
      droppedProposals: 0,
    })),
  };
  return { api, typed: api as unknown as StudioApi, stored: () => stored };
}

describe("StudioContainer", () => {
  it("makes a hero: pick a character, pick an ancestry with live numbers, take the guide's idea, finish and join", async () => {
    const { api, typed, stored } = fakeApi();
    const onFinished = vi.fn(async () => undefined);
    const identity = vi.fn();
    render(
      <StudioContainer
        campaignId="campaign-1"
        personas={personas}
        api={typed}
        previewDelay={0}
        onFinished={onFinished}
        onDraftIdentity={identity}
      />,
    );
    await waitFor(() => expect(api.list).toHaveBeenCalledWith("campaign-1"));

    // 1. Who: the hero starts quietly, with the standard array in the canonical order.
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Brannoch Oake" })));
    expect(api.create).toHaveBeenCalledWith(
      "campaign-1",
      expect.objectContaining({
        personaId: "persona-1",
        durability: "durable",
        allocation: {
          method: "standard-array",
          scores: { might: 15, agility: 14, resolve: 13, insight: 12, presence: 10, craft: 8 },
        },
      }),
    );
    expect(identity).toHaveBeenCalledWith("draft-1");
    expect(await screen.findByRole("heading", { level: 2, name: "How do you want to start?" })).toBeTruthy();
    await waitFor(() => expect(api.presets).toHaveBeenCalledWith("campaign-1", "draft-1"));

    // 2. Build it myself, then the ancestry cards get their numbers from one preview.
    fireEvent.click(screen.getByRole("button", { name: /Build it myself/ }));
    const dwarf = await screen.findByRole("radio", { name: /Dwarf/ });
    await waitFor(() =>
      expect(api.preview).toHaveBeenLastCalledWith(
        "campaign-1",
        "draft-1",
        expect.objectContaining({
          basedOnRevision: 0,
          candidates: expect.arrayContaining([expect.objectContaining({ key: "race-1" })]),
        }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );
    await waitFor(() => expect(within(dwarf).getByText("Hit points 12")).toBeTruthy());

    await act(async () => fireEvent.click(dwarf));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    expect(api.update.mock.calls[0]![2]).toMatchObject({ expectedRevision: 0, selections: { race: raceRef(1) } });
    const sheet = await screen.findByRole("region", { name: "Your hero's sheet" });
    await waitFor(() => expect(sheet.querySelector('[data-stat="hp"]')?.textContent).toMatch(/Hit points\s*12/));
    expect(within(sheet).getByText("Brannoch Oake")).toBeTruthy();

    // 3. The guide suggests a change; Apply saves it like any other.
    fireEvent.click(screen.getByRole("tab", { name: "Guide" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Make my hero tougher" })));
    await waitFor(() => expect(api.ask).toHaveBeenCalledTimes(1));
    expect(api.ask.mock.calls[0]![0]).toBe("campaign-1");
    expect(api.ask.mock.calls[0]![1]).toBe("draft-1");
    expect(api.ask.mock.calls[0]![2]).toMatchObject({ basedOnRevision: 1, message: "Make my hero tougher" });
    const apply = await screen.findByRole("button", { name: "Apply" });
    await act(async () => fireEvent.click(apply));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(2));
    expect(api.update.mock.calls[1]![2]).toMatchObject({
      expectedRevision: 1,
      selections: { class: classRef(0), background: ACOLYTE, starterGrant: "kit" },
    });
    await waitFor(() => expect(stored().completion.complete).toBe(true));

    // 4. Finish: finalize at the latest revision, then bring the hero in.
    fireEvent.click(within(screen.getByRole("navigation", { name: "Steps" })).getByRole("button", { name: /Finish/ }));
    const finish = await screen.findByRole("button", { name: "Finish my hero" });
    await waitFor(() => expect((finish as HTMLButtonElement).disabled).toBe(false));
    await act(async () => fireEvent.click(finish));
    await waitFor(() => expect(api.finalize).toHaveBeenCalledTimes(1));
    expect(api.finalize).toHaveBeenCalledWith(
      "campaign-1",
      "draft-1",
      expect.objectContaining({ expectedRevision: 2, idempotencyKey: expect.stringMatching(/^studio-finalize-/) }),
    );
    expect(onFinished).toHaveBeenCalledWith({ character: { id: "campaign-character-1" } });
    expect(identity).toHaveBeenLastCalledWith(null);
    expect(await screen.findByRole("heading", { name: "Brannoch Oake is ready to play." })).toBeTruthy();
  });

  it("opens a remembered draft, and forgets one that is already finished", async () => {
    const { api, typed } = fakeApi();
    api.get.mockResolvedValueOnce(makeDraft({ race: raceRef(1) }, { status: "finalized" as never }));
    const identity = vi.fn();
    render(
      <StudioContainer
        campaignId="campaign-1"
        personas={personas}
        api={typed}
        initialDraftId="draft-1"
        onDraftIdentity={identity}
        previewDelay={0}
      />,
    );
    await waitFor(() => expect(identity).toHaveBeenCalledWith(null));
    expect(await screen.findByRole("heading", { level: 2, name: "Who are you playing?" })).toBeTruthy();
    expect(api.presets).not.toHaveBeenCalled();
  });

  it("uses one key for a start that is tried again, so a retry cannot make two heroes", async () => {
    const { api, typed } = fakeApi();
    api.create.mockRejectedValueOnce(new Error("offline"));
    render(<StudioContainer campaignId="campaign-1" personas={personas} api={typed} previewDelay={0} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Brannoch Oake" })));
    expect(await screen.findByRole("alert")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Brannoch Oake" })));
    expect(api.create).toHaveBeenCalledTimes(2);
    const keys = api.create.mock.calls.map((call) => (call as unknown as [string, { idempotencyKey: string }])[1]);
    expect(keys[0]!.idempotencyKey).toBe(keys[1]!.idempotencyKey);
  });
});
