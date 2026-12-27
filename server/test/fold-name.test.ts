import { describe, expect, it } from "vitest";
import { parseFreeformTravelDestination } from "../src/repo/freeform/freeformTravelRepo.js";
describe("names", () => {
  it("match with or without accents and curly apostrophes", () => {
    const same = (a: string, b: string) => {
      const [left, right] = [a, b].map((name) => parseFreeformTravelDestination(`I go to ${name}`));
      expect(left).toMatchObject({ ok: true });
      expect((left as { normalized: string }).normalized).toBe((right as { normalized: string }).normalized);
    };
    same("Café Lune", "Cafe Lune");
    same("Witch\u2019s Hollow", "Witch's Hollow");
  });
});
