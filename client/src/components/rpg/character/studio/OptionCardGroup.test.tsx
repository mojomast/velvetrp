import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OptionCardGroup } from "./OptionCardGroup";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const options = ["Human", "Dwarf", "Elf"].map((title) => ({
  value: title.toLowerCase(),
  title,
  line: `${title} line.`,
  goodIf: `${title.toLowerCase()} things`,
  chips: [{ id: "hp", text: `Hit points ${title.length}` }],
}));
function setup(over: Partial<Parameters<typeof OptionCardGroup>[0]> = {}) {
  const onChange = vi.fn();
  const onPreview = vi.fn();
  const onConfirm = vi.fn();
  render(
    <>
      <h2 id="group-heading">Where from?</h2>
      <OptionCardGroup
        labelledBy="group-heading"
        options={options}
        value={null}
        onChange={onChange}
        onPreview={onPreview}
        onConfirm={onConfirm}
        {...over}
      />
    </>,
  );
  return { onChange, onPreview, onConfirm };
}

describe("OptionCardGroup", () => {
  it("is a radio group named by its heading, with one tab stop and the words of each card", () => {
    setup();
    const group = screen.getByRole("radiogroup", { name: "Where from?" });
    const radios = screen.getAllByRole("radio");
    expect(group).toBeTruthy();
    expect(radios.map((radio) => radio.getAttribute("tabindex"))).toEqual(["0", "-1", "-1"]);
    const dwarf = screen.getByRole("radio", { name: "Dwarf" });
    expect(dwarf.getAttribute("aria-checked")).toBe("false");
    expect(dwarf.getAttribute("aria-describedby")!.split(" ")).toHaveLength(3);
    expect(screen.getByText("Good if you like dwarf things.")).toBeTruthy();
    expect(screen.getByText("Hit points 3")).toBeTruthy();
  });

  it("moves and checks with the arrows, and chooses once after a run of presses", () => {
    vi.useFakeTimers();
    const { onChange, onPreview } = setup({ value: "human" });
    const human = screen.getByRole("radio", { name: "Human" });
    human.focus();
    fireEvent.keyDown(human, { key: "ArrowDown" });
    fireEvent.keyDown(screen.getByRole("radio", { name: "Dwarf" }), { key: "ArrowRight" });
    const elf = screen.getByRole("radio", { name: "Elf" });
    expect(document.activeElement).toBe(elf);
    expect(elf.getAttribute("aria-checked")).toBe("true");
    expect(elf.getAttribute("tabindex")).toBe("0");
    expect(onPreview).toHaveBeenLastCalledWith("elf");
    expect(onChange).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(400));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("elf");
  });

  it("wraps, jumps with Home and End, chooses with Space and goes on with Enter", () => {
    const { onChange, onConfirm } = setup({ commitDelay: 0 });
    const human = screen.getByRole("radio", { name: "Human" });
    fireEvent.keyDown(human, { key: "ArrowUp" });
    expect(onChange).toHaveBeenLastCalledWith("elf");
    fireEvent.keyDown(screen.getByRole("radio", { name: "Elf" }), { key: "Home" });
    expect(onChange).toHaveBeenLastCalledWith("human");
    fireEvent.keyDown(human, { key: "End" });
    expect(onChange).toHaveBeenLastCalledWith("elf");
    fireEvent.keyDown(screen.getByRole("radio", { name: "Dwarf" }), { key: " " });
    expect(onChange).toHaveBeenLastCalledWith("dwarf");
    fireEvent.keyDown(screen.getByRole("radio", { name: "Dwarf" }), { key: "Enter" });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("chooses on a click and previews under the pointer", () => {
    const { onChange, onPreview } = setup();
    fireEvent.mouseEnter(screen.getByRole("radio", { name: "Elf" }));
    expect(onPreview).toHaveBeenLastCalledWith("elf");
    fireEvent.click(screen.getByRole("radio", { name: "Elf" }));
    expect(onChange).toHaveBeenCalledWith("elf");
    fireEvent.mouseLeave(screen.getByRole("radiogroup"));
    expect(onPreview).toHaveBeenLastCalledWith(null);
  });

  it("chooses nothing while disabled", () => {
    const { onChange } = setup({ disabled: true, commitDelay: 0 });
    fireEvent.click(screen.getByRole("radio", { name: "Elf" }));
    fireEvent.keyDown(screen.getByRole("radio", { name: "Human" }), { key: "ArrowDown" });
    expect(onChange).not.toHaveBeenCalled();
  });
});
