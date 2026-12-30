import DatabaseDriver from "better-sqlite3";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CHARACTER_BUILDER_STANDARD_ARRAY,
  ORIGINAL_STARTER_BACKGROUND,
  ORIGINAL_STARTER_CLASS,
  ORIGINAL_STARTER_RACE,
  type CharacterBuilderAttributeScores,
} from "@velvet/contracts";
import { createRepository, MECHANICS_STARTER_CATALOG } from "../src/repo/index.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();
const at = "2035-01-01T00:00:00.000Z";
const scores = Object.fromEntries(
  ["might", "agility", "resolve", "insight", "presence", "craft"].map((key, index) => [
    key,
    CHARACTER_BUILDER_STANDARD_ARRAY[index],
  ]),
) as CharacterBuilderAttributeScores;
let sequence = 0;
const next = (label: string) => `${label}-${++sequence}`;

const openDb = () => {
  const db = new DatabaseDriver(path.join(process.env.VELVET_DATA_DIR!, "velvet.sqlite"));
  db.pragma("foreign_keys=ON");
  return db;
};

/** Mechanics campaign: pins the starter currency and item catalog so quest rewards can pay. */
function mechanicsCampaign(repo: ReturnType<typeof createRepository>, db: DatabaseDriver.Database) {
  const campaign = repo.createCampaign("local-owner", { name: next("Payout mechanics") });
  repo.installMechanicsStarterCatalog("local-owner");
  const catalogRevision = (
    db.prepare("SELECT administration_revision value FROM campaigns WHERE id=?").get(campaign.id) as { value: number }
  ).value;
  repo.configureMechanicsStarterCatalog("local-owner", campaign.id, {
    expectedRevision: catalogRevision,
    idempotencyKey: next("pins"),
  });
  const draft = repo.createCharacterDraft("local-owner", campaign.id, {
    personaId: repo.createCharacter({
      name: "Payee",
      age: 25,
      archetype: "Warden",
      boundaries: "",
      fictionalConfirmed: true,
    }).id,
    controllerPrincipalId: "local-owner",
    durability: "durable",
    allocation: { method: "standard-array", scores },
    idempotencyKey: next("draft"),
  });
  const definitions = MECHANICS_STARTER_CATALOG.definitions;
  const selected = repo.updateCharacterDraft("local-owner", draft.draft.id, {
    expectedRevision: 0,
    idempotencyKey: next("select"),
    selections: {
      race: definitions.find((x) => x.reference.kind === "race")!.reference as any,
      background: definitions.find((x) => x.reference.kind === "background")!.reference as any,
      class: definitions.find((x) => x.reference.kind === "class")!.reference as any,
      starterGrant: "kit",
    },
  } as any);
  const finalized = repo.finalizeCharacterDraft("local-owner", draft.draft.id, {
    expectedRevision: selected.draft.revision,
    idempotencyKey: next("final"),
  });
  return { campaignId: campaign.id, actorId: finalized.receipt.actorId };
}

/** Original starter campaign: has XP progression but pins no currency. */
function originalCampaign(repo: ReturnType<typeof createRepository>) {
  const campaign = repo.createCampaign("local-owner", { name: next("Payout starter") });
  repo.installOriginalStarterContent("local-owner", campaign.id);
  repo.configureOriginalStarterContent("local-owner", campaign.id);
  const persona = repo.createCharacter({
    name: "Scout",
    age: 30,
    archetype: "Scout",
    boundaries: "",
    fictionalConfirmed: true,
  });
  const actorId = repo.createOriginalStarterCampaignCharacter("local-owner", {
    campaignId: campaign.id,
    characterId: persona.id,
    controllerPrincipalId: "local-owner",
    race: ORIGINAL_STARTER_RACE.reference,
    background: ORIGINAL_STARTER_BACKGROUND.reference,
    classes: [{ class: ORIGINAL_STARTER_CLASS.reference, level: 1 }],
    attributes: [],
    proficiencies: [],
    choices: [],
  }).projection.actor.id;
  return { campaignId: campaign.id, actorId };
}

/** Creates a quest with one objective, completes it, and returns the next expected quest revision. */
function completedQuest(
  repo: ReturnType<typeof createRepository>,
  campaignId: string,
  questId: string,
  rewards: Array<{
    rewardId: string;
    kind: "xp" | "currency" | "item" | "custom";
    amount: number | null;
    label: string;
  }>,
): number {
  repo.createCampaignStorylineGraph("local-owner", campaignId, {
    storyline: {
      storylineId: `${questId}-story`,
      title: "Story",
      summary: null,
      nodes: [],
      edges: [],
      plotPoints: [],
      clues: [],
    },
    expectedRevision: 0,
    idempotencyKey: `${questId}-story`,
  });
  repo.createCampaignQuest("local-owner", campaignId, {
    quest: {
      questId,
      storylineId: `${questId}-story`,
      title: "Payout quest",
      description: "Public text",
      visibility: "public",
      journalText: "Begins.",
      objectives: [
        {
          objectiveId: "step",
          description: "Step",
          targetProgress: 1,
          dependencyObjectiveIds: [],
          visibility: "public",
        },
      ],
      rewards: rewards.map((reward) => ({ ...reward, visibility: "public" as const })),
    },
    expectedRevision: 0,
    idempotencyKey: `${questId}-create`,
  });
  repo.executeQuestCommand("local-owner", questId, {
    kind: "accept",
    expectedRevision: 1,
    idempotencyKey: `${questId}-accept`,
  });
  repo.executeQuestCommand("local-owner", questId, {
    kind: "advance-objective",
    objectiveId: "step",
    expectedRevision: 2,
    idempotencyKey: `${questId}-advance`,
  });
  return 3;
}

const claimJournal = (db: DatabaseDriver.Database, questId: string) =>
  db
    .prepare(
      `SELECT journal.text FROM quest_journal_v33 journal WHERE journal.quest_id=? AND journal.text LIKE 'Reward claimed:%'
      ORDER BY journal.occurred_at,journal.entry_id`,
    )
    .all(questId) as Array<{ text: string }>;

describe("quest reward payout", () => {
  it("credits currency and adds catalog items in the claim transaction, with exact replay", () => {
    const repo = createRepository({ dataDir: process.env.VELVET_DATA_DIR!, clock: { now: () => new Date(at) } });
    const db = openDb();
    const { campaignId, actorId } = mechanicsCampaign(repo, db);
    const waylampName = (
      MECHANICS_STARTER_CATALOG.definitions.find(
        (x) => x.reference.definitionId === "velvet:mechanics:item:waylamp",
      ) as any
    ).name as string;
    const goldSymbol = (MECHANICS_STARTER_CATALOG.definitions.find((x) => x.reference.kind === "currency") as any)
      .mechanics.symbol;
    const revision = completedQuest(repo, campaignId, "vault", [
      { rewardId: "gold", kind: "currency", amount: 30, label: "Gold" },
      { rewardId: "waylamp", kind: "item", amount: 2, label: "velvet:mechanics:item:waylamp" },
      { rewardId: "lore", kind: "custom", amount: null, label: "A map fragment" },
      { rewardId: "waylamp-name", kind: "item", amount: 1, label: `  ${waylampName.toUpperCase()} ` },
      { rewardId: "unknown-item", kind: "item", amount: 1, label: "not-a-pinned-item" },
    ]);
    const claim = (rewardId: string, expectedRevision: number) => ({
      kind: "claim-reward" as const,
      actorId,
      rewardId,
      expectedRevision,
      idempotencyKey: `claim-${rewardId}`,
    });
    const gold = repo.executeQuestCommand("local-owner", "vault", claim("gold", revision));
    const replay = repo.executeQuestCommand("local-owner", "vault", claim("gold", revision));
    expect(replay).toEqual(gold);
    const wallet = db
      .prepare("SELECT balance_minor FROM rpg_wallets_v25 WHERE campaign_id=? AND actor_id=?")
      .all(campaignId, actorId) as Array<{ balance_minor: number }>;
    expect(wallet).toEqual([{ balance_minor: 30 }]);
    expect(
      db
        .prepare(
          "SELECT count(*) count FROM rpg_currency_ledger_v25 WHERE reference_type='quest-reward' AND reference_id='vault:gold'",
        )
        .get(),
    ).toEqual({ count: 1 });

    const waylampCount = () =>
      (
        db
          .prepare(
            "SELECT coalesce(sum(quantity),0) total FROM rpg_inventory_entries_v25 WHERE campaign_id=? AND actor_id=? AND item_definition_id='velvet:mechanics:item:waylamp'",
          )
          .get(campaignId, actorId) as { total: number }
      ).total;
    // The starter kit already grants a waylamp, so assert the delta the claim adds.
    const waylampBefore = waylampCount();
    const waylamp = repo.executeQuestCommand("local-owner", "vault", claim("waylamp", revision + 1));
    expect(waylamp.quest.rewards.find((item) => item.rewardId === "waylamp")?.claimedByActorId).toBe(actorId);
    expect(waylampCount() - waylampBefore).toBe(2);

    const nameBefore = waylampCount();
    repo.executeQuestCommand("local-owner", "vault", claim("lore", revision + 2));
    repo.executeQuestCommand("local-owner", "vault", claim("unknown-item", revision + 3));
    repo.executeQuestCommand("local-owner", "vault", claim("waylamp-name", revision + 4));
    expect(waylampCount() - nameBefore).toBe(1);
    expect(
      claimJournal(db, "vault")
        .map((entry) => entry.text)
        .sort(),
    ).toEqual([
      "Reward claimed: 1 x " + waylampName.toUpperCase() + ".",
      "Reward claimed: 2 x velvet:mechanics:item:waylamp.",
      `Reward claimed: 30 ${goldSymbol}.`,
      "Reward claimed: A map fragment.",
      "Reward claimed: not-a-pinned-item (1). It could not be credited to the character sheet.",
    ]);
    expect(
      db
        .prepare("SELECT balance_minor FROM rpg_wallets_v25 WHERE campaign_id=? AND actor_id=?")
        .all(campaignId, actorId),
    ).toEqual([{ balance_minor: 30 }]);
    db.close();
    repo.close();
  });

  it("grants character XP for an xp-kind reward, and rolls back the claim when the actor has no progression", () => {
    const repo = createRepository({ dataDir: process.env.VELVET_DATA_DIR!, clock: { now: () => new Date(at) } });
    const db = openDb();
    const xpActor = mechanicsCampaign(repo, db);
    const xpRevision = completedQuest(repo, xpActor.campaignId, "trial", [
      { rewardId: "trial-xp", kind: "xp", amount: 15, label: "Trial XP" },
    ]);
    const xpTotal = (actorId: string) =>
      (
        db.prepare("SELECT total_xp FROM character_progression_v23 WHERE actor_id=?").get(actorId) as {
          total_xp: number;
        }
      ).total_xp;
    expect(xpTotal(xpActor.actorId)).toBe(0);
    repo.executeQuestCommand("local-owner", "trial", {
      kind: "claim-reward",
      actorId: xpActor.actorId,
      rewardId: "trial-xp",
      expectedRevision: xpRevision,
      idempotencyKey: "claim-trial-xp",
    });
    expect(xpTotal(xpActor.actorId)).toBe(15);
    expect(claimJournal(db, "trial").map((entry) => entry.text)).toEqual(["Reward claimed: 15 XP."]);

    // An original starter actor has no progression row and its campaign pins no currency:
    // both claims still succeed, pay nothing, and say so in the journal.
    const bare = originalCampaign(repo);
    const bareRevision = completedQuest(repo, bare.campaignId, "bare", [
      { rewardId: "bare-xp", kind: "xp", amount: 15, label: "Bare XP" },
      { rewardId: "bare-gold", kind: "currency", amount: 10, label: "Gold" },
    ]);
    for (const [index, rewardId] of ["bare-xp", "bare-gold"].entries()) {
      repo.executeQuestCommand("local-owner", "bare", {
        kind: "claim-reward",
        actorId: bare.actorId,
        rewardId,
        expectedRevision: bareRevision + index,
        idempotencyKey: `claim-${rewardId}`,
      });
    }
    expect(db.prepare("SELECT count(*) count FROM quest_reward_claims_v33 WHERE quest_id='bare'").get()).toEqual({
      count: 2,
    });
    expect(
      claimJournal(db, "bare")
        .map((entry) => entry.text)
        .sort(),
    ).toEqual([
      "Reward claimed: Bare XP (15). It could not be credited to the character sheet.",
      "Reward claimed: Gold (10). It could not be credited to the character sheet.",
    ]);
    expect(
      db.prepare("SELECT count(*) count FROM rpg_currency_ledger_v25 WHERE reference_id='bare:bare-gold'").get(),
    ).toEqual({ count: 0 });
    db.close();
    repo.close();
  });

  it("rolls back the claim, payout and journal on an unexpected database error, and can be retried", () => {
    const repo = createRepository({ dataDir: process.env.VELVET_DATA_DIR!, clock: { now: () => new Date(at) } });
    const db = openDb();
    const { campaignId, actorId } = mechanicsCampaign(repo, db);
    const revision = completedQuest(repo, campaignId, "rollback", [
      { rewardId: "rb-gold", kind: "currency", amount: 9, label: "Rollback gold" },
    ]);
    db.exec(
      "CREATE TRIGGER rb_wallet_boom BEFORE INSERT ON rpg_wallets_v25 BEGIN SELECT RAISE(ABORT,'payout boom'); END",
    );
    const claim = {
      kind: "claim-reward" as const,
      actorId,
      rewardId: "rb-gold",
      expectedRevision: revision,
      idempotencyKey: "claim-rb-gold",
    };
    expect(() => repo.executeQuestCommand("local-owner", "rollback", claim)).toThrow(/payout boom/);
    expect(db.prepare("SELECT count(*) count FROM quest_reward_claims_v33 WHERE quest_id='rollback'").get()).toEqual({
      count: 0,
    });
    expect(claimJournal(db, "rollback")).toEqual([]);
    expect(
      db.prepare("SELECT count(*) count FROM rpg_currency_ledger_v25 WHERE reference_id='rollback:rb-gold'").get(),
    ).toEqual({
      count: 0,
    });
    db.exec("DROP TRIGGER rb_wallet_boom");
    repo.executeQuestCommand("local-owner", "rollback", claim);
    expect(claimJournal(db, "rollback").map((entry) => entry.text)).toEqual([
      `Reward claimed: 9 ${(MECHANICS_STARTER_CATALOG.definitions.find((x) => x.reference.kind === "currency") as any).mechanics.symbol}.`,
    ]);
    db.close();
    repo.close();
  });
});
