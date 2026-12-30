import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useActiveCombat, type ActiveCombatApi } from "./useActiveCombat";

describe("useActiveCombat", () => {
  it("keeps the fight through one failed read and clears it when the fight ends", async () => {
    const active = { encounters: [{ sessionId: "room", status: "active", combatId: "fight" }] };
    const listEncounters = vi
      .fn()
      .mockResolvedValueOnce(active)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({ encounters: [] });
    const api = {
      listEncounters,
      getCombat: vi.fn().mockResolvedValue({ revision: 1 }),
    } as unknown as ActiveCombatApi;
    const { result, rerender } = renderHook(({ key }) => useActiveCombat("campaign", "room", api, key), {
      initialProps: { key: 0 },
    });
    await waitFor(() => expect(result.current?.combatId).toBe("fight"));
    rerender({ key: 1 });
    await waitFor(() => expect(listEncounters).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(result.current?.combatId).toBe("fight");
    rerender({ key: 2 });
    await waitFor(() => expect(result.current).toBeNull());
  });
});
