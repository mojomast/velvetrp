import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CampaignPlayPage, type CampaignPlayApi } from "../CampaignPlayPage";

/** The play screen as a player who just joined sees it, and as whoever runs the game sees it. */
const bootstrap = {
  dm: { mode: "ai" as const, revision: 0 },
  campaignId: "campaign",
  sessionId: "session",
  expectedRevision: 7,
  session: { attached: true as const, attachedAt: "2030-01-01T00:00:00.000Z", active: true, adventureEligible: true },
  principal: { role: "player" as const, control: "controlled" as const },
  capabilities: { campaignDice: { canView: false, canRoll: false } },
  playableActors: [] as { actorId: string; name: string }[],
};
const seats = {
  choosing: true,
  heroes: [{ actorId: "wren", name: "Wren", about: "A quiet scout" }],
  room: false,
  fighting: false,
  invites: true,
};
function api(over: Partial<CampaignPlayApi> = {}): CampaignPlayApi {
  return {
    dm: {
      commandCampaignDmSceneBinding: vi.fn(),
      getBindingStory: vi.fn(),
      getBindingQuests: vi.fn(),
      listCampaignEncounters: vi.fn(),
      getCampaignDmHistory: vi
        .fn()
        .mockResolvedValue({ control: { campaignId: "campaign", mode: "ai", revision: 0 }, runs: [] }),
      commandCampaignDmMode: vi.fn(),
      commandCampaignDmBeat: vi.fn(),
      commandCampaignDmDecision: vi.fn(),
      getCampaignDmRun: vi.fn(),
      getCampaignDmProposal: vi.fn(),
      resumeCampaignDmRun: vi.fn(),
    },
    getCampaignPlayBootstrap: vi.fn().mockResolvedValue(bootstrap),
    getAdventureTurnTranscript: vi.fn().mockResolvedValue({ campaignId: "campaign", sessionId: "session", turns: [] }),
    streamAdventureTurn: vi.fn(),
    getAdventureTurn: vi.fn(),
    reconcileInitialAdventureTurn: vi.fn(),
    confirmAdventureTurn: vi.fn(),
    getCampaignCommandReceipt: vi.fn().mockRejectedValue(new Error("receipt unavailable")),
    getCampaignWorld: vi
      .fn()
      .mockResolvedValue({ revision: 0, data: { currentLocations: [], visibleLocations: [], visibleConnections: [] } }),
    listCampaignNpcs: vi.fn().mockResolvedValue({ revision: 0, data: { npcs: [] } }),
    listCampaignQuests: vi.fn().mockResolvedValue({ revision: 0, data: { quests: [], objectives: [] } }),
    getActorResources: vi.fn().mockResolvedValue({ resources: [], revision: 0 }),
    getActorGameplaySheet: vi.fn().mockRejectedValue(new Error("no sheet")),
    listCampaignEncounters: vi.fn().mockResolvedValue({ encounters: [] }),
    getCombatState: vi.fn(),
    getRoomSeats: vi.fn().mockResolvedValue(seats),
    takeRoomSeat: vi.fn().mockResolvedValue({ actorId: "wren" }),
    createPlayerInvite: vi.fn(),
    ...over,
  };
}
const page = (client: CampaignPlayApi) => (
  <CampaignPlayPage
    campaignId="campaign"
    sessionId="session"
    authorizationGeneration={1}
    api={client}
    onBack={vi.fn()}
    onUnavailable={vi.fn()}
  />
);
afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("puts the hero chooser where the composer stands, and plays the hero once taken", async () => {
  const client = api();
  vi.mocked(client.getCampaignPlayBootstrap)
    .mockResolvedValueOnce(bootstrap)
    .mockResolvedValue({ ...bootstrap, playableActors: [{ actorId: "wren", name: "Wren" }] });
  render(page(client));
  fireEvent.click(await screen.findByRole("button", { name: "Play this hero: Wren" }));
  await screen.findByLabelText("What do you do?");
  expect(client.takeRoomSeat).toHaveBeenCalledWith("campaign", "session", { actorId: "wren" });
  expect(screen.queryByRole("heading", { name: "Choose your hero" })).toBeNull();
  expect(screen.queryByText(/No controlled actor/)).toBeNull();
});

it("keeps the composer for a player who already has a hero, and asks for no seats", async () => {
  const client = api({
    getCampaignPlayBootstrap: vi
      .fn()
      .mockResolvedValue({ ...bootstrap, playableActors: [{ actorId: "wren", name: "Wren" }] }),
  });
  render(page(client));
  await screen.findByLabelText("What do you do?");
  expect(client.getRoomSeats).not.toHaveBeenCalled();
});

it("lets whoever runs the game invite a player from the table menu", async () => {
  const client = api({
    getCampaignPlayBootstrap: vi.fn().mockResolvedValue({
      ...bootstrap,
      principal: { role: "owner", control: "all" },
      capabilities: { campaignDice: { canView: true, canRoll: true } },
      playableActors: [{ actorId: "wren", name: "Wren" }],
    }),
    getRoomSeats: vi
      .fn()
      .mockResolvedValue({ choosing: false, heroes: [], room: false, fighting: false, invites: true }),
    createPlayerInvite: vi
      .fn()
      .mockResolvedValue({ inviteId: "invite-1", role: "player", expiresAt: "2030-01-05T14:05:00.000Z", token: "tok" }),
  });
  render(page(client));
  const invite = await screen.findByRole("button", { name: "Invite a player", hidden: true });
  fireEvent.click(invite);
  await waitFor(() => expect(client.createPlayerInvite).toHaveBeenCalledWith("campaign", 7));
  const box = (await screen.findByLabelText("Send this link to a friend", { selector: "input" })) as HTMLInputElement;
  expect(box.value).toMatch(/#\/join\/campaign\/session\/tok$/);
});

it("puts focus in the composer once a hero is taken, instead of dropping it to the page", async () => {
  const client = api();
  vi.mocked(client.getCampaignPlayBootstrap)
    .mockResolvedValueOnce(bootstrap)
    .mockResolvedValue({ ...bootstrap, playableActors: [{ actorId: "wren", name: "Wren" }] });
  render(page(client));
  const play = await screen.findByRole("button", { name: "Play this hero: Wren" });
  play.focus();
  fireEvent.click(play);
  const composer = await screen.findByLabelText("What do you do?");
  await waitFor(() => expect(document.activeElement).toBe(composer));
});

it("shows the composer and says why play is blocked when there is no hero to choose after all", async () => {
  const client = api({
    getRoomSeats: vi
      .fn()
      .mockResolvedValue({ choosing: false, heroes: [], room: false, fighting: false, invites: true }),
  });
  render(page(client));
  await screen.findByLabelText("What do you do?");
  expect(screen.queryByRole("heading", { name: "Choose your hero" })).toBeNull();
  expect(await screen.findByText("You have no hero in this game yet.")).toBeTruthy();
});
