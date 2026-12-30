import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { callName, PLAYER_WORDS, tableStatus } from "./playWords";

it("has words for messages the controller really gives", () => {
  const here = path.dirname(new URL(import.meta.url).pathname);
  const sources = ["CampaignPlayPage.tsx", "ConfirmationBanner.tsx"].map((file) =>
    readFileSync(path.join(here, file), "utf8"),
  );
  for (const message of Object.keys(PLAYER_WORDS)) expect(sources.join("\n"), message).toContain(message);
  // The blocked send must still say that nothing was sent.
  for (const words of Object.values(PLAYER_WORDS))
    expect(words).not.toMatch(/authoritative|reconcil|declaration|commit|receipt|mechanic|session|!/i);
});

it("says whose turn it is and what the others do", () => {
  const base = {
    watching: false,
    phase: "idle" as const,
    preparing: false,
    blocked: false,
    hero: "Brannoch Oake",
    fight: null,
    acting: [],
    acted: [],
  };
  const words = (over: object) =>
    Object.values(tableStatus({ ...base, ...over }))
      .join(" ")
      .trim();
  expect(words({ acted: ["Wren Tallow", "Tessel Venn"] })).toBe("Your turn, Brannoch. Wren and Tessel have acted.");
  expect(words({ acting: ["Wren Tallow"], acted: ["Tessel Venn"] })).toBe("Your turn, Brannoch. Wren is acting now.");
  expect(words({ fight: { turnOf: "Rennick Voss", yourTurn: false } })).toBe("It is Rennick Voss's turn.");
  expect(words({ phase: "ambiguous" })).toBe("Check your last action first.");
  expect(callName("Keeper Maren")).toBe("Keeper Maren");
});
