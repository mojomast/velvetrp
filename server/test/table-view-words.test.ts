import { expect, it } from "vitest";
import { placeLook } from "../src/repo/worldState/placeLook.js";
import { fightIdeasFor, ideasFor } from "../src/repo/worldState/tableIdeas.js";
import { shortAbout } from "../src/repo/worldState/tableView.js";
import { describedChanges, turnRoll } from "../src/routes/rpg/v1/turnChanges.js";

it("reads a picture from a place's own words, the name first", () => {
  expect(placeLook("Rolling Furnace", "A hall of iron.")).toBe("works");
  expect(placeLook("Drowned Gallery", "Beside the river.")).toBe("underground");
  expect(placeLook("Sweetwater Head", "Where the cistern is filled.")).toBe("water");
  expect(placeLook("Concord Hall", "")).toBe("indoors");
  expect(placeLook("Passage of Arms", "A busy square.")).toBe("town");
  // Tunnels below a town do not put its streets underground, and "road-worn" is no road.
  expect(
    placeLook("Slake-Head", "The busiest crossing, over a subsidence dish where the first galleries were. Road-worn."),
  ).toBe("town");
  expect(placeLook("The Deep", "Old galleries, dark and close.")).toBe("underground");
});

it("cuts what is known of somebody to one short clause", () => {
  expect(shortAbout("Tends the crossing. Hates rain.")).toBe("Tends the crossing");
  expect(shortAbout("")).toBeNull();
  expect(
    shortAbout("A weathered ferrywoman of the north bank, who has seen more winters than anyone cares to count aloud."),
  ).toBe("A weathered ferrywoman of the north bank");
});

it("never offers the same three first moves twice in a row when others fit", () => {
  const moment = {
    officer: null,
    held: false,
    people: [{ name: "Jory Rill", asleep: false, captive: false }],
    companion: "Orra Staple",
    aim: "Find the bell.",
    clue: "The rope was cut",
    ways: ["The Steps"],
  };
  const labels = (turns: number) =>
    ideasFor({ ...moment, turns })
      .map(({ label }) => label)
      .sort()
      .join();
  for (let turns = 0; turns < 12; turns += 1) expect(labels(turns)).not.toBe(labels(turns + 1));
  expect(ideasFor({ ...moment, turns: 0 })[0]).toEqual({
    label: "Talk to Jory",
    text: "I ask Jory Rill what happened here.",
  });
  expect(ideasFor({ ...moment, turns: 3, officer: "Constable" })[0]!.label).toBe("Answer Constable");
  const fight = { enemies: [{ name: "Rennick Voss", down: false, armed: true }], goal: null, badlyHurt: false };
  expect(fightIdeasFor({ ...fight, round: 1 })).toHaveLength(3);
  expect(fightIdeasFor({ ...fight, round: 1 })).not.toEqual(fightIdeasFor({ ...fight, round: 2 }));
});

it("gives a quiet first turn three ways in, naming the place", () => {
  const quiet = {
    turns: 0,
    officer: null,
    held: false,
    people: [],
    companion: null,
    aim: null,
    clue: null,
    ways: [],
  };
  expect(ideasFor({ ...quiet, place: "Slake-Head" })).toEqual([
    { label: "Look around", text: "I take a careful look around Slake-Head. What stands out?" },
    { label: "Find a lead", text: "I look for a sign of where to go next." },
    { label: "Listen", text: "I keep still and listen. What can I hear?" },
  ]);
  expect(ideasFor(quiet)[0]!.text).toBe("I take a careful look around. What stands out?");
  // Somebody here comes first, and three stay three.
  const ideas = ideasFor({ ...quiet, people: [{ name: "Jory Rill", asleep: false, captive: false }] });
  expect(ideas.map(({ label }) => label)).toEqual(["Talk to Jory", "Look around", "Find a lead"]);
  for (let turns = 0; turns < 6; turns += 1)
    expect(ideasFor({ ...quiet, turns, aim: "Find the bell.", ways: ["The Steps"] })).toHaveLength(3);
});

it("says a recorded fact as its sentence, and keeps a kind beside each line", () => {
  expect(
    describedChanges([
      {
        kind: "attempt",
        effects: [
          "Slake-Head: bell state - The bell hangs silent over the dish.",
          "1 minutes pass",
          "Jory: mood - sour",
        ],
        lineKinds: ["world", "time", "person"],
      },
    ]),
  ).toEqual({
    changes: ["The bell hangs silent over the dish.", "1 minute passes", "Jory: mood - sour"],
    changeKinds: ["world", "time", "person"],
  });
  expect(turnRoll([{ kind: "check", ability: "wisdom", skill: null, total: 9, dc: 15, outcome: "failure" }])).toEqual({
    skill: "Wisdom",
    total: 9,
    needed: 15,
    outcome: "failure",
  });
});
