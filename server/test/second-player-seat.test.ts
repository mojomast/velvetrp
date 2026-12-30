import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { defaultHarnessSettings, defaultProviderSettings } from "../src/defaults.js";
import { createSessionCookie } from "../src/http/requestPrincipal.js";
import type { ProviderCompletionInput } from "../src/provider/index.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { getRepositoryDatabase } from "../src/repo/repoContext.js";
import { useTmpDataDir } from "./helpers.js";

process.env.NODE_ENV = "test";
useTmpDataDir();
const SETTINGS = {
  FEATURE_RPG_CAMPAIGN: "true",
  FEATURE_RPG_MECHANICS: "true",
  FEATURE_RPG_COMBAT: "true",
  VELVET_SESSION_SECRET: "a-secret-for-this-test-only",
};
beforeEach(() => {
  Object.assign(process.env, SETTINGS);
});
afterEach(() => {
  for (const name of Object.keys(SETTINGS)) delete process.env[name];
  closeRepo();
});

/** Lets everything happen and says one fixed sentence. */
const complete = async (input: ProviderCompletionInput) => {
  const named = (name: string) => (input.tools ?? []).some((tool) => tool.name === name);
  const call = named("submit_attempt_ruling")
    ? {
        name: "submit_attempt_ruling",
        arguments: JSON.stringify({
          kind: "conversation",
          summary: "You talk.",
          reason: "",
          steps: null,
          check: null,
          effectsOnSuccess: [],
          effectsOnFailure: [],
        }),
      }
    : named("submit_adventure_narration")
      ? { name: "submit_adventure_narration", arguments: JSON.stringify({ narration: "The crews look up at you." }) }
      : null;
  return {
    message: {
      role: "assistant" as const,
      content: call ? null : "",
      toolCalls: call ? [{ id: "call", ...call }] : [],
    },
    usage: null,
    model: { requestedModel: "fixture", responseModel: "fixture" },
  };
};

describe("a second signed-in player", () => {
  it("is answered beside other people, and is remembered for the blow they strike", async () => {
    const app = buildApp({
      adventureAgentDependencies: {
        complete,
        getProvider: async () => ({ ...defaultProviderSettings(), model: "fixture" }),
        getHarness: async () => defaultHarnessSettings(),
        now: () => new Date(),
      } as never,
    });
    try {
      const created = await app.inject({
        method: "POST",
        url: "/api/rpg/v1/quick-adventures",
        payload: { idempotencyKey: "second-player" },
      });
      const { campaignId, sessionId, actorId } = created.json() as Record<
        "campaignId" | "sessionId" | "actorId",
        string
      >;
      const db = getRepositoryDatabase();
      db.prepare("INSERT INTO principals(id,display_name,is_local) VALUES('player-two','Second player',0)").run();
      db.prepare("INSERT INTO campaign_memberships VALUES(?,'player-two','player',?)").run(
        campaignId,
        new Date().toISOString(),
      );
      db.prepare("UPDATE campaign_actor_private_state SET controller_principal_id='player-two' WHERE actor_id=?").run(
        actorId,
      );
      const cookie = createSessionCookie("player-two").split(";")[0]!;
      let count = 0;
      const say = async (declaration: string) => {
        const administration = createRepository().getCampaignAdministration("local-owner", campaignId)!;
        const response = await app.inject({
          method: "POST",
          url: "/api/rpg/v1/adventure-turns/stream",
          headers: { "content-type": "application/json", accept: "text/event-stream", cookie },
          payload: {
            campaignId,
            sessionId,
            actorId,
            declaration,
            expectedRevision: administration.revision,
            idempotencyKey: `second-${++count}`,
          },
        });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.body).toContain("event: terminal");
        return response.body;
      };
      await say("I travel to The Steps");
      expect(await say("I ask the crews how their night was")).toContain("The crews look up at you.");

      const target = db
        .prepare(
          `SELECT npc.npc_id id,npc.public_name name FROM campaign_npc_presence_v43 here
          JOIN campaign_npcs_v28 npc USING(campaign_id,npc_id)
          JOIN campaign_actor_locations_v28 at ON at.campaign_id=here.campaign_id AND at.session_id=here.session_id
            AND at.location_id=here.location_id
          WHERE here.campaign_id=? AND at.actor_id=? AND here.state='present' ORDER BY npc.npc_id LIMIT 1`,
        )
        .get(campaignId, actorId) as { id: string; name: string };
      await say(`I attack ${target.name}`);
      expect(
        db
          .prepare("SELECT trust FROM campaign_npc_relationships_v32 WHERE campaign_id=? AND npc_id=? AND actor_id=?")
          .get(campaignId, target.id, actorId),
      ).toMatchObject({ trust: expect.any(Number) });
    } finally {
      await app.close();
    }
  });
});
