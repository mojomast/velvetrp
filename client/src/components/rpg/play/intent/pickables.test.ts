import { describe, expect, it } from "vitest";
import { WREN, YARD, YARD_FIGHT } from "../../../../dev/intentFixtureData";
import {
  choicesFor,
  intentOptions,
  knownLine,
  personTarget,
  pickIndex,
  resolveTarget,
  rowActs,
  splitByNames,
  spokenName,
  staleReason,
  storyNames,
} from "./pickables";
import { joinSentences, pieceSentence, type FilledPiece, type Sentence } from "./sentence";

const index = pickIndex({ sheet: WREN, view: YARD });
const fight = pickIndex({ sheet: WREN, view: YARD_FIGHT });
const nobody = pickIndex({ sheet: null, view: null });
const piece = (key: string): FilledPiece => index.own.find((item) => item.entry?.reference.key.includes(key))!;
const voss = personTarget("Rennick Voss", index);
const labels = (...args: Parameters<typeof choicesFor>) => choicesFor(...args).map(({ label }) => label);
const line = (...parts: (Sentence | string)[]) => knownLine(joinSentences(...parts), index)?.text;

describe("lists", () => {
  it("offer people and places, or what is one's own, by the letters typed", () => {
    expect(labels(index, "@")).toEqual(["Carters at the rope", "Rennick Voss", "Orra Staple", "Rolling Furnace"]);
    expect(labels(fight, "@")[0]).toBe("Rennick Voss");
    expect(labels(index, "@", "vo")).toEqual(["Rennick Voss"]);
    expect(labels(index, "/", "sho")).toEqual(["Shortsword", "Shortbow"]);
    expect(labels(index, "/", "zzz")).toEqual([]);
    expect(labels(index, "foe")).toEqual(["Rennick Voss", "Carters at the rope", "Orra Staple"]);
    expect(labels(index, "friend")[0]).toBe("Orra Staple");
    expect(labels(index, "weapon")).toEqual(["Shortsword", "Shortbow"]);
  });
  it("say names as people do", () => {
    expect(spokenName("Rope, Hempen (50 feet)")).toBe("Hempen Rope");
    expect(spokenName("Shortsword")).toBe("Shortsword");
  });
});

describe("intents", () => {
  it("follow what the server allows, and who somebody is", () => {
    const ids = (target: Parameters<typeof resolveTarget>[0]) =>
      intentOptions(resolveTarget(target, index)).map(({ id }) => id);
    expect(ids(WREN.weapons[1]!)).toEqual(["give", "drop", "mention"]);
    expect(ids(voss)[0]).toBe("attack");
    expect(ids(personTarget("Orra Staple", index))).not.toContain("attack");
    expect(ids(personTarget("Mara", index))).toEqual(["ask-about", "mention"]);
    expect(personTarget("Mara", index).entry).toBeNull();
  });
  it("make the row by what is possible now", () => {
    expect(rowActs(fight)[0]).toBe("attack");
    expect(rowActs(index)).toContain("magic");
    expect(rowActs(pickIndex({ sheet: { ...WREN, magic: null }, view: { ...YARD, here: [] } }))).toEqual([
      "talk",
      "search",
      "use",
      "sneak",
      "help",
    ]);
    expect(rowActs(nobody)).toEqual([]);
  });
});

describe("what is known before sending", () => {
  it("says the numbers of the sheet and names the target the piece points at", () => {
    expect(line("I hit ", pieceSentence(voss), " with ", pieceSentence(piece("sword")))).toBe(
      "Shortsword +6 against Rennick Voss, reaches 5 feet.",
    );
    expect(line("With ", pieceSentence(piece("acrobatics")))).toBe("Acrobatics +6.");
    expect(line("Nothing here")).toBeUndefined();
  });
  it("leaves the target out where the words name somebody else", () => {
    expect(line("I hit Orra, not ", pieceSentence(voss), " with ", pieceSentence(piece("sword")))).toBe(
      "Shortsword +6, reaches 5 feet.",
    );
  });
  it("says why it will not work", () => {
    expect(line(pieceSentence(piece("bow")))).toBe("Shortbow: You have nothing left to shoot with it.");
    expect(line(pieceSentence(piece("sleep")))).toContain("no spell slot left");
  });
  it("calls a piece stale only when what was read says so", () => {
    const empty = pickIndex({ sheet: { ...WREN, weapons: [] }, view: { ...YARD, here: [] } });
    expect(staleReason(piece("sword"), empty)).toBe("Shortsword is no longer with you.");
    expect(staleReason(voss, empty)).toBe("Rennick Voss is no longer here.");
    expect(staleReason(piece("sword"), nobody)).toBeNull();
    expect(staleReason(voss, nobody)).toBeNull();
    expect(staleReason(voss, index)).toBeNull();
  });
});

describe("names in the story", () => {
  const found = (text: string, names = storyNames(index)) =>
    splitByNames(text, names).flatMap((part) => (typeof part === "string" ? [] : [`${part.said}=${part.target.name}`]));
  it("are found whole, the longest first, and spells only with their capital", () => {
    expect(found("Rennick Voss's hilt. Rennick swears; Rennicks do.")).toEqual([
      "Rennick Voss=Rennick Voss",
      "Rennick=Rennick Voss",
    ]);
    expect(found("The shortsword meets a shield. Shield")).toEqual(["shortsword=Shortsword", "Shield=Shield"]);
    expect(found("the carters wait")).toEqual([]);
    expect(splitByNames("a b", [])).toEqual(["a b"]);
  });
  it("keep somebody who has left", () => {
    const kept = new Map();
    storyNames(index, kept);
    expect(
      found("Rennick Voss", storyNames(pickIndex({ sheet: WREN, view: { ...YARD, here: [] } }), kept)),
    ).toHaveLength(1);
  });
});
