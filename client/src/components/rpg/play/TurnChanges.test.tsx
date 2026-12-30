import { render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { TurnChanges } from "./TurnChanges";

it("lists what a turn changed, and shows nothing when it changed nothing", () => {
  const { container, rerender } = render(
    <TurnChanges changes={["Orra pays 10 gold (40 left)", "Sera trusts Orra more"]} />,
  );
  const list = screen.getByRole("list", { name: "What changed" });
  expect(
    within(list)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["Orra pays 10 gold (40 left)", "Sera trusts Orra more"]);
  rerender(<TurnChanges changes={undefined} />);
  expect(container.childElementCount).toBe(0);
});
