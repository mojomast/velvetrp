import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { AdventureTable } from "./AdventureTable";
import { DEFAULT_CAMPAIGN_WORKBENCH_PREFERENCES } from "./campaignWorkbenchPreferences";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Table({ onTool, mounted }: { onTool: () => void; mounted: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <AdventureTable
      headingRef={createRef<HTMLHeadingElement>()}
      campaignName="The Sintermark"
      scene={null}
      role="Player"
      status={{ lead: "Your turn, Wren.", rest: "" }}
      view="story"
      onView={vi.fn()}
      tools={["character", "context", "dice"]}
      activeTool={null}
      onTool={onTool}
      onBack={vi.fn()}
      exitDisabled={false}
      sheet={
        mounted
          ? { content: (close) => <button onClick={close}>Close the sheet</button>, open, onOpen: setOpen }
          : undefined
      }
      story={<p>Story</p>}
      map={null}
      composer={<textarea aria-label="Words" defaultValue="My draft" />}
      companion={null}
      tableControls={null}
      campaignNav={null}
      preferences={DEFAULT_CAMPAIGN_WORKBENCH_PREFERENCES}
      onPreferences={vi.fn()}
    />
  );
}

it("opens the character drawer from the header until a sheet is mounted beside the story", () => {
  const onTool = vi.fn();
  const view = render(<Table onTool={onTool} mounted={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Character" }));
  expect(onTool).toHaveBeenCalledWith("character");
  onTool.mockClear();
  view.rerender(<Table onTool={onTool} mounted />);
  const character = screen.getByRole("button", { name: "Character" });
  expect(screen.queryByRole("region", { name: "Character sheet" })).toBeNull();
  fireEvent.click(character);
  const sheet = screen.getByRole("region", { name: "Character sheet" });
  expect(character.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(sheet);
  // Beside the story, not over it.
  expect(screen.getByLabelText("Words").closest("[inert]")).toBeNull();
  fireEvent.keyDown(sheet, { key: "Escape" });
  expect(screen.queryByRole("region", { name: "Character sheet" })).toBeNull();
  expect(document.activeElement).toBe(character);
  expect(onTool).not.toHaveBeenCalled();
});

it("opens and closes the sheet with C, but not while somebody writes", () => {
  render(<Table onTool={vi.fn()} mounted />);
  const sheet = () => screen.queryByRole("region", { name: "Character sheet" });
  fireEvent.keyDown(screen.getByLabelText("Words"), { key: "c" });
  fireEvent.keyDown(document.body, { key: "c", ctrlKey: true });
  expect(sheet()).toBeNull();
  fireEvent.keyDown(document.body, { key: "c" });
  expect(sheet()).not.toBeNull();
  fireEvent.keyDown(sheet()!, { key: "c" });
  expect(sheet()).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Character" }));
});

it("covers the story with the sheet where there is little room, but never the input", () => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: media === "(max-width: 1199px)",
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  render(<Table onTool={vi.fn()} mounted />);
  fireEvent.click(screen.getByRole("button", { name: "Character" }));
  expect(screen.getByText("Story", { selector: "p" }).closest("[inert]")).not.toBeNull();
  expect(screen.getByLabelText("Words").closest("[inert]")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close the sheet" }));
  expect(screen.getByText("Story", { selector: "p" }).closest("[inert]")).toBeNull();
  expect((screen.getByLabelText("Words") as HTMLTextAreaElement).value).toBe("My draft");
});
