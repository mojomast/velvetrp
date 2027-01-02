import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TableNotice } from "./TableNotice";

afterEach(cleanup);

it("shows one notice at a time, the first that is still wanted", () => {
  const cleared = vi.fn();
  const error = { id: "error", tone: "alert" as const, dismissible: true, onDismiss: cleared, content: "Not sent." };
  const ready = { id: "ready", dismissible: true, content: "Waiting on Wren" };
  const blocker = { id: "blocker", content: "This game is paused." };
  const view = render(<TableNotice items={[error, ready, blocker]} />);
  expect(screen.getByRole("alert").textContent).toBe("Not sent.");
  expect(screen.queryByText("Waiting on Wren")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss this notice" }));
  expect(cleared).toHaveBeenCalledOnce();
  view.rerender(<TableNotice items={[ready, blocker]} />);
  fireEvent.click(screen.getByRole("button", { name: "Dismiss this notice" }));
  expect(screen.getByRole("status").textContent).toBe("This game is paused.");
  expect(screen.queryByRole("button")).toBeNull();
  // The same error can be said again, because waving it away cleared its cause.
  view.rerender(<TableNotice items={[error, ready, blocker]} />);
  expect(screen.getByRole("alert")).toBeTruthy();
});

it("shows a notice that is read out elsewhere without a second live region", () => {
  render(<TableNotice items={[{ id: "turn", announced: true, dismissible: true, content: "Your turn" }]} />);
  expect(screen.getByText("Your turn")).toBeTruthy();
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});
