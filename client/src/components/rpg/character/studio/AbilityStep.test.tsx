import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AbilityStep } from "./AbilityStep";
import { entry, makeDraft } from "./studioFixture.testing";

afterEach(cleanup);
const SCORES = { strength: 15, dexterity: 14, constitution: 13, intelligence: 12, wisdom: 10, charisma: 8 };

describe("AbilityStep", () => {
  it("swaps two scores of the fixed set with two presses, and shows the ancestry's gifts", () => {
    const onApply = vi.fn();
    render(
      <AbilityStep
        draft={makeDraft()}
        current={entry(10, { ...SCORES, constitution: 15 })}
        onApply={onApply}
        canRoll={false}
      />,
    );
    expect(screen.getByRole("radio", { name: "Fixed set" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("radio", { name: "Roll dice" })).toBeNull();
    expect(screen.getByText("15 with your ancestry")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Strength 15" }));
    expect(screen.getByRole("button", { name: "Strength 15" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("status").textContent).toBe("Strength picked. Now pick the score to swap with.");
    fireEvent.click(screen.getByRole("button", { name: "Wisdom 10" }));
    expect(onApply).toHaveBeenCalledWith(
      { allocation: { method: "standard-array", scores: { ...SCORES, strength: 10, wisdom: 15 } } },
      "Swapped Strength and Wisdom.",
    );
  });

  it("switches to spending points, keeping the order, and saves only once every point is spent", () => {
    const onApply = vi.fn();
    const view = render(<AbilityStep draft={makeDraft()} current={undefined} onApply={onApply} canRoll={false} />);
    fireEvent.click(screen.getByRole("radio", { name: "Spend points" }));
    expect(onApply).toHaveBeenCalledWith(
      { allocation: { method: "point-buy", scores: SCORES } },
      "Abilities: spend points",
    );
    onApply.mockClear();
    view.rerender(
      <AbilityStep
        draft={makeDraft({}, { allocation: { method: "point-buy", scores: SCORES } })}
        current={undefined}
        onApply={onApply}
        canRoll={false}
      />,
    );
    expect(screen.getByText(/Every point is spent/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Raise Strength" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Lower Charisma" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Lower Strength" }));
    expect(screen.getByText(/2 points left to spend/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Raise Charisma" }));
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Raise Charisma" }));
    expect(onApply).toHaveBeenCalledWith(
      { allocation: { method: "point-buy", scores: { ...SCORES, strength: 14, charisma: 10 } } },
      "Raised Charisma",
    );
  });

  it("rolls again for a hero whose scores were rolled", async () => {
    const onReroll = vi.fn(async () => undefined);
    const rolled = makeDraft({}, {
      allocation: { method: "server-roll", algorithm: "srd-5.1-4d6-drop-lowest-v1", scores: SCORES, terms: [] },
    } as never);
    render(<AbilityStep draft={rolled} current={undefined} onApply={vi.fn()} onReroll={onReroll} canRoll />);
    expect(screen.getByRole("radio", { name: "Roll dice" }).getAttribute("aria-checked")).toBe("true");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Roll again" })));
    expect(onReroll).toHaveBeenCalledTimes(1);
  });
});
