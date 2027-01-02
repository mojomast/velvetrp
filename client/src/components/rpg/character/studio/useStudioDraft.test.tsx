import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../../api";
import { makeDraft, raceRef } from "./studioFixture.testing";
import type { StudioChange, StudioDraft } from "./studioTypes";
import { changeBefore, overlayChange, useStudioDraft } from "./useStudioDraft";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

type UpdateInput = { expectedRevision: number; idempotencyKey: string } & StudioChange;
const SCORES = { strength: 15, dexterity: 14, constitution: 13, intelligence: 12, wisdom: 10, charisma: 8 };

/** A server that applies each PATCH to its own copy and answers with the next revision. */
function fakeServer(start: StudioDraft, { hold = false } = {}) {
  let stored = start;
  const waiting: Array<() => void> = [];
  const update = vi.fn(async (_campaignId: string, _draftId: string, input: UpdateInput) => {
    if (hold) await new Promise<void>((resolve) => waiting.push(resolve));
    if (input.expectedRevision !== stored.revision) throw new ApiError(409, "stale");
    stored = { ...overlayChange(stored, input), revision: stored.revision + 1 };
    return { draft: stored, receipt: {} as never };
  });
  const get = vi.fn(async () => stored);
  return {
    api: { get, update },
    get,
    update,
    release: () => waiting.splice(0).forEach((resolve) => resolve()),
    set: (draft: StudioDraft) => {
      stored = draft;
    },
    stored: () => stored,
  };
}
const open = (server: ReturnType<typeof fakeServer>, mergeDelay = 500) => {
  const newKey = nextKey();
  return renderHook(({ id }) => useStudioDraft(server.api as never, "campaign-1", id, { mergeDelay, newKey }), {
    initialProps: { id: "draft-1" as string | null },
  });
};
function nextKey() {
  let count = 0;
  return () => `key-${++count}`;
}
const race = (index: number): StudioChange => ({ selections: { race: raceRef(index) } as StudioChange["selections"] });
const scores = (over: Partial<typeof SCORES>): StudioChange => ({
  allocation: { method: "manual", scores: { ...SCORES, ...over } } as StudioChange["allocation"],
});

describe("useStudioDraft", () => {
  it("opens the draft, saves each change once and chains the revision", async () => {
    const server = fakeServer(makeDraft(), { hold: true });
    const { result } = open(server);
    expect(result.current.status).toBe("loading");
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.controller?.draft.revision).toBe(3);

    act(() => {
      void result.current.apply(race(0), "Ancestry: Human");
      void result.current.apply({ selections: { starterGrant: "kit" } }, "Gear: kit");
    });
    // Shown at once, before the server has answered.
    expect(result.current.draft?.selections.race?.definitionId).toBe("srd-5.1:race:human");
    expect(result.current.draft?.selections.starterGrant).toBe("kit");
    expect(result.current.saveState).toBe("saving");
    await waitFor(() => expect(server.update).toHaveBeenCalledTimes(1));
    await act(async () => server.release());
    await waitFor(() => expect(server.update).toHaveBeenCalledTimes(2));
    await act(async () => server.release());
    await waitFor(() => expect(result.current.saveState).toBe("saved"));

    const [first, second] = server.update.mock.calls.map((call) => call[2]);
    expect(first).toEqual({ expectedRevision: 3, idempotencyKey: "key-1", selections: { race: raceRef(0) } });
    expect(second).toEqual({ expectedRevision: 4, idempotencyKey: "key-2", selections: { starterGrant: "kit" } });
    expect(result.current.draft?.revision).toBe(5);
  });

  it("does not save a change that changes nothing", async () => {
    const server = fakeServer(makeDraft({ race: raceRef(1) }));
    const { result } = open(server);
    await waitFor(() => expect(result.current.status).toBe("ready"));
    let saved: boolean | undefined;
    await act(async () => {
      saved = await result.current.apply(race(1), "Ancestry: Dwarf");
    });
    expect(saved).toBe(true);
    expect(server.update).not.toHaveBeenCalled();
    expect(result.current.canUndo).toBe(false);
  });

  it("merges ability edits made close together into one save and one undo step", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const server = fakeServer(makeDraft());
    const { result } = open(server, 500);
    await waitFor(() => expect(result.current.status).toBe("ready"));

    act(() => {
      void result.current.apply(scores({ strength: 14, dexterity: 15 }), "Swap");
    });
    act(() => vi.advanceTimersByTime(300));
    act(() => {
      void result.current.apply(scores({ strength: 13, constitution: 15 }), "Swap");
    });
    expect(result.current.draft?.allocation.scores).toMatchObject({ strength: 13, constitution: 15 });
    act(() => vi.advanceTimersByTime(300));
    expect(server.update).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    await waitFor(() => expect(result.current.saveState).toBe("saved"));
    expect(server.update).toHaveBeenCalledTimes(1);
    expect(server.update.mock.calls[0]![2].allocation).toEqual(scores({ strength: 13, constitution: 15 }).allocation);
    expect(result.current.canUndo).toBe(true);

    act(() => result.current.undo());
    await waitFor(() => expect(server.update).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.saveState).toBe("saved"));
    expect(server.update.mock.calls[1]![2]).toMatchObject({
      expectedRevision: 4,
      allocation: { method: "standard-array", scores: SCORES },
    });
    expect(result.current.canUndo).toBe(false);
    expect(result.current.canRedo).toBe(true);
  });

  it("undoes and redoes with new saves, but a field's first pick cannot be undone", async () => {
    const server = fakeServer(makeDraft());
    const { result } = open(server);
    await waitFor(() => expect(result.current.status).toBe("ready"));

    await act(async () => {
      await result.current.apply(race(0), "Ancestry: Human");
    });
    expect(result.current.canUndo).toBe(false);
    await act(async () => {
      await result.current.apply(race(1), "Ancestry: Dwarf");
    });
    expect(result.current.canUndo).toBe(true);

    act(() => result.current.undo());
    await waitFor(() => expect(server.update).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(result.current.saveState).toBe("saved"));
    expect(server.update.mock.calls[2]![2]).toMatchObject({ expectedRevision: 5, selections: { race: raceRef(0) } });
    expect(result.current.draft?.selections.race?.definitionId).toBe("srd-5.1:race:human");
    expect(result.current.canRedo).toBe(true);

    act(() => result.current.redo());
    await waitFor(() => expect(server.update).toHaveBeenCalledTimes(4));
    await waitFor(() => expect(result.current.saveState).toBe("saved"));
    expect(server.update.mock.calls[3]![2]).toMatchObject({ expectedRevision: 6, selections: { race: raceRef(1) } });
    expect(result.current.canUndo).toBe(true);
    expect(result.current.canRedo).toBe(false);

    // A new change after an undo forgets what could be redone.
    act(() => result.current.undo());
    await waitFor(() => expect(result.current.saveState).toBe("saved"));
    await act(async () => {
      await result.current.apply(race(2), "Ancestry: Elf");
    });
    expect(result.current.canRedo).toBe(false);
  });

  it("reloads and says so when somebody else changed the draft first", async () => {
    const server = fakeServer(makeDraft());
    const { result } = open(server);
    await waitFor(() => expect(result.current.status).toBe("ready"));
    server.set(makeDraft({ race: raceRef(2) }, { revision: 9 }));

    let saved: boolean | undefined;
    await act(async () => {
      saved = await result.current.apply({ selections: { starterGrant: "kit" } }, "Gear: kit");
    });
    expect(saved).toBe(false);
    await waitFor(() => expect(result.current.draft?.revision).toBe(9));
    expect(result.current.saveState).toBe("stale");
    expect(result.current.draft?.selections.race?.definitionId).toBe("srd-5.1:race:elf");
    expect(result.current.draft?.selections.starterGrant).toBeNull();
    expect(server.get).toHaveBeenCalledTimes(2);
    expect(result.current.canUndo).toBe(false);

    // The next change goes on the reloaded revision.
    await act(async () => {
      await result.current.apply({ selections: { starterGrant: "kit" } }, "Gear: kit");
    });
    expect(server.update.mock.calls[1]![2].expectedRevision).toBe(9);
    expect(result.current.saveState).toBe("saved");
  });

  it("says a change was not saved and forgets its undo step when the save fails", async () => {
    const server = fakeServer(makeDraft({ race: raceRef(0) }));
    const { result } = open(server);
    await waitFor(() => expect(result.current.status).toBe("ready"));
    server.update.mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      await result.current.apply(race(1), "Ancestry: Dwarf");
    });
    await waitFor(() => expect(result.current.saveState).toBe("failed"));
    expect(result.current.draft?.selections.race?.definitionId).toBe("srd-5.1:race:human");
    expect(result.current.canUndo).toBe(false);
  });

  it("runs a reroll in line with the saves and flushes a waiting ability edit first", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const server = fakeServer(makeDraft());
    const { result } = open(server, 500);
    await waitFor(() => expect(result.current.status).toBe("ready"));
    act(() => {
      void result.current.apply(scores({ strength: 14, dexterity: 15 }), "Swap");
    });
    const run = vi.fn(async (draft: StudioDraft) => ({ draft: { ...draft, revision: draft.revision + 1 } }));
    let after: StudioDraft | undefined;
    await act(async () => {
      after = await result.current.mutate(run);
    });
    expect(server.update).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ revision: 4 }));
    expect(after?.revision).toBe(5);
    let flushed: StudioDraft | null = null;
    await act(async () => {
      flushed = await result.current.flush();
    });
    expect(flushed!.revision).toBe(5);
  });

  it("reports a draft that cannot be found, and closes when there is no draft", async () => {
    const server = fakeServer(makeDraft());
    server.get.mockRejectedValueOnce(new ApiError(404, "gone"));
    const { result, rerender } = open(server);
    await waitFor(() => expect(result.current.status).toBe("missing"));
    expect(result.current.controller).toBeNull();
    rerender({ id: null });
    expect(result.current.status).toBe("none");
  });

  it("knows what an undo puts back", () => {
    const draft = makeDraft({ race: raceRef(0) });
    expect(changeBefore(draft, race(1))).toEqual({ selections: { race: raceRef(0) } });
    expect(changeBefore(draft, { selections: { starterGrant: "kit" } })).toBeNull();
    expect(changeBefore(draft, scores({}))).toEqual({ allocation: { method: "standard-array", scores: SCORES } });
    const rolled = makeDraft({}, { allocation: { method: "server-roll", scores: SCORES } as never });
    expect(changeBefore(rolled, scores({}))).toBeNull();
  });
});
