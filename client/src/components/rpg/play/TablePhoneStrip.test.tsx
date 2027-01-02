import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TableView } from "@velvet/contracts";
import { TablePhoneStrip } from "./TablePhoneStrip";

const view: TableView = {
  scene: { place: "Yard", description: null, look: "works" },
  time: null,
  here: [{ name: "Rennick Voss", about: null, attitude: "hostile", afraid: false, state: [] }],
  followers: [],
  party: [
    {
      actorId: "brannoch",
      name: "Brannoch Oake",
      you: true,
      playedBy: "Sam",
      place: "Yard",
      health: { current: 15, max: 28 },
      conditions: [],
      acting: false,
      companion: null,
    },
  ],
  aims: [],
  clocks: [],
  wanted: [{ around: "Slake-Head", fine: 25, crimes: "violence" }],
  fight: {
    round: 1,
    turnOf: null,
    yourTurn: false,
    goal: { text: "Bring Voss down", progress: "2 of 3 done", done: 2, of: 3 },
  },
  ideas: [],
  at: "2030-01-01T00:00:00.000Z",
};

const pills = () =>
  within(screen.getByRole("list", { name: "Right now" }))
    .getAllByRole("button")
    .map((button) => button.textContent);
const show = () => render(<TablePhoneStrip view={view} panel={() => <p>The whole panel</p>} />);

describe("TablePhoneStrip", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows the most pressing things first", () => {
    show();
    expect(pills()).toEqual([
      "Bring Voss down: 2 of 3",
      "RRennick, hostile",
      "BYour health 15 of 28",
      "Wanted",
      "Around you",
    ]);
  });

  it("opens the panel as a sheet, and Escape closes it and returns to the pill", () => {
    const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
    show();
    const pill = screen.getByRole("button", { name: /Rennick/ });
    fireEvent.click(pill);
    const sheet = screen.getByRole("dialog", { name: "Around you" });
    expect(within(sheet).getByText("The whole panel")).toBeTruthy();
    fireEvent(sheet, new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(pill);
    expect(back).toHaveBeenCalledOnce();
    window.dispatchEvent(new PopStateEvent("popstate"));
  });

  it("closes on a press beside the sheet, and on back without the app reading it as a change of page", () => {
    vi.spyOn(window.history, "back").mockImplementation(() => {});
    const route = vi.fn();
    window.addEventListener("popstate", route);
    show();
    fireEvent.click(screen.getByRole("button", { name: "Around you" }));
    fireEvent.click(screen.getByRole("dialog"));
    expect(screen.queryByRole("dialog")).toBeNull();
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(route).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Around you" }));
    fireEvent(window, new PopStateEvent("popstate"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(route).not.toHaveBeenCalled();
    window.removeEventListener("popstate", route);
  });
  it("shows who else is writing, only when another person plays here", () => {
    const other = {
      actorId: "mira",
      name: "Mira Vale",
      you: false,
      playedBy: "Kim",
      place: "Yard",
      health: null,
      conditions: [],
      acting: false,
      typing: true,
      companion: null,
    };
    render(<TablePhoneStrip view={{ ...view, party: [...view.party, other] }} panel={() => null} />);
    expect(pills()).toContain("Mira is writing…");
    cleanup();
    render(
      <TablePhoneStrip view={{ ...view, party: [...view.party, { ...other, playedBy: null }] }} panel={() => null} />,
    );
    expect(pills().some((words) => words?.includes("writing"))).toBe(false);
    cleanup();
    // The viewer's own second hero is never somebody else writing.
    render(
      <TablePhoneStrip
        view={{ ...view, party: [...view.party, other] }}
        panel={() => null}
        mine={new Set([...view.party.map((member) => member.actorId), "mira"])}
      />,
    );
    expect(pills().some((words) => words?.includes("writing"))).toBe(false);
  });
});
