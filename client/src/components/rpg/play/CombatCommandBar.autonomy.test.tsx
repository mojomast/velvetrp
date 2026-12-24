import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CombatCommandBar, type CombatCommandApi } from "./CombatCommandBar";

const encounters = {
  encounters: [{ encounterId: "enc", sessionId: "session", name: "Dockside", status: "active", combatId: "combat" }],
};
const lead = {
  combatantId: "c-lead",
  kind: "actor",
  team: "allies",
  actorId: "lead",
  displayName: "Lead",
  hitPoints: 12,
  maximumHitPoints: 12,
  status: "active",
};
const bandit = {
  combatantId: "c-bandit",
  kind: "enemy",
  team: "enemies",
  displayName: "Bandit",
  hitPoints: 11,
  maximumHitPoints: 11,
  status: "active",
};

function api(combat: Record<string, unknown>): CombatCommandApi {
  return {
    listEncounters: vi.fn().mockResolvedValue(encounters),
    getCombat: vi
      .fn()
      .mockResolvedValue({ round: 2, revision: 4, legalActions: [], combatants: [lead, bandit], ...combat }),
    endCombat: vi.fn().mockResolvedValue({ rewards: [] }),
    resolveEnemyTurn: vi.fn().mockResolvedValue({}),
  } as unknown as CombatCommandApi;
}

const props = {
  campaignId: "campaign",
  sessionId: "session",
  canManage: true,
  onOpenCombat: vi.fn(),
  onInsertDeclaration: vi.fn(),
  onChanged: vi.fn(),
};

describe("CombatCommandBar autonomy", () => {
  afterEach(cleanup);

  it("keeps Run enemy turn for assisted campaigns", async () => {
    render(<CombatCommandBar {...props} autonomyLevel="assisted" api={api({ currentCombatant: "c-bandit" })} />);
    expect(await screen.findByRole("button", { name: "Run enemy turn" })).toBeTruthy();
    expect(screen.queryByText("Enemies act automatically")).toBeNull();
  });

  it.each(["autopilot", "full"] as const)(
    "hides Run enemy turn and says enemies act automatically on %s",
    async (level) => {
      render(<CombatCommandBar {...props} autonomyLevel={level} api={api({ currentCombatant: "c-bandit" })} />);
      expect(await screen.findByText("Enemies act automatically")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Run enemy turn" })).toBeNull();
    },
  );

  it.each(["autopilot", "full"] as const)("hides Complete on a finished encounter under %s", async (level) => {
    const defeated = { ...bandit, status: "defeated", hitPoints: 0 };
    render(
      <CombatCommandBar
        {...props}
        autonomyLevel={level}
        api={api({ currentCombatant: null, combatants: [lead, defeated] })}
      />,
    );
    expect(await screen.findByText(/ALL ENEMIES DEFEATED/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Complete encounter" })).toBeNull();
    expect(screen.getByText("Enemies act automatically")).toBeTruthy();
  });

  it("keeps the completion control when autonomy is not supplied", async () => {
    const defeated = { ...bandit, status: "defeated", hitPoints: 0 };
    render(<CombatCommandBar {...props} api={api({ currentCombatant: null, combatants: [lead, defeated] })} />);
    expect(await screen.findByRole("button", { name: "Complete encounter" })).toBeTruthy();
  });
});
