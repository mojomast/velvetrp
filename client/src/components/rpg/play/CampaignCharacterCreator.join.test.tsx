import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { listCharacters } from "../../../api";
import { resetCharacterBuilderPageModuleStateForTests } from "../character/CharacterBuilderPage";
import { CampaignCharacterCreator } from "./CampaignCharacterCreator";

// The real hero maker, so that this shows what a newcomer actually sees.
vi.mock("../../../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../api")>()),
  createCharacter: vi.fn(),
  listCharacters: vi.fn(),
}));

beforeEach(() => {
  localStorage.clear();
  resetCharacterBuilderPageModuleStateForTests();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const api = { create: vi.fn(), get: vi.fn(), update: vi.fn(), reroll: vi.fn(), finalize: vi.fn(), getSheet: vi.fn() };

it.each([
  ["has nothing saved", () => vi.mocked(listCharacters).mockResolvedValue({ characters: [] })],
  ["cannot look their saved characters up", () => vi.mocked(listCharacters).mockRejectedValue(new Error("offline"))],
])("opens straight on a new character for a player who just joined and %s", async (_, given) => {
  given();
  render(
    <CampaignCharacterCreator
      campaignId="campaign"
      sessionId="session"
      builderApi={api as never}
      expectedRevision={async () => 1}
      join={vi.fn()}
      onExit={vi.fn()}
    />,
  );
  expect(await screen.findByRole("textbox", { name: "Persona name" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Create new persona" }).getAttribute("aria-pressed")).toBe("true");
});
