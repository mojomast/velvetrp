import { describe, expect, it } from "vitest";
import { member, mira, tableOf } from "./testView";
import {
  actedWords,
  ownHeroesFrom,
  partyByPlace,
  playedByOther,
  playingTogether,
  turnPlaceTag,
  viewerPlace,
  writingWords,
} from "./togetherWords";

describe("playing together words", () => {
  it("counts only a hero another person plays", () => {
    expect(playingTogether(null)).toBe(false);
    expect(playingTogether(tableOf())).toBe(false);
    expect(playingTogether(tableOf([member({ actorId: "bren", name: "Bren" })]))).toBe(false);
    // The viewer's second hero is still the viewer's.
    expect(playingTogether(tableOf([member({ actorId: "bren", name: "Bren", playedBy: "Sam" })]))).toBe(false);
    expect(playingTogether(tableOf([mira()]))).toBe(true);
  });

  it("knows a player's own heroes by their ids, not by the name they play under", () => {
    const mine = ownHeroesFrom(["wren", "bren"]);
    // Another person who happens to share the viewer's name still plays with them.
    const namesake = member({ actorId: "ash", name: "Ash", playedBy: "Sam" });
    expect(playingTogether(tableOf([namesake]), mine)).toBe(true);
    expect(playedByOther(namesake, tableOf([namesake]), mine)).toBe(true);
    // The viewer's other hero is theirs, whatever name it shows.
    const second = member({ actorId: "bren", name: "Bren", playedBy: "Samuel" });
    expect(playingTogether(tableOf([second]), mine)).toBe(false);
    expect(writingWords(tableOf([{ ...second, typing: true }]), mine)).toBeNull();
    // The hero they play now, and one nobody plays, are never somebody else's.
    const view = tableOf([member({ actorId: "free", name: "Free" })]);
    expect(view.party.some((entry) => playedByOther(entry, view, ownHeroesFrom([])))).toBe(false);
    expect(ownHeroesFrom(null)).toBeNull();
  });

  it("names who else is writing, never the viewer and never a hero who is already acting", () => {
    expect(writingWords(tableOf([mira()]))).toBeNull();
    expect(writingWords(tableOf([mira({ typing: true })]))).toBe("Mira is writing…");
    expect(writingWords(tableOf([mira({ typing: true, acting: true })]))).toBeNull();
    const two = tableOf([
      mira({ typing: true }),
      member({ actorId: "bren", name: "Bren", playedBy: "Lu", typing: true }),
    ]);
    expect(writingWords(two)).toBe("Mira and Bren are writing…");
    const three = tableOf([
      mira({ typing: true }),
      member({ actorId: "bren", name: "Bren", playedBy: "Lu", typing: true }),
      member({ actorId: "ash", name: "Ash", playedBy: "Jo", typing: true }),
    ]);
    expect(writingWords(three)).toBe("Mira, Bren and Ash are writing…");
  });

  it("says whose hero acted", () => {
    expect(actedWords(mira())).toBe("Kim’s hero Mira acted");
  });

  it("groups the party by place only when it is split and others play", () => {
    expect(partyByPlace(tableOf([mira()]))).toBeNull();
    // Split, but nobody else plays: the list stays as it was.
    expect(partyByPlace(tableOf([member({ actorId: "bren", name: "Bren", place: "Old Mill" })]))).toBeNull();
    const groups = partyByPlace(
      tableOf([
        mira({ place: "Old Mill" }),
        member({ actorId: "bren", name: "Bren", place: null }),
        member({ actorId: "ash", name: "Ash", place: "Old Mill" }),
      ]),
    );
    expect(groups?.map((group) => [group.label, group.members.map((entry) => entry.name)])).toEqual([
      ["With you at Harbor Docks", ["Wren Tallow", "Bren"]],
      ["Elsewhere: Old Mill", ["Mira Vale", "Ash"]],
    ]);
  });

  it("tags a turn only when it was told somewhere else", () => {
    expect(viewerPlace(tableOf())).toBe("Harbor Docks");
    expect(turnPlaceTag("Old Mill", "Harbor Docks")).toBe("Old Mill");
    expect(turnPlaceTag("Harbor Docks", "Harbor Docks")).toBeNull();
    expect(turnPlaceTag(undefined, "Harbor Docks")).toBeNull();
    expect(turnPlaceTag("Old Mill", null)).toBeNull();
  });
});
