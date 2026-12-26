import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CampaignAdministrationHttpResponse,
  CampaignHistoryHttpCheckpoint,
  CampaignHistoryHttpTimelinesResponse,
} from "@velvet/contracts";
import { ApiError } from "../../../api";
import { CampaignRewindPanel, relativeTime, type CampaignRewindApi } from "./CampaignRewindPanel";

const ACTIVE = "timeline-active";
const EARLIER = "timeline-earlier";
const NOW = Date.parse("2030-01-02T12:00:00.000Z");

function checkpoint(id: string, label: string, createdAt: string, timelineId = ACTIVE): CampaignHistoryHttpCheckpoint {
  return { id, timelineId, timelineRevision: 7, label, createdAt };
}

const checkpoints = [
  checkpoint("cp-old", "Before the bridge", "2030-01-01T12:00:00.000Z"),
  checkpoint("cp-new", "Quiet inn", "2030-01-02T11:00:00.000Z"),
  checkpoint("cp-earlier", "Old branch", "2029-12-31T12:00:00.000Z", EARLIER),
];

const timelines: CampaignHistoryHttpTimelinesResponse = {
  activeTimelineId: ACTIVE,
  timelines: [
    {
      id: ACTIVE,
      parentTimelineId: null,
      forkedFromRevision: null,
      revision: 7,
      createdAt: "2029-01-01T00:00:00.000Z",
      active: true,
    },
    {
      id: EARLIER,
      parentTimelineId: null,
      forkedFromRevision: null,
      revision: 3,
      createdAt: "2029-01-01T00:00:00.000Z",
      active: false,
    },
  ],
};

function administration(revision = 7): CampaignAdministrationHttpResponse {
  return { campaign: { id: "campaign", revision, actorRole: "gm" } } as unknown as CampaignAdministrationHttpResponse;
}

function restoreResponse(label: string) {
  return {
    checkpointId: "cp-new",
    timeline: {
      id: "timeline-restored",
      parentTimelineId: ACTIVE,
      forkedFromRevision: 7,
      revision: 7,
      createdAt: "2030-01-02T12:00:00.000Z",
      active: true,
    },
    restored: ["Quest and story progress"],
    notRestored: [`Not rewound after ${label}`],
    receipt: {},
  };
}

function makeApi(overrides: Partial<CampaignRewindApi> = {}): CampaignRewindApi {
  return {
    getAdministration: vi.fn().mockResolvedValue(administration()),
    listTimelines: vi.fn().mockResolvedValue(timelines),
    listCheckpoints: vi.fn().mockResolvedValue({ checkpoints }),
    createCheckpoint: vi.fn().mockResolvedValue({ checkpoint: checkpoints[1], receipt: {} }),
    restoreCheckpoint: vi.fn().mockImplementation(async () => restoreResponse("restore")),
    ...overrides,
  } as unknown as CampaignRewindApi;
}

function renderPanel(api: CampaignRewindApi, props: { blockedReason?: string | null; onRestored?: () => void } = {}) {
  return render(
    <CampaignRewindPanel
      campaignId="campaign"
      api={api}
      blockedReason={props.blockedReason ?? null}
      onRestored={props.onRestored ?? vi.fn()}
    />,
  );
}

describe("CampaignRewindPanel", () => {
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("lists rewind points newest first with plain labels, timeline and relative time", async () => {
    renderPanel(makeApi());
    const list = await screen.findByRole("list", { name: "Rewind points" });
    const items = within(list).getAllByRole("listitem");
    expect(items.map((item) => item.querySelector("strong")?.textContent)).toEqual([
      "Quiet inn",
      "Before the bridge",
      "Old branch",
    ]);
    expect(items[0]!.textContent).toContain("Current timeline");
    expect(items[0]!.textContent).toContain("1 hour ago");
    expect(items[2]!.textContent).toContain("Earlier timeline");
  });

  it("formats relative time in plain words and falls back to a date beyond thirty days", () => {
    expect(relativeTime("2030-01-02T11:00:00.000Z", NOW)).toBe("1 hour ago");
    expect(relativeTime("2030-01-02T12:00:30.000Z", NOW)).toBe("just now");
    expect(relativeTime("2029-01-02T12:00:00.000Z", NOW)).toBe(
      new Date("2029-01-02T12:00:00.000Z").toLocaleDateString(),
    );
  });

  it("saves a point here with the active timeline and a stable key that a retry reuses", async () => {
    const api = makeApi({
      createCheckpoint: vi
        .fn()
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockResolvedValueOnce({ checkpoint: checkpoints[1], receipt: {} }),
    });
    renderPanel(api);
    await screen.findByRole("list", { name: "Rewind points" });
    fireEvent.change(screen.getByRole("textbox", { name: "Point label" }), { target: { value: "  Dock gate  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save a point here" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("alert").textContent).toMatch(/status is unknown/);

    fireEvent.click(screen.getByRole("button", { name: "Save a point here" }));
    await waitFor(() => expect(api.createCheckpoint).toHaveBeenCalledTimes(2));
    const first = vi.mocked(api.createCheckpoint).mock.calls[0]![1];
    const second = vi.mocked(api.createCheckpoint).mock.calls[1]![1];
    expect(first).toEqual({
      label: "Dock gate",
      timelineId: ACTIVE,
      timelineRevision: 7,
      expectedRevision: 7,
      idempotencyKey: expect.stringMatching(/^rewind-save-/),
    });
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Saved a point here: “Dock gate”."));
  });

  it("disables saving and reviewing while blocked and states the reason", async () => {
    renderPanel(makeApi(), { blockedReason: "A fight is in progress. Finish the encounter before rewinding." });
    await screen.findByRole("list", { name: "Rewind points" });
    expect(screen.getByText(/A fight is in progress/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save a point here" }).hasAttribute("disabled")).toBe(true);
    for (const button of screen.getAllByRole("button", { name: /Review rewind to/ })) {
      expect(button.hasAttribute("disabled")).toBe(true);
    }
  });

  it("explains what goes back and what does not before any rewind is sent", async () => {
    const api = makeApi();
    renderPanel(api);
    await screen.findByRole("list", { name: "Rewind points" });
    fireEvent.click(screen.getByRole("button", { name: "Review rewind to Quiet inn" }));
    const dialog = screen.getByRole("region", { name: "Rewind to “Quiet inn”?" });
    expect(document.activeElement?.textContent).toBe("Rewind to “Quiet inn”?");
    expect(within(dialog).getByText("What goes back")).toBeTruthy();
    expect(within(dialog).getByText("Quest and story progress")).toBeTruthy();
    expect(within(dialog).getByText("What does not go back")).toBeTruthy();
    expect(within(dialog).getByText(/set aside, not erased/)).toBeTruthy();
    expect(api.restoreCheckpoint).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("region", { name: "Rewind to “Quiet inn”?" })).toBeNull();
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Review rewind to Quiet inn"));
  });

  it("sends one confirmed rewind, reloads through onRestored once and announces it once", async () => {
    const api = makeApi();
    const onRestored = vi.fn();
    renderPanel(api, { onRestored });
    await screen.findByRole("list", { name: "Rewind points" });
    fireEvent.click(screen.getByRole("button", { name: "Review rewind to Quiet inn" }));
    fireEvent.click(screen.getByRole("button", { name: "Rewind to this point" }));
    await waitFor(() => expect(onRestored).toHaveBeenCalledTimes(1));
    expect(api.restoreCheckpoint).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.restoreCheckpoint).mock.calls[0]![1]).toEqual({
      checkpointId: "cp-new",
      expectedRevision: 7,
      idempotencyKey: expect.stringMatching(/^rewind-restore-/),
    });
    expect(screen.getByRole("status").textContent).toBe(
      "Rewound to “Quiet inn”. The current story line is set aside as an earlier timeline.",
    );
    expect(screen.getByText("Not rewound after restore")).toBeTruthy();
  });

  it("refreshes after a conflict and does not retry the rewind", async () => {
    const api = makeApi({
      restoreCheckpoint: vi.fn().mockRejectedValue(new ApiError(409, "stale")),
    });
    const onRestored = vi.fn();
    renderPanel(api, { onRestored });
    await screen.findByRole("list", { name: "Rewind points" });
    const reads = vi.mocked(api.getAdministration).mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Review rewind to Quiet inn" }));
    fireEvent.click(screen.getByRole("button", { name: "Rewind to this point" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("alert").textContent).toMatch(/nothing was rewound/);
    await waitFor(() => expect(api.getAdministration).toHaveBeenCalledTimes(reads + 1));
    expect(api.restoreCheckpoint).toHaveBeenCalledTimes(1);
    expect(onRestored).not.toHaveBeenCalled();
    expect(screen.queryByRole("region", { name: /Rewind to/ })).toBeNull();
  });

  it("offers Try again after an unknown outcome and reuses the same restore request", async () => {
    const api = makeApi({
      restoreCheckpoint: vi
        .fn()
        .mockRejectedValueOnce(new ApiError(500, "lost"))
        .mockImplementationOnce(async () => restoreResponse("retry")),
    });
    const onRestored = vi.fn();
    renderPanel(api, { onRestored });
    await screen.findByRole("list", { name: "Rewind points" });
    fireEvent.click(screen.getByRole("button", { name: "Review rewind to Quiet inn" }));
    fireEvent.click(screen.getByRole("button", { name: "Rewind to this point" }));
    await screen.findByRole("alert");
    expect(onRestored).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(onRestored).toHaveBeenCalledTimes(1));
    const [firstCall, secondCall] = vi.mocked(api.restoreCheckpoint).mock.calls;
    expect(secondCall![1].idempotencyKey).toBe(firstCall![1].idempotencyKey);
    expect(api.restoreCheckpoint).toHaveBeenCalledTimes(2);
  });

  it("shows a plain load failure instead of an empty list", async () => {
    renderPanel(makeApi({ listCheckpoints: vi.fn().mockRejectedValue(new Error("down")) }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/could not be loaded/);
    expect(screen.queryByRole("button", { name: "Save a point here" })).toBeNull();
  });
});
