import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TableView } from "@velvet/contracts";
import { IntentHarness } from "./intent/testing";
import { TableComposer } from "./TableComposer";
import { TablePanel, type TablePanelProps } from "./TablePanel";

const view: TableView = {
  scene: { place: "Rolling Furnace", description: null, look: "works" },
  time: null,
  here: [
    { name: "Rennick Voss", about: null, attitude: "hostile", afraid: false, state: ["on the ground"] },
    { name: "Orra", about: null, attitude: "friendly", afraid: false, state: [] },
  ],
  followers: [{ name: "Orra", feeling: "close to leaving", principles: ["Will not rob the poor"] }],
  party: [
    {
      actorId: "brannoch",
      name: "Brannoch Oake",
      you: true,
      playedBy: "Sam",
      place: "Rolling Furnace",
      health: { current: 15, max: 28 },
      conditions: [],
      acting: false,
      companion: null,
    },
    {
      actorId: "tessel",
      name: "Tessel Venn",
      you: false,
      playedBy: "Kim",
      place: "Slake-Head",
      health: { current: 9, max: 9 },
      conditions: ["poisoned"],
      acting: false,
      companion: null,
    },
  ],
  aims: [{ title: "Free the crews", steps: [{ text: "Win the carriers", done: true }] }],
  clocks: [{ name: "The flood rises", filled: 2, segments: 4 }],
  wanted: [{ around: "Slake-Head", fine: 25, crimes: "violence", currency: "gold" }],
  fight: {
    round: 4,
    turnOf: "Brannoch Oake",
    yourTurn: true,
    goal: { text: "Bring Voss down alive", progress: "2 of 3 done", done: 2, of: 3 },
  },
  ideas: [],
  at: "2030-01-01T00:00:00.000Z",
};

const panel = (props: Partial<TablePanelProps> = {}) => (
  <TablePanel view={view} character={null} onMap={vi.fn()} onHelp={vi.fn()} {...props} />
);
const region = (name: string) => screen.getByRole("region", { name });

describe("TablePanel", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("puts the fight first and tells people, party and progress in plain words", () => {
    render(panel());
    expect(screen.getAllByRole("region").map((element) => element.getAttribute("aria-label"))).toEqual([
      "The fight",
      "Here now",
      "Your party",
      "Travelling with you",
      "Your aims",
      "Something is coming",
      "Wanted",
      "About this place",
    ]);
    expect(region("The fight").textContent).toContain("2 of 3 done, round 4");
    expect(within(region("Here now")).getByText("Hostile, on the ground")).toBeTruthy();
    // A follower is named once, under their own heading.
    expect(within(region("Here now")).queryByText("Orra")).toBeNull();
    expect(within(region("Travelling with you")).getByText("Close to leaving")).toBeTruthy();
    expect(screen.getByRole("meter", { name: "Brannoch Oake: health" }).getAttribute("aria-valuetext")).toBe(
      "Health 15 of 28",
    );
    expect(region("Your aims").textContent).toContain("Done: Win the carriers");
    expect(region("Wanted").textContent).toContain("The fine is 25 gold.");
  });

  it("groups a split party by place and says who else is writing, only when others play", () => {
    const together = {
      ...view,
      party: view.party.map((member) => (member.you ? member : { ...member, typing: true })),
    };
    render(panel({ view: together }));
    const party = region("Your party");
    expect(within(party).getByRole("group", { name: "With you at Rolling Furnace" }).textContent).toContain(
      "Brannoch Oake",
    );
    const away = within(party).getByRole("group", { name: "Elsewhere: Slake-Head" });
    expect(away.textContent).toContain("Tessel Venn");
    expect(away.textContent).toContain("Writing…");
    cleanup();

    // Nobody else plays: the list is as it always was.
    const alone = {
      ...together,
      party: together.party.map((member) => ({ ...member, playedBy: member.you ? "Sam" : null })),
    };
    render(panel({ view: alone }));
    expect(within(region("Your party")).queryByRole("group")).toBeNull();
    expect(within(region("Your party")).queryByText("Writing…")).toBeNull();
  });

  it("tells a player's own second hero from somebody else's by the heroes they play, not by name", () => {
    // Kim plays Tessel under the same name as the viewer; the viewer's own second hero shows another name.
    const namesake = {
      ...view,
      party: [
        ...view.party.map((member) => (member.you ? member : { ...member, playedBy: "Sam" })),
        { ...view.party[1]!, actorId: "oddo", name: "Oddo", playedBy: "Sammy", place: "Rolling Furnace" },
      ],
    };
    render(panel({ view: namesake, mine: new Set(["brannoch", "oddo"]) }));
    const party = region("Your party");
    expect(within(party).getByRole("group", { name: "Elsewhere: Slake-Head" }).textContent).toContain("Played by Sam");
    const mineHere = within(party).getByRole("group", { name: "With you at Rolling Furnace" });
    expect(mineHere.textContent).toContain("Oddo");
    expect(mineHere.textContent).not.toContain("Played by");
  });

  it("names whose turn it is in a fight without a goal", () => {
    render(panel({ view: { ...view, fight: { round: 2, turnOf: "Rennick Voss", yourTurn: false, goal: null } } }));
    expect(region("The fight").textContent).toBe("Rennick Voss’s turnRound 2");
  });

  it("leaves out every part that has nothing to say", () => {
    const bare = { ...view, here: [], followers: [], party: [], aims: [], clocks: [], wanted: [], fight: null };
    render(panel({ view: bare }));
    expect(screen.getAllByRole("region").map((element) => element.getAttribute("aria-label"))).toEqual([
      "About this place",
    ]);
  });

  it("offers no button for a person until there is somewhere to put them, but still says where a hero is", () => {
    render(panel());
    expect(within(region("Here now")).queryByRole("button")).toBeNull();
    fireEvent.click(within(region("Your party")).getByRole("button", { name: /Tessel Venn/ }));
    expect(within(region("Your party")).getByRole("status").textContent).toBe("Tessel Venn is at Slake-Head.");
  });

  it("opens the same intents for a pressed person, and lets a sheet close before anything is written", () => {
    const onPicked = vi.fn();
    render(
      <IntentHarness view={view} actorId="brannoch">
        {panel({ onPicked })}
        <TableComposer
          heroes={[{ actorId: "brannoch", name: "Brannoch Oake" }]}
          heroId="brannoch"
          onHero={vi.fn()}
          onSend={vi.fn()}
          blocked={null}
          inputRef={createRef<HTMLElement>()}
        />
      </IntentHarness>,
    );
    fireEvent.click(within(region("Here now")).getByRole("button", { name: /Rennick Voss/ }));
    expect(onPicked).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("menuitem", { name: "Talk to them" }));
    expect(onPicked).toHaveBeenCalledOnce();
    expect(screen.getByRole("textbox", { name: "What do you do?" }).textContent).toMatch(/Rennick Voss: ""$/u);
    expect(within(region("Your party")).queryByRole("button", { name: /Brannoch/ })).toBeNull();
    sessionStorage.clear();
  });

  it("shows people as text to somebody who only watches", () => {
    render(panel());
    expect(screen.queryByRole("button", { name: /Rennick Voss/ })).toBeNull();
  });

  it("marks an arrival and a change of feeling once, and nobody on the first look or in a new place", () => {
    vi.useFakeTimers();
    const rendered = render(panel());
    expect(screen.queryByText("Just arrived")).toBeNull();
    const next: TableView = {
      ...view,
      here: [
        { ...view.here[0]!, attitude: "distrustful" },
        { name: "Carter", about: "Pulls a rope", attitude: "neutral", afraid: false, state: [] },
      ],
    };
    rendered.rerender(panel({ view: next }));
    expect(screen.getByText("Just arrived")).toBeTruthy();
    expect(screen.getByText("Changed")).toBeTruthy();
    expect(screen.getByText("Pulls a rope")).toBeTruthy();
    act(() => vi.advanceTimersByTime(8_000));
    expect(screen.queryByText("Just arrived")).toBeNull();
    rendered.rerender(panel({ view: { ...view, scene: { place: "Yard", description: null, look: "town" } } }));
    expect(screen.queryByText("Just arrived")).toBeNull();
    expect(screen.queryByText("Changed")).toBeNull();
  });

  it("reads the character only when unfolded, and adds what is pressed to the message", async () => {
    const entry = { resourceId: "slot-1", label: "Level 1 spell slots", current: 1, capacity: 2 };
    const getSheet = vi.fn().mockResolvedValue({
      identity: { actorId: "brannoch", name: "Brannoch Oake" },
      race: { reference: {}, label: "Human" },
      background: { reference: {}, label: "Guide" },
      classes: [],
      attributes: [],
      proficiencies: [],
      choices: [],
      derived: {
        maxHp: 28,
        defenses: {},
        initiative: 0,
        speed: 30,
        carryingLimit: 1,
        spellAttack: 0,
        saveDc: 10,
        explanations: [],
      },
      progression: { level: 1 },
      resources: [entry],
      inventory: { capacity: 1, items: [] },
      knownPowers: [],
      activeEffects: [],
    });
    const onReference = vi.fn();
    const onOpenSheet = vi.fn();
    render(
      panel({
        character: {
          actorId: "brannoch",
          getSheet,
          refreshKey: 0,
          selectedKeys: new Set(),
          onReference,
          canReference: true,
          onOpenSheet,
        },
      }),
    );
    expect(getSheet).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Open character sheet" }));
    expect(onOpenSheet).toHaveBeenCalledOnce();
    const fold = screen.getByText("Your character").closest("details")!;
    fold.open = true;
    fireEvent(fold, new Event("toggle"));
    const slots = await screen.findByRole("button", { name: "Reference Level 1 spell slots" });
    fireEvent.click(slots);
    expect(onReference).toHaveBeenCalledWith(expect.objectContaining({ label: "Level 1 spell slots", value: "1 / 2" }));
  });
});
