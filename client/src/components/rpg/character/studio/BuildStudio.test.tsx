import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BuildStudio, type BuildStudioProps } from "./BuildStudio";
import { ACOLYTE, classRef, controller, entry, makeDraft, raceRef, SPELLS } from "./studioFixture.testing";
import { CURRENT_PREVIEW_KEY, type StudioController, type StudioPreviewEntry } from "./studioTypes";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const personas = [{ id: "persona-1", name: "Brannoch Oake" }];
function props(over: Partial<BuildStudioProps> = {}): BuildStudioProps {
  return {
    personas,
    studio: null,
    preview: new Map(),
    onCandidatesChange: vi.fn(),
    presets: [],
    onStart: vi.fn(async () => undefined),
    onResume: vi.fn(),
    onFinish: vi.fn(async () => undefined),
    renderSheet: ({ entry: shown, highlight, placement }) => (
      <p data-testid={`sheet-${placement}`}>
        Sheet {shown?.derived?.maxHp ?? "none"}
        {highlight ? " (looking)" : ""}
      </p>
    ),
    renderGuide: ({ placement }) => <p data-testid={`guide-${placement}`}>The guide</p>,
    commitDelay: 0,
    now: () => Date.parse("2027-01-02T12:00:00.000Z"),
    ...over,
  };
}
const heading = () => screen.getByRole("heading", { level: 2 });
const rail = () => screen.getByRole("navigation", { name: "Steps" });
const stepNames = () =>
  within(rail())
    .getAllByRole("button")
    .map((button) => button.textContent!.replace(/^[\d✓]+/u, "").replace(", done", ""));
const phone = () =>
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));

describe("BuildStudio", () => {
  it("goes Who, Start, Ancestry, Calling, Abilities, Past & gear, Finish, and starts a hero quietly", async () => {
    const onStart = vi.fn(async () => undefined);
    const view = render(<BuildStudio {...props({ onStart })} />);
    expect(heading().textContent).toBe("Who are you playing?");
    expect(stepNames()).toEqual(["Who", "Start", "Ancestry", "Calling", "Abilities", "Past & gear", "Finish"]);
    expect(within(rail()).getByRole("button", { name: /Who/ }).getAttribute("aria-current")).toBe("step");
    expect((within(rail()).getByRole("button", { name: /Calling/ }) as HTMLButtonElement).disabled).toBe(true);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Brannoch Oake" })));
    expect(onStart).toHaveBeenCalledWith("persona-1");
    view.rerender(<BuildStudio {...props({ onStart, studio: controller(makeDraft()) })} />);
    expect(heading().textContent).toBe("How do you want to start?");
    expect(document.activeElement).toBe(heading());
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Brannoch Oake");

    fireEvent.click(screen.getByRole("button", { name: /Build it myself/ }));
    expect(heading().textContent).toBe("Where does your hero come from?");
    expect(document.activeElement).toBe(heading());
    for (const next of ["What does your hero do?", "What is your hero good at?", "What did your hero do before?"]) {
      fireEvent.click(screen.getByRole("button", { name: /^Next/ }));
      expect(heading().textContent).toBe(next);
      expect(document.activeElement).toBe(heading());
    }
    fireEvent.click(screen.getByRole("button", { name: /^Next/ }));
    expect(heading().textContent).toBe("Check and finish");
    expect(screen.queryByRole("button", { name: /^Next/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(heading().textContent).toBe("What did your hero do before?");
  });

  it("asks the preview about every card of a step, shows its numbers, and says what one would change", () => {
    const onCandidatesChange = vi.fn();
    const preview = new Map<string, StudioPreviewEntry>([
      [CURRENT_PREVIEW_KEY, entry(10)],
      [
        "race-1",
        entry(12, { strength: 15, dexterity: 14, constitution: 15, intelligence: 12, wisdom: 10, charisma: 8 }),
      ],
    ]);
    const apply = vi.fn();
    render(
      <BuildStudio
        {...props({ onCandidatesChange, preview, studio: controller(makeDraft({ class: classRef(0) }), { apply }) })}
      />,
    );
    fireEvent.click(within(rail()).getByRole("button", { name: /Ancestry/ }));
    expect(onCandidatesChange).toHaveBeenLastCalledWith([
      { key: "race-0", change: { selections: { race: raceRef(0) } } },
      { key: "race-1", change: { selections: { race: raceRef(1) } } },
      { key: "race-2", change: { selections: { race: raceRef(2) } } },
    ]);
    const dwarf = screen.getByRole("radio", { name: "Dwarf" });
    expect(within(dwarf).getByText("Hit points 12")).toBeTruthy();
    expect(within(dwarf).getByText("Constitution +2")).toBeTruthy();
    expect(within(dwarf).getByText(/Short, stubborn folk/)).toBeTruthy();
    fireEvent.focus(dwarf);
    expect(screen.getByText("Dwarf: Hit points 12, up 2. Armour 10. Speed 30.")).toBeTruthy();
    expect(screen.getByTestId("sheet-side").textContent).toBe("Sheet 12 (looking)");
    fireEvent.click(dwarf);
    expect(apply).toHaveBeenCalledWith({ selections: { race: raceRef(1) } }, "Ancestry: Dwarf");
  });

  it("takes the calling with the spells the preview fills in", () => {
    const apply = vi.fn();
    const normalizedChange = { selections: { class: classRef(1), preparedSpells: SPELLS } };
    const preview = new Map([["class-1", { ...entry(9), normalizedChange }]]);
    render(<BuildStudio {...props({ preview, studio: controller(makeDraft({ race: raceRef(0) }), { apply }) })} />);
    expect(heading().textContent).toBe("What does your hero do?");
    fireEvent.click(screen.getByRole("radio", { name: "Cleric" }));
    expect(apply).toHaveBeenCalledWith(normalizedChange, "Calling: Cleric");
  });

  it("picks a hero up where something is left, and offers to continue one", () => {
    const onResume = vi.fn();
    const resumable = [
      {
        id: "draft-9",
        personaId: "persona-1",
        status: "active",
        revision: 4,
        updatedAt: "2027-01-02T10:00:00.000Z",
        complete: false,
        raceName: "Dwarf",
        className: "Cleric",
      },
    ];
    const first = render(<BuildStudio {...props({ resumable, onResume })} />);
    fireEvent.click(screen.getByRole("button", { name: /Continue your dwarf cleric, saved 2 hours ago/ }));
    expect(onResume).toHaveBeenCalledWith("draft-9");
    first.unmount();

    const apply = vi.fn();
    render(
      <BuildStudio
        {...props({ studio: controller(makeDraft({ race: raceRef(1), class: classRef(0) }), { apply }) })}
      />,
    );
    expect(heading().textContent).toBe("What did your hero do before?");
    // Acolyte is the one past: chosen once for the player, and said so.
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith({ selections: { background: ACOLYTE } }, "Past: Acolyte");
    expect(screen.getByText(/Acolyte is the one past in this game/)).toBeTruthy();
    expect(screen.getByText("You'll choose skills with your GM later.")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "A ready pack" }));
    expect(apply).toHaveBeenLastCalledWith({ selections: { starterGrant: "kit" } }, "A ready pack");
  });

  it("shows Spells only for a calling with spells, and keeps them with one press", () => {
    const apply = vi.fn();
    const draft = makeDraft({ race: raceRef(1), class: classRef(1), background: ACOLYTE, starterGrant: "kit" });
    render(<BuildStudio {...props({ studio: controller(draft, { apply }) })} />);
    expect(stepNames()).toContain("Spells");
    expect(heading().textContent).toBe("Your first spells");
    expect(screen.getByText("Bless")).toBeTruthy();
    expect(screen.getByText("A touch that heals a friend.")).toBeTruthy();
    expect(screen.queryByText(/Catalog/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Keep these spells" }));
    expect(apply).toHaveBeenCalledWith({ selections: { preparedSpells: SPELLS } }, "Keep these spells");
    expect(heading().textContent).toBe("Check and finish");
  });

  it("lists what is left as a checklist that links to its step, then finishes with a flourish", async () => {
    const view = render(
      <BuildStudio {...props({ studio: controller(makeDraft({ race: raceRef(1), background: ACOLYTE })) })} />,
    );
    fireEvent.click(within(rail()).getByRole("button", { name: /Finish/ }));
    expect(screen.getByText("Choose your hero’s calling.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Finish my hero" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Go there: Calling" }));
    expect(heading().textContent).toBe("What does your hero do?");
    view.unmount();

    const onFinish = vi.fn(async () => undefined);
    const onDone = vi.fn();
    const done = makeDraft({ race: raceRef(1), class: classRef(0), background: ACOLYTE, starterGrant: "kit" });
    render(<BuildStudio {...props({ onFinish, onDone, studio: controller(done) })} />);
    expect(heading().textContent).toBe("Check and finish");
    expect(screen.getByText("Your hero is ready.")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Finish my hero" })));
    expect(onFinish).toHaveBeenCalledTimes(1);
    const ready = screen.getByRole("heading", { name: "Brannoch Oake is ready to play." });
    expect(document.activeElement).toBe(ready);
    fireEvent.click(screen.getByRole("button", { name: "Go to the table" }));
    expect(onDone).toHaveBeenCalled();
  });

  it("says so calmly when the finish did not happen", async () => {
    const onFinish = vi.fn(async () => Promise.reject(new Error("no")));
    const done = makeDraft({ race: raceRef(1), class: classRef(0), background: ACOLYTE, starterGrant: "kit" });
    render(<BuildStudio {...props({ onFinish, studio: controller(done) })} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Finish my hero" })));
    expect(screen.getByRole("alert").textContent).toMatch(/Nothing was lost/);
    expect(screen.getByRole("button", { name: "Finish my hero" })).toBeTruthy();
  });

  it("lays out one column on a phone with progress on top, and the sheet and guide rising from below", () => {
    phone();
    const draft = makeDraft({ class: classRef(0) });
    const { container } = render(<BuildStudio {...props({ studio: controller(draft) })} />);
    expect(container.querySelector(".studio")!.getAttribute("data-layout")).toBe("phone");
    expect(screen.getByText("Step 3 of 7: Ancestry")).toBeTruthy();
    expect(screen.queryByTestId("sheet-side")).toBeNull();
    const sheetButton = screen.getByRole("button", { name: "Sheet" });
    sheetButton.focus();
    fireEvent.click(sheetButton);
    const dialog = screen.getByRole("dialog", { name: "Sheet" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(within(dialog).getByTestId("sheet-sheet")).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Close" }));
    expect(container.querySelector(".studio-frame")!.hasAttribute("inert")).toBe(true);
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Sheet" }));
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    expect(within(screen.getByRole("dialog", { name: "Guide" })).getByTestId("guide-sheet")).toBeTruthy();
  });

  it("opens the guide beside the steps when asked from Start on a wide screen", async () => {
    const view = render(<BuildStudio {...props({ onStart: vi.fn(async () => undefined) })} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Brannoch Oake" })));
    view.rerender(<BuildStudio {...props({ studio: controller(makeDraft()) })} />);
    fireEvent.click(screen.getByRole("button", { name: /Ask the guide/ }));
    expect(screen.getByRole("tab", { name: "Guide" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("guide-side")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("tab", { name: "Guide" }), { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Sheet" }).getAttribute("aria-selected")).toBe("true");
  });

  it("starts from a ready-made hero and goes straight to the finish", async () => {
    const apply = vi.fn();
    const change = { selections: { race: raceRef(1), class: classRef(0) } };
    const presets = [{ id: "p1", name: "Stout fighter", pitch: "Hard to knock down.", change, derived: null }];
    const view = render(<BuildStudio {...props({ presets })} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Brannoch Oake" })));
    view.rerender(<BuildStudio {...props({ presets, studio: controller(makeDraft(), { apply }) })} />);
    fireEvent.click(screen.getByRole("button", { name: /Quick build/ }));
    fireEvent.click(screen.getByRole("button", { name: "Use this hero: Stout fighter" }));
    expect(apply).toHaveBeenCalledWith(change, "Quick build: Stout fighter");
    expect(heading().textContent).toBe("Check and finish");
  });

  it("undoes and redoes from the keyboard, but not while typing", () => {
    const studio: StudioController = controller(makeDraft({ race: raceRef(0) }), {
      canUndo: true,
      canRedo: true,
      undo: vi.fn(),
      redo: vi.fn(),
      saveState: "stale",
    });
    render(
      <>
        <input aria-label="Notes" />
        <BuildStudio {...props({ studio })} />
      </>,
    );
    expect(screen.getByText("Changed elsewhere, reloaded")).toBeTruthy();
    fireEvent.keyDown(screen.getByLabelText("Notes"), { key: "z", ctrlKey: true });
    expect(studio.undo).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    expect(studio.undo).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document.body, { key: "z", metaKey: true, shiftKey: true });
    expect(studio.redo).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(studio.undo).toHaveBeenCalledTimes(2);
  });
});
