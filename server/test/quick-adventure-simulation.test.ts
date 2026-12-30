// Win rate of the Quick adventure's prepared fight over many fixed seeds, so a change to enemy tactics
// cannot quietly make the first fight a new player meets much harder.
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import DatabaseDriver from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { useTmpDataDir } from "./helpers.js";

process.env.NODE_ENV = "test";
useTmpDataDir();
const FLAGS = ["FEATURE_RPG_CAMPAIGN", "FEATURE_RPG_MECHANICS", "FEATURE_RPG_COMBAT"] as const;
beforeEach(() => {
  for (const flag of FLAGS) process.env[flag] = "true";
});
afterEach(() => {
  for (const flag of FLAGS) delete process.env[flag];
  closeRepo();
});

const OWNER = "local-owner";
const SEEDS = 80;
/** Measured by this same simulation before enemy temperament and morale (commit f028906). */
const BASELINE_WINS = 80;
const BASELINE_HERO_HEALTH = 0.96;
/**
 * Random ids decide ties and places, so the average moves between runs. With distance rules, six runs gave
 * 0.929 to 0.958 (mean 0.943) and one CI run 0.908; the floor leaves room for that and still catches a real change.
 */
const HEALTH_MARGIN = 0.07;

function seeded(seed: number) {
  let state = seed >>> 0;
  return {
    integer: (min: number, max: number) => {
      state = (state + 0x6d2b79f5) >>> 0;
      let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
      mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
      return min + Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296) * (max - min));
    },
  };
}

describe("Quick adventure simulation", () => {
  it("is not meaningfully harder than the baseline", async () => {
    const app = buildApp();
    const created = await app.inject({
      method: "POST",
      url: "/api/rpg/v1/quick-adventures",
      payload: { idempotencyKey: "simulation" },
    });
    expect(created.statusCode, created.body).toBe(201);
    const { campaignId } = created.json() as { campaignId: string };
    await app.close();
    const file = path.join(process.env.VELVET_DATA_DIR!, "velvet.sqlite");
    closeRepo();
    const encounter = createRepository().listEncounters(OWNER, campaignId)![0]!;
    const prepared = `${file}.prepared`;
    const source = new DatabaseDriver(file);
    source.prepare("VACUUM INTO ?").run(prepared);
    source.close();

    const home = process.env.VELVET_DATA_DIR!;
    let wins = 0,
      surrenders = 0,
      health = 0,
      downed = 0;
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      // Every seed fights the same prepared encounter in its own copy of the database.
      const dataDir = mkdtempSync(path.join(tmpdir(), "velvet-sim-"));
      copyFileSync(prepared, path.join(dataDir, "velvet.sqlite"));
      process.env.VELVET_DATA_DIR = dataDir;
      const repo = createRepository({ rng: seeded(seed) });
      let combat = repo.startEncounter(OWNER, encounter.encounterId, {
        expectedRevision: encounter.revision,
        idempotencyKey: "start",
      }).combat;
      for (let step = 0; step < 200 && combat.round <= 30; step += 1) {
        const status = repo.listEncounters(OWNER, campaignId)![0]!.status;
        const standing = (team: string) =>
          combat.combatants.some((value: any) => value.team === team && value.status === "active");
        if (status !== "active") {
          surrenders += 1;
          wins += 1;
          break;
        }
        if (!standing("enemies")) {
          wins += 1;
          break;
        }
        if (!standing("allies")) break;
        const command = { expectedRevision: combat.revision, idempotencyKey: `step-${step}` };
        const current: any = combat.combatants.find((value: any) => value.combatantId === combat.currentCombatant);
        if (current.kind === "actor") {
          const attack = combat.legalActions.find((value) => value.kind === "attack" && value.targetIds.length > 0);
          const fallback = combat.legalActions.find((value) =>
            ["death-save", "end-turn"].includes(value.legalActionId),
          )!;
          repo.resolveCombatAction(OWNER, combat.combatId, {
            ...command,
            legalActionId: (attack ?? fallback).legalActionId,
            targetIds: attack ? attack.targetIds.slice(0, 1) : [],
            choices: [] as [],
          });
        } else repo.executeCombatEnemyTurn(OWNER, combat.combatId, command);
        combat = repo.getCombatState(OWNER, combat.combatId)!;
      }
      const allies = combat.combatants.filter((value: any) => value.team === "allies");
      const sum = (key: "hitPoints" | "maximumHitPoints") =>
        allies.reduce((total: number, value: any) => total + value[key], 0);
      health += sum("hitPoints") / sum("maximumHitPoints");
      downed += allies.filter((value: any) => value.status !== "active").length;
      closeRepo();
      rmSync(dataDir, { recursive: true, force: true });
    }
    process.env.VELVET_DATA_DIR = home;
    console.log(
      `quick adventure: ${wins}/${SEEDS} wins, ${surrenders} by surrender, ` +
        `hero health left ${(health / SEEDS).toFixed(3)}, heroes down ${downed}`,
    );
    expect(wins / SEEDS).toBeGreaterThanOrEqual(BASELINE_WINS / SEEDS - 0.04);
    expect(health / SEEDS).toBeGreaterThanOrEqual(BASELINE_HERO_HEALTH - HEALTH_MARGIN);
  }, 600_000);
});
