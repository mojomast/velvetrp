import DatabaseDriver from "better-sqlite3";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { orchestrateAdventureTurn } from "../src/agent/adventureOrchestrator.js";
import { defaultHarnessSettings, defaultProviderSettings } from "../src/defaults.js";
import { useTmpDataDir } from "./helpers.js";

process.env.NODE_ENV = "test";
useTmpDataDir();
const FLAGS = ["FEATURE_RPG_CAMPAIGN", "FEATURE_RPG_MECHANICS", "FEATURE_RPG_COMBAT"] as const;
const OWNER = "local-owner";
beforeEach(() => {
  for (const flag of FLAGS) process.env[flag] = "true";
});
afterEach(() => {
  for (const flag of FLAGS) delete process.env[flag];
  closeRepo();
});

type App = ReturnType<typeof buildApp>;
type Combat = {
  revision: number;
  currentCombatant: string | null;
  combatants: Array<{ combatantId: string; kind: string; team: string; status: string; hitPoints: number }>;
  legalActions?: Array<{ legalActionId: string; kind: string; targetIds?: string[] }>;
};

/** Plays one running combat to its end through the public commands. */
async function finish(app: App, combatId: string) {
  for (let step = 0; step < 400; step += 1) {
    const combat = (await app.inject({ method: "GET", url: `/api/rpg/v1/combats/${combatId}` })).json() as Combat;
    const standing = (team: string) =>
      combat.combatants.some((c) => c.team === team && c.status === "active" && c.hitPoints > 0);
    if (!standing("enemies") || !standing("allies") || combat.currentCombatant === null) return combat;
    const current = combat.combatants.find((c) => c.combatantId === combat.currentCombatant);
    const actions = combat.legalActions ?? [];
    const attack = actions.find((a) => a.kind === "attack" && (a.targetIds?.length ?? 0) > 0);
    const chosen = attack ?? actions.find((a) => a.kind === "end-turn");
    const response =
      current?.kind === "actor"
        ? await app.inject({
            method: "POST",
            url: `/api/rpg/v1/combats/${combatId}/action-commands`,
            payload: {
              legalActionId: chosen!.legalActionId,
              targetIds: chosen === attack ? attack!.targetIds!.slice(0, 1) : [],
              choices: [],
              expectedRevision: combat.revision,
              idempotencyKey: `improv-act-${step}`,
            },
          })
        : await app.inject({
            method: "POST",
            url: `/api/rpg/v1/combats/${combatId}/enemy-turn-commands`,
            payload: { expectedRevision: combat.revision, idempotencyKey: `improv-enemy-${step}` },
          });
    expect(response.statusCode, response.body).toBe(200);
  }
  throw new Error("combat loop did not settle");
}

describe("Quick adventure improvised combat", () => {
  it("lets a player attack start a fight while the prepared encounter waits, then starts that one too", async () => {
    const app = buildApp();
    try {
      const created = await app.inject({
        method: "POST",
        url: "/api/rpg/v1/quick-adventures",
        payload: { idempotencyKey: "improvised-fight" },
      });
      expect(created.statusCode, created.body).toBe(201);
      const ids = created.json() as { campaignId: string; sessionId: string; actorId: string };
      const repo = createRepository();
      const prepared = repo.listEncounters(OWNER, ids.campaignId)!;
      expect(prepared.map((e) => e.status)).toEqual(["preparing"]);

      const timeline = new DatabaseDriver(path.join(process.env.VELVET_DATA_DIR!, "velvet.sqlite"), {
        readonly: true,
      });
      const { active_timeline_id: timelineId } = timeline
        .prepare("SELECT active_timeline_id FROM campaigns WHERE id=?")
        .get(ids.campaignId) as { active_timeline_id: string };
      timeline.close();
      const declare = async (declaration: string, key: string) => {
        const turn = repo.createAdventureTurn(OWNER, {
          campaignId: ids.campaignId,
          sessionId: ids.sessionId,
          actorId: ids.actorId,
          timelineId,
          declaration,
          expectedCampaignRevision: repo.getCampaignAdministration(OWNER, ids.campaignId)!.revision,
          idempotencyKey: key,
        });
        return orchestrateAdventureTurn(repo, turn.turnId, {
          complete: async () => ({
            message: { role: "assistant", content: "", toolCalls: [] },
            usage: null,
            model: { requestedModel: "fixture", responseModel: "fixture" },
          }),
          getProvider: async () => ({ ...defaultProviderSettings(), model: "fixture" }),
          getHarness: async () => defaultHarnessSettings(),
          now: () => new Date(),
        });
      };
      const npcs = () =>
        repo
          .listCombatInitiationCandidates(OWNER, ids.campaignId, ids.sessionId, ids.actorId)
          .filter((c) => c.kind === "npc");
      // Nobody else stands at the opening location, so nobody there can be attacked.
      expect(npcs()).toEqual([]);
      await declare("I travel to The Steps", "improvised-travel");
      const target = npcs()[0]!;
      expect(target).toBeDefined();
      const result = await declare(`I draw my sword and attack ${target.name}`, "improvised-turn");
      expect(result.hold?.reason).not.toBe("combat-refused");

      const encounters = repo.listEncounters(OWNER, ids.campaignId)!;
      // The companion travels along and joins in, so a lucky blow can already have won it.
      const fight = encounters.find((e) => e.encounterId !== prepared[0]!.encounterId)!;
      expect(fight).toBeDefined();
      expect(encounters.find((e) => e.encounterId === prepared[0]!.encounterId)).toEqual(prepared[0]);

      const final = await finish(app, fight.encounterId);
      if (
        repo.listEncounters(OWNER, ids.campaignId)!.find((e) => e.encounterId === fight.encounterId)!.status ===
        "active"
      ) {
        const ended = await app.inject({
          method: "POST",
          url: `/api/rpg/v1/combats/${fight.encounterId}/end-commands`,
          payload: { expectedRevision: final.revision, idempotencyKey: "improvised-end" },
        });
        expect(ended.statusCode, ended.body).toBe(200);
      }

      // The improvised fight really hurts. A downed hero still cannot open the prepared fight, so
      // the party recovers first; the prepared snapshot then picks up the recovered health.
      const revisions = new DatabaseDriver(path.join(process.env.VELVET_DATA_DIR!, "velvet.sqlite"), {
        readonly: true,
      });
      const revision = revisions
        .prepare("SELECT revision FROM rpg_m15_mutation_revisions_v25 WHERE campaign_id=? AND actor_id=?")
        .get(ids.campaignId, ids.actorId) as { revision: number } | undefined;
      revisions.close();
      repo.mutateActorResource(OWNER, {
        type: "set_actor_resource",
        campaignId: ids.campaignId,
        actorId: ids.actorId,
        resourceId: "health",
        current: 9,
        expectedRevision: revision?.revision ?? 0,
        idempotencyKey: "improvised-recovery",
      });

      const started = await app.inject({
        method: "POST",
        url: `/api/rpg/v1/encounters/${prepared[0]!.encounterId}/start-commands`,
        payload: { expectedRevision: prepared[0]!.revision, idempotencyKey: "improvised-prepared-start" },
      });
      expect(started.statusCode, started.body).toBe(200);
      const combat = (
        await app.inject({ method: "GET", url: `/api/rpg/v1/combats/${prepared[0]!.encounterId}` })
      ).json() as Combat;
      expect(combat.currentCombatant).not.toBeNull();
      expect(combat.combatants.map((c) => c.hitPoints)).toContain(9);
    } finally {
      await app.close();
    }
  }, 240_000);
});
