import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TableView } from "@velvet/contracts";
import { useTableView, type TableViewApi } from "./useTableView";

const view = (place: string, at = "2030-01-01T00:00:00.000Z"): TableView => ({
  scene: { place, description: null, look: "town" },
  time: null,
  here: [],
  followers: [],
  party: [],
  aims: [],
  clocks: [],
  wanted: [],
  fight: null,
  ideas: [],
  at,
});

function deferred() {
  const calls: { resolve: (value: TableView) => void; reject: (reason: unknown) => void }[] = [];
  const read = vi.fn<TableViewApi["getTableView"]>(
    () => new Promise((resolve, reject) => calls.push({ resolve, reject })),
  );
  return { calls, read };
}

describe("useTableView", () => {
  afterEach(cleanup);

  it("has one read under way at a time and follows it with the refresh asked for meanwhile", async () => {
    const { calls, read } = deferred();
    const hook = renderHook(({ key }) => useTableView("c", "s", "a", read, key), { initialProps: { key: "1" } });
    hook.rerender({ key: "2" });
    hook.rerender({ key: "3" });
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => calls[0]!.resolve(view("Yard")));
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => calls[1]!.resolve(view("Gate")));
    expect(hook.result.current?.scene?.place).toBe("Gate");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("keeps the last answer on a failure, and the same one when only the time of reading moved", async () => {
    const { calls, read } = deferred();
    const hook = renderHook(({ key }) => useTableView("c", "s", "a", read, key), { initialProps: { key: "1" } });
    await act(async () => calls[0]!.resolve(view("Yard")));
    const first = hook.result.current;
    hook.rerender({ key: "2" });
    await act(async () => calls[1]!.reject(new Error("down")));
    expect(hook.result.current).toBe(first);
    hook.rerender({ key: "3" });
    await act(async () => calls[2]!.resolve(view("Yard", "2030-01-01T00:00:03.000Z")));
    expect(hook.result.current).toBe(first);
  });

  it("never shows one hero another hero's view", async () => {
    const { calls, read } = deferred();
    const hook = renderHook(({ actor }) => useTableView("c", "s", actor, read, "1"), {
      initialProps: { actor: "a" },
    });
    await act(async () => calls[0]!.resolve(view("Yard")));
    hook.rerender({ actor: "b" });
    expect(hook.result.current).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  });
});
