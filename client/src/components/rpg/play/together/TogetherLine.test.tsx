import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { mira, tableOf } from "./testView";
import { TogetherLine } from "./TogetherLine";

afterEach(cleanup);

it("shows quietly who else is writing, and nothing in a game alone", () => {
  const { container, rerender } = render(<TogetherLine view={tableOf()} announcement={null} />);
  expect(container.querySelector(".together-writing")).toBeNull();
  rerender(<TogetherLine view={tableOf([mira({ typing: true })])} announcement={null} />);
  expect(screen.getByText("Mira is writing…")).toBeTruthy();
  // Mira is one of the viewer's own heroes.
  rerender(
    <TogetherLine view={tableOf([mira({ typing: true })])} announcement={null} mine={new Set(["wren", "mira"])} />,
  );
  expect(container.querySelector(".together-writing")).toBeNull();
});

it("says each alert anew in a polite live line", () => {
  const { container, rerender } = render(
    <TogetherLine view={tableOf([mira()])} announcement={{ id: "a1", words: "Your turn" }} />,
  );
  const live = container.querySelector('[aria-live="polite"]');
  expect(live?.textContent).toBe("Your turn");
  const first = live?.firstElementChild;
  rerender(<TogetherLine view={tableOf([mira()])} announcement={{ id: "a2", words: "Your turn" }} />);
  expect(container.querySelector('[aria-live="polite"]')?.firstElementChild).not.toBe(first);
});
