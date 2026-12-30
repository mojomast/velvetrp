import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { dmFixture } from "./fixtures/dmCampaign.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();

afterEach(() => {
  delete process.env.FEATURE_RPG_CAMPAIGN;
  delete process.env.FEATURE_RPG_MECHANICS;
});

describe("autonomy routes", () => {
  it("reads and updates autonomy and projects world state", async () => {
    const f = await dmFixture(false);
    f.repo.close();
    closeRepo();
    process.env.FEATURE_RPG_CAMPAIGN = "true";
    process.env.FEATURE_RPG_MECHANICS = "true";
    const app = await buildApp({ campaignRepositoryFactory: () => createRepository(f.options) });
    try {
      const url = `/api/rpg/v1/campaigns/${f.campaign.id}/autonomy`;
      expect((await app.inject({ method: "GET", url })).json()).toEqual({
        campaignId: f.campaign.id,
        level: "assisted",
        maxBeatsPerTurn: 1,
        revision: 0,
        updatedAt: null,
      });
      const payload = { level: "autopilot", maxBeatsPerTurn: 2, expectedRevision: 0 };
      const updated = await app.inject({ method: "PUT", url, payload });
      expect(updated.statusCode).toBe(200);
      expect(updated.json()).toMatchObject({ level: "autopilot", revision: 1 });
      const stale = await app.inject({ method: "PUT", url, payload });
      expect(stale.statusCode).toBe(409);
      expect(stale.json().code).toBe("RPG_AUTONOMY_STALE");
      expect((await app.inject({ method: "PUT", url, payload: { level: "x" } })).statusCode).toBe(400);

      const state = await app.inject({
        method: "GET",
        url: `/api/rpg/v1/campaigns/${f.campaign.id}/rooms/${f.session.id}/world-state`,
      });
      expect(state.statusCode).toBe(200);
      expect(state.json()).toEqual({
        facts: [],
        statuses: [],
        clocks: [],
        recentSummaries: [],
        time: { day: 1, clock: "08:00", words: "early morning", phase: "day" },
      });
      const story = (campaign: string) =>
        app.inject({ method: "GET", url: `/api/rpg/v1/campaigns/${campaign}/rooms/${f.session.id}/story-so-far` });
      expect((await story(f.campaign.id)).json()).toEqual({ story: null });
      expect((await story("nope")).statusCode).toBe(404);
      expect((await app.inject({ method: "GET", url: "/api/rpg/v1/campaigns/nope/autonomy" })).statusCode).toBe(404);

      delete process.env.FEATURE_RPG_MECHANICS;
      expect((await app.inject({ method: "GET", url })).statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
