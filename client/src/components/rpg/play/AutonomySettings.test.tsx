import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../api";
import { AutonomySettings, type AutonomySettingsApi } from "./AutonomySettings";

const current = {
  campaignId: "campaign",
  level: "assisted" as const,
  maxBeatsPerTurn: 1,
  revision: 5,
  updatedAt: null,
};

function api(overrides: Partial<AutonomySettingsApi> = {}): AutonomySettingsApi {
  return {
    getCampaignAutonomy: vi.fn().mockResolvedValue(current),
    setCampaignAutonomy: vi.fn().mockImplementation(async (_id, input) => ({
      ...current,
      level: input.level,
      maxBeatsPerTurn: input.maxBeatsPerTurn,
      revision: input.expectedRevision + 1,
    })),
    ...overrides,
  };
}

describe("AutonomySettings", () => {
  afterEach(cleanup);

  it("shows the three plain-language modes with the loaded level selected", async () => {
    render(<AutonomySettings campaignId="campaign" api={api()} canManage />);
    const assisted = (await screen.findByRole("radio", { name: "Assisted" })) as HTMLInputElement;
    expect(assisted.checked).toBe(true);
    expect(
      screen.getByText("The game asks before spending, resting or fighting, and you run enemy turns"),
    ).toBeTruthy();
    expect(screen.getByText("The AI runs the game. It asks only before you lose something for good")).toBeTruthy();
    expect(screen.getByText("The AI never interrupts. What you type is what you do")).toBeTruthy();
    expect(screen.getByLabelText("Director beats after each turn")).toHaveProperty("value", "1");
  });

  it("saves the chosen level and beats with the revision it was read at", async () => {
    const client = api();
    const saved = vi.fn();
    render(<AutonomySettings campaignId="campaign" api={client} canManage onSaved={saved} />);
    fireEvent.click(await screen.findByRole("radio", { name: "Autopilot" }));
    fireEvent.change(screen.getByLabelText("Director beats after each turn"), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Save autonomy" }));
    await waitFor(() =>
      expect(client.setCampaignAutonomy).toHaveBeenCalledWith("campaign", {
        level: "autopilot",
        maxBeatsPerTurn: 3,
        expectedRevision: 5,
      }),
    );
    expect(await screen.findByText("Autonomy saved for this campaign.")).toBeTruthy();
    expect(saved).toHaveBeenCalledWith("autopilot");
  });

  it("explains a stale-revision conflict and reloads the latest settings", async () => {
    const client = api({
      setCampaignAutonomy: vi.fn().mockRejectedValue(new ApiError(409, "stale")),
      getCampaignAutonomy: vi
        .fn()
        .mockResolvedValueOnce(current)
        .mockResolvedValueOnce({ ...current, level: "full", revision: 6 }),
    });
    render(<AutonomySettings campaignId="campaign" api={client} canManage />);
    fireEvent.click(await screen.findByRole("radio", { name: "Full" }));
    fireEvent.click(screen.getByRole("button", { name: "Save autonomy" }));
    expect(await screen.findByText(/These autonomy settings changed in another session/)).toBeTruthy();
    await waitFor(() => expect((screen.getByRole("radio", { name: "Full" }) as HTMLInputElement).checked).toBe(true));
    expect(client.getCampaignAutonomy).toHaveBeenCalledTimes(2);
  });

  it("reports a non-conflict failure without claiming the change was saved", async () => {
    const client = api({ setCampaignAutonomy: vi.fn().mockRejectedValue(new Error("network")) });
    render(<AutonomySettings campaignId="campaign" api={client} canManage />);
    fireEvent.click(await screen.findByRole("radio", { name: "Full" }));
    fireEvent.click(screen.getByRole("button", { name: "Save autonomy" }));
    expect(await screen.findByText(/Nothing changed; try again/)).toBeTruthy();
    expect(screen.queryByText("Autonomy saved for this campaign.")).toBeNull();
  });

  it("rejects beats outside 0 to 5 and keeps saving disabled", async () => {
    render(<AutonomySettings campaignId="campaign" api={api()} canManage />);
    fireEvent.click(await screen.findByRole("radio", { name: "Full" }));
    fireEvent.change(screen.getByLabelText("Director beats after each turn"), { target: { value: "7" } });
    expect(screen.getByRole("alert").textContent).toContain("0 to 5");
    expect((screen.getByRole("button", { name: "Save autonomy" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows the settings read-only to a viewer who cannot change them", async () => {
    render(<AutonomySettings campaignId="campaign" api={api()} canManage={false} />);
    const assisted = (await screen.findByRole("radio", { name: "Assisted" })) as HTMLInputElement;
    expect(assisted.closest("fieldset")?.disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Save autonomy" })).toBeNull();
    expect(screen.getByText("Only the owner or GM can change autonomy.")).toBeTruthy();
  });

  it("shows a load failure instead of controls", async () => {
    render(
      <AutonomySettings
        campaignId="campaign"
        api={api({ getCampaignAutonomy: vi.fn().mockRejectedValue(new Error("down")) })}
        canManage
      />,
    );
    expect(await screen.findByText(/could not be loaded/)).toBeTruthy();
    expect(screen.queryByRole("radio")).toBeNull();
  });
});
