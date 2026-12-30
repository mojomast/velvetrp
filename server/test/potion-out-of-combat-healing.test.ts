// An out-of-combat consume of a healing potion must heal the drinker in the same transaction as the
// removal. Autopilot commits the consume with no confirmation, so a no-effect removal wasted the potion.
import DatabaseDriver from "better-sqlite3";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { adventureInventoryPublicReceiptSchema, campaignHistoryHttpPublicReceiptSchema } from "@velvet/contracts";
import { buildApp } from "../src/app.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { useTmpDataDir } from "./helpers.js";
import {
  clearR8Flags,
  enableR8Flags,
  fakeProvider,
  playR8Turn,
  startQuickAdventure,
  type R8Ids,
} from "./r8-http-harness.js";

process.env.NODE_ENV = "test";
useTmpDataDir();
afterEach(() => {
  clearR8Flags();
  closeRepo();
});

function database() {
  return new DatabaseDriver(path.join(process.env.VELVET_DATA_DIR!, "velvet.sqlite"));
}
function health(ids: R8Ids) {
  const db = database();
  const row = db
    .prepare("SELECT current,max FROM rpg_actor_resources WHERE campaign_id=? AND actor_id=? AND name='health'")
    .get(ids.campaignId, ids.actorId) as { current: number; max: number };
  db.close();
  return row;
}

async function drink(wound: (max: number) => number, narrate = (_label: string) => "You tip the vial back.") {
  enableR8Flags();
  // Which held potion is drunk depends on hashed candidate ids, so the narrator names the one in its facts.
  let label = "";
  const fake = fakeProvider({ narrate: () => narrate(label) });
  const app = buildApp({
    adventureAgentDependencies: {
      ...fake.dependencies,
      complete: (input) => {
        label = JSON.stringify(input.messages).match(/You consume 1 (Potion[^;"\\]*);/)?.[1] ?? label;
        return fake.dependencies.complete(input);
      },
    },
  });
  const ids = await startQuickAdventure(app, "autopilot");
  const db = database();
  db.prepare("UPDATE rpg_actor_resources SET current=? WHERE campaign_id=? AND actor_id=? AND name='health'").run(
    wound(health(ids).max),
    ids.campaignId,
    ids.actorId,
  );
  db.close();
  const before = health(ids);
  const turn = await playR8Turn(app, ids, "I drink a healing potion.");
  expect(turn.turn.state, JSON.stringify(turn)).toBe("completed");
  const repo = createRepository();
  const receipt = repo.getAdventureInventoryPublicReceipt("local-owner", ids.campaignId, turn.receipts[0]!.commandId)!;
  return { app, ids, repo, turn, receipt, before, after: health(ids) };
}

describe("out-of-combat healing potion", () => {
  it("heals by a server roll in autopilot and does not heal again on replay", async () => {
    const run = await drink(() => 1);
    const healing = run.receipt.healing!;
    expect(healing.rolled).toBeGreaterThan(0);
    expect(healing.applied).toBe(Math.min(healing.rolled, run.before.max - 1));
    expect(healing.healthBefore).toBe(1);
    expect(healing.healthAfter).toBe(run.after.current);
    expect(run.after.current).toBe(1 + healing.applied);
    expect(run.turn.narrationStatus.text).toBeTruthy();

    const db = database();
    const execution = db
      .prepare("SELECT turn_id,proposal_id FROM adventure_inventory_executions_v55 WHERE campaign_id=?")
      .get(run.ids.campaignId) as { turn_id: string; proposal_id: string };
    db.close();
    const replay = run.repo.executeAdventureInventoryProposal("local-owner", execution.turn_id, execution.proposal_id);
    expect(replay.receipt).toEqual(run.receipt);
    expect(health(run.ids)).toEqual(run.after);

    const history = await run.app.inject({
      method: "GET",
      url: `/api/rpg/v1/campaigns/${run.ids.campaignId}/commands/${run.turn.receipts[0]!.commandId}/receipt`,
    });
    expect(history.statusCode, history.body).toBe(200);
    expect(history.json().receipt.healing).toEqual(healing);
    run.repo.close();
  });

  it("caps at max health and lets narration state the applied amount", async () => {
    const run = await drink(
      (max) => max - 1,
      (label) => `You drink the ${label} and regain 1 hit points.`,
    );
    expect(run.receipt.healing).toMatchObject({ applied: 1, healthAfter: run.before.max });
    expect(run.after.current).toBe(run.before.max);
    expect(run.turn.narrationStatus.text).toContain("regain 1 hit points");
    run.repo.close();
  });

  it("rejects narration that overstates the healing", async () => {
    const run = await drink(
      (max) => max - 1,
      (label) => `You drink the ${label} and regain 50 hit points.`,
    );
    expect(run.turn.narrationStatus.text).not.toContain("50");
    expect(run.turn.narrationStatus.text).toContain("restores 1 hit points");
    run.repo.close();
  });

  it("is still allowed at full health, heals nothing and says so", async () => {
    const run = await drink((max) => max);
    expect(run.receipt.healing).toMatchObject({ applied: 0, healthBefore: run.before.max });
    expect(run.after).toEqual(run.before);
    expect(run.turn.narrationStatus.text).toBeTruthy();
    run.repo.close();
  });

  it("still parses stored receipts that have no healing field", () => {
    const old = {
      itemLabel: "Potion of Healing",
      action: "consume",
      quantity: 1,
      slot: null,
      recipient: null,
      revisionBefore: 1,
      revisionAfter: 2,
      occurredAt: "2035-01-01T00:00:00.000Z",
    };
    expect(adventureInventoryPublicReceiptSchema.parse(old)).toEqual(old);
    expect(campaignHistoryHttpPublicReceiptSchema.parse({ kind: "inventory", ...old })).not.toHaveProperty("healing");
  });
});
