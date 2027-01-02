import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entry } from "./studioFixture.testing";
import { CURRENT_PREVIEW_KEY, type StudioCandidate } from "./studioTypes";
import { previewCandidates, usePreview } from "./usePreview";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const kit: StudioCandidate = { key: "gear-kit", change: { selections: { starterGrant: "kit" } } };
const coins: StudioCandidate = { key: "gear-currency", change: { selections: { starterGrant: "currency" } } };
const draft = (revision: number) => ({ id: "draft-1", campaignId: "campaign-1", revision });

function fakePreview() {
  const signals: AbortSignal[] = [];
  const resolvers: Array<() => void> = [];
  const preview = vi.fn(
    (
      _campaignId: string,
      _draftId: string,
      input: { basedOnRevision: number; candidates: StudioCandidate[] },
      options?: { signal?: AbortSignal },
    ) => {
      signals.push(options!.signal!);
      return new Promise((resolve, reject) => {
        options?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        resolvers.push(() =>
          resolve({
            basedOnRevision: input.basedOnRevision,
            current: entry(10 + input.basedOnRevision),
            candidates: input.candidates.map((candidate, index) => ({ key: candidate.key, ...entry(20 + index) })),
          }),
        );
      });
    },
  );
  return { api: { preview } as never, preview, signals, answer: (index: number) => resolvers[index]!() };
}

describe("usePreview", () => {
  it("asks once, 250ms after things settle, for the draft and every candidate, keyed", async () => {
    const server = fakePreview();
    const { result, rerender } = renderHook(({ candidates }) => usePreview(server.api, draft(3), candidates), {
      initialProps: { candidates: [kit] },
    });
    act(() => vi.advanceTimersByTime(200));
    rerender({ candidates: [kit, coins] });
    act(() => vi.advanceTimersByTime(200));
    expect(server.preview).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(60));
    expect(server.preview).toHaveBeenCalledTimes(1);
    expect(server.preview.mock.calls[0]!.slice(0, 3)).toEqual([
      "campaign-1",
      "draft-1",
      { basedOnRevision: 3, candidates: [kit, coins] },
    ]);
    expect(result.current.size).toBe(0);
    await act(async () => server.answer(0));
    expect(result.current.get(CURRENT_PREVIEW_KEY)?.derived?.maxHp).toBe(13);
    expect(result.current.get("gear-kit")?.derived?.maxHp).toBe(20);
    expect(result.current.get("gear-currency")?.derived?.maxHp).toBe(21);
  });

  it("aborts the question before when a newer one replaces it, and keeps the last answer meanwhile", async () => {
    const server = fakePreview();
    const { result, rerender } = renderHook(({ revision }) => usePreview(server.api, draft(revision), [kit]), {
      initialProps: { revision: 3 },
    });
    act(() => vi.advanceTimersByTime(250));
    await act(async () => server.answer(0));
    rerender({ revision: 4 });
    act(() => vi.advanceTimersByTime(250));
    expect(server.preview).toHaveBeenCalledTimes(2);
    rerender({ revision: 5 });
    expect(server.signals[1]!.aborted).toBe(true);
    // The aborted answer never lands; the old one stays until the new one does.
    await act(async () => server.answer(1));
    expect(result.current.get(CURRENT_PREVIEW_KEY)?.derived?.maxHp).toBe(13);
    act(() => vi.advanceTimersByTime(250));
    await act(async () => server.answer(2));
    expect(result.current.get(CURRENT_PREVIEW_KEY)?.derived?.maxHp).toBe(15);
  });

  it("keeps what is shown when a question fails, and asks nothing without a draft", async () => {
    const preview = vi.fn().mockRejectedValue(new Error("offline"));
    const { result, rerender } = renderHook(
      ({ open }) => usePreview({ preview } as never, open ? draft(1) : null, []),
      {
        initialProps: { open: false },
      },
    );
    act(() => vi.advanceTimersByTime(1000));
    expect(preview).not.toHaveBeenCalled();
    rerender({ open: true });
    await act(async () => vi.advanceTimersByTime(250));
    expect(preview).toHaveBeenCalledTimes(1);
    expect(result.current.size).toBe(0);
  });

  it("sends at most 24 distinct candidates and never the key kept for the draft itself", () => {
    const many = Array.from({ length: 30 }, (_, index) => ({ ...kit, key: `k-${index}` }));
    expect(previewCandidates([{ ...kit, key: CURRENT_PREVIEW_KEY }, kit, kit, ...many]).map((c) => c.key)).toEqual([
      "gear-kit",
      ...many.slice(0, 23).map((c) => c.key),
    ]);
  });
});
