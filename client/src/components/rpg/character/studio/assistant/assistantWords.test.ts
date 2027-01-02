import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CARD_WORDS, GUIDE_WORDS, SUGGESTED_QUESTIONS, lettersLeft, waitWords } from "./assistantWords";

/** Words a player should never meet in the guide. Hit points are spelled out; DC and HP never stand alone. */
const JARGON =
  /\b(server|revision|proposals?|payload|model|tokens?|DC|HP|idempoten\w*|draft|request|response|schema|endpoint|API|status|error|rate.?limit|stale|diff|provider|prompt)\b/i;

const all = (): string[] => [
  ...SUGGESTED_QUESTIONS,
  ...Object.values(GUIDE_WORDS as Record<string, unknown>).filter(
    (value): value is string => typeof value === "string",
  ),
  GUIDE_WORDS.leftOut(1),
  GUIDE_WORDS.leftOut(3),
  GUIDE_WORDS.resting(waitWords(30)),
  ...Object.values(CARD_WORDS),
  ...[null, 3, 42, 59, 60, 61, 3599, 7200, 90000].map(waitWords),
  ...[700, 799, 800].map((length) => lettersLeft(length, 800) ?? ""),
];

describe("guide words", () => {
  it("are plain, friendly and free of system words", () => {
    for (const words of all()) {
      expect(words, words).not.toMatch(JARGON);
      expect(words, words).not.toMatch(/!{2,}|\bplease wait\b/i);
    }
  });

  it("offer four to six questions a new player would ask", () => {
    expect(SUGGESTED_QUESTIONS.length).toBeGreaterThanOrEqual(4);
    expect(SUGGESTED_QUESTIONS.length).toBeLessThanOrEqual(6);
    for (const question of SUGGESTED_QUESTIONS) expect(question.length).toBeLessThanOrEqual(60);
  });

  it("say when to try again in human terms", () => {
    expect(waitWords(null)).toBe("in a minute or so");
    expect(waitWords(3)).toBe("in about 5 seconds");
    expect(waitWords(42)).toBe("in about 45 seconds");
    expect(waitWords(58)).toBe("in about a minute");
    expect(waitWords(61)).toBe("in about 2 minutes");
    expect(waitWords(3600)).toBe("in about an hour");
    expect(waitWords(7200)).toBe("in about 2 hours");
    expect(waitWords(90000)).toBe("tomorrow");
  });

  it("show what's left only near the limit", () => {
    expect(lettersLeft(100, 800)).toBeNull();
    expect(lettersLeft(799, 800)).toBe("1 character left");
    expect(lettersLeft(800, 800)).toBe("That's as long as a question can be.");
  });

  it("are the only words the guide's components say", () => {
    const here = path.dirname(new URL(import.meta.url).pathname);
    for (const file of ["AssistantPanel.tsx", "ProposalCard.tsx", "DiffTable.tsx"]) {
      const source = readFileSync(path.join(here, file), "utf8");
      // JSX text between tags, other than expressions, would be words that skipped this file.
      const loose = [...source.matchAll(/(?<![=-])>\s*([A-Za-z][^<>{}=;]*?)\s*</g)].map(([, text]) => text!.trim());
      expect(loose, file).toEqual([]);
    }
  });
});
