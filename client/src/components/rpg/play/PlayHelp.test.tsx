import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PlayHelp } from "./PlayHelp";

afterEach(cleanup);
describe("PlayHelp", () => {
  it("explains this screen in short plain topics, playing together among them", () => {
    render(<PlayHelp />);
    expect(screen.getAllByRole("article")).toHaveLength(20);
    for (const name of [
      "Start here",
      "Writing your turn",
      "Your hero’s sheet",
      "Belongings",
      "The journal",
      "The map",
      "Fights",
      "Inviting a friend",
      "Joining with a link",
      "Playing together",
    ]) {
      expect(screen.getByRole("heading", { name })).toBeTruthy();
    }
    expect(screen.getByText("Say what your hero does, in your own words.")).toBeTruthy();
    expect(screen.getByText(/you see “Mira is writing…”/)).toBeTruthy();
    expect(screen.getByText(/this browser would join as the new player/)).toBeTruthy();
    expect(screen.getByText(/press Fight to stay alive/)).toBeTruthy();
  });

  it("keeps every line short and free of system words", () => {
    const { container } = render(<PlayHelp />);
    const lines = [...container.querySelectorAll("article p")].map((line) => line.textContent ?? "");
    expect(lines.length).toBeGreaterThan(40);
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(100);
      expect(line).not.toMatch(
        /\b(server|actor|token|declaration|idempotent|revision|provider|projection|authoritative|orchestration|HP|DC)\b/u,
      );
    }
  });

  it("searches hidden words too, regardless of case, and says when nothing matches", () => {
    render(<PlayHelp />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "INITIATIVE turn" } });
    expect(screen.getByRole("heading", { name: "Fights" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "The map" })).toBeNull();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "nonexistent-feature" } });
    expect(screen.getByText("0 topics")).toBeTruthy();
    expect(screen.getByText(/Nothing matches/)).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
    expect(screen.getAllByRole("article")).toHaveLength(20);
  });
});
