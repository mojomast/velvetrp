import { describe, expect, it } from "vitest";
import { advanceCombat, combatFacts } from "../src/autonomy/autopilot.js";
import { closeRepo, createRepository, SRD_5_1_STARTER_CATALOG } from "../src/repo/index.js";
import { enemyTemperament, fallChance } from "../src/repo/encounter/enemyTactics.js";
import { AT, OWNER, releaseSkirmishes, skirmish } from "./fixtures/skirmish.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();
releaseSkirmishes();
const fixture = skirmish;

describe("enemy temperament", () => {
  it("classifies pinned templates", () => {
    expect(["wolf", "skeleton", "wight", "goblin", "bandit-captain", "ogre"].map(enemyTemperament)).toEqual([
      "beast",
      "mindless",
      "undead",
      "cunning",
      "leader",
      "brute",
    ]);
  });

  it("computes the chance of a target falling", () => {
    const step = {
      abilityId: "a",
      label: "a",
      attackBonus: 5,
      damageDie: { count: 1, sides: 4 },
      damageModifier: 0,
      damageType: "piercing",
    };
    // Hits AC 15 on 10+ (0.55) and needs 3 or 4 on the d4.
    expect(fallChance([step], 15, 3)).toBeCloseTo(0.275);
    expect(fallChance([step], 15, 5)).toBe(0);
    expect(fallChance([step, step], 15, 5)).toBeGreaterThan(0);
  });

  it.each(["assisted", "autopilot"] as const)("never picks a downed hero while one stands (%s)", (level) => {
    for (const slug of ["cultist", "ogre", "wolf"]) {
      const f = fixture([slug], level);
      const enemy = f.foes()[0]!.combatant_id;
      // Make the fallen hero the lowest id's favourite in turn.
      for (const down of [0, 1]) {
        f.set(f.hero(down).combatant_id, 0, "unconscious");
        f.set(f.hero(1 - down).combatant_id, 9);
        expect(f.plan(enemy).target.actor_id).toBe(f.actors[1 - down]);
      }
      closeRepo();
    }
  });

  it("leaves the fallen alone only where the AI runs the game", () => {
    for (const level of ["assisted", "autopilot"] as const) {
      const f = fixture(["cultist"], level);
      f.set(f.hero(0).combatant_id, 0, "unconscious");
      f.set(f.hero(1).combatant_id, 0, "stable");
      const plan = f.plan(f.foes()[0]!.combatant_id);
      if (level === "assisted") expect(plan.target).not.toBeNull();
      else expect(plan).toMatchObject({ target: null, legalActionId: "end-turn" });
      closeRepo();
    }
  });

  it("stops a multiattack once its target is down", () => {
    const f = fixture(["goblin"]);
    const enemy = f.foes()[0]!.combatant_id;
    f.reach(enemy);
    f.set(f.hero(0).combatant_id, 5);
    f.dice.high = true;
    const resolution = f.act();
    expect(resolution.outcomes).toHaveLength(1);
    expect(resolution.outcomes[0].statusAfter).toBe("unconscious");
  });

  it("sends a cunning enemy after the hero most likely to fall", () => {
    const f = fixture(["cultist"]);
    const enemy = f.foes()[0]!.combatant_id;
    for (const weak of [0, 1]) {
      f.set(f.hero(weak).combatant_id, 2);
      f.set(f.hero(1 - weak).combatant_id, 10);
      expect(f.plan(enemy).target.actor_id).toBe(f.actors[weak]);
    }
  });

  it.each([
    ["ogre", "brute"],
    ["skeleton", "mindless"],
  ])("sends a %s after whoever hurt it (%s)", (slug) => {
    for (const attacker of [0, 1]) {
      const f = fixture([slug]);
      const enemy = f.foes()[0]!.combatant_id;
      f.reach(f.hero(attacker).combatant_id);
      f.dice.high = true;
      const attack = f.state().legalActions.find((action) => action.kind === "attack")!;
      f.repo.resolveCombatAction(OWNER, f.combatId, {
        legalActionId: attack.legalActionId,
        targetIds: [enemy],
        choices: [] as [],
        expectedRevision: f.state().revision,
        idempotencyKey: "hit",
      });
      f.db.prepare("DELETE FROM tactical_map_tokens_v58").run();
      expect(f.plan(enemy).target.actor_id).toBe(f.actors[attacker]);
      closeRepo();
    }
  });
});

describe("enemy morale", () => {
  it("surrenders a beaten last enemy, ends the fight and leaves it alive", () => {
    const f = fixture(["goblin"]);
    const enemy = f.foes()[0]!.combatant_id;
    f.reach(enemy);
    f.set(enemy, 1);
    expect(f.act().kind).toBe("end-turn");
    expect(f.status()).toBe("completed");
    expect(f.foes()[0]).toMatchObject({ status: "active", hit_points: 1 });
    expect(f.facts()).toEqual([{ value: "Goblin surrendered to the party" }]);
    expect(f.repo.listCombatRewards(OWNER, f.combatId)).toEqual([]);
  });

  it("keeps fighting while its side is not losing", () => {
    const f = fixture(["goblin", "cultist", "cultist"]);
    const goblin = f.foes().find((row) => row.maximum_hit_points === 7)!.combatant_id;
    f.reach(goblin);
    f.set(goblin, 1);
    // Three against two, with no leader fallen.
    expect(f.act().kind).toBe("attack");
    expect(f.db.prepare("SELECT count(*) n FROM world_effect_commands").get()).toEqual({ n: 0 });
  });

  it("runs from a losing fight through the flee action", () => {
    const f = fixture(["bandit-captain", "goblin", "cultist"]);
    const [captain, goblin] = ["65", "7"].map(
      (hp) => f.foes().find((row) => String(row.maximum_hit_points) === hp)!.combatant_id,
    ) as [string, string];
    f.reach(goblin);
    f.set(captain, 0, "defeated");
    f.set(goblin, 1);
    const resolution = f.act();
    expect(resolution).toMatchObject({ kind: "flee", legalActionId: "flee" });
    expect(f.foes().find((row) => row.combatant_id === goblin)!.status).toBe("fled");
    expect(f.status()).toBe("active");
  });

  it("holds on a good roll and never rolls again", () => {
    const f = fixture(["goblin"]);
    const enemy = f.foes()[0]!.combatant_id;
    f.reach(enemy);
    f.set(enemy, 1);
    f.dice.high = true;
    expect(f.act().kind).toBe("attack");
    f.dice.high = false;
    f.reach(enemy);
    expect(f.act().kind).toBe("attack");
    expect(f.status()).toBe("active");
  });

  it.each([
    ["skeleton", "autopilot"],
    ["animated-armor", "autopilot"],
    ["gelatinous-cube", "autopilot"],
    ["goblin", "assisted"],
  ] as const)("never breaks a %s (%s)", (slug, level) => {
    const f = fixture([slug], level);
    const enemy = f.foes()[0]!.combatant_id;
    f.reach(enemy);
    f.set(enemy, 1);
    // The cube is too slow to arrive in one turn, and comes on all the same.
    expect(f.act().kind).toBe(slug === "gelatinous-cube" ? "dash" : "attack");
    expect(f.status()).toBe("active");
  });

  it("lets a beast run only when it has a way out", () => {
    for (const trapped of [true, false]) {
      const f = fixture(["wolf"]);
      const wolf = f.foes()[0]!.combatant_id;
      f.reach(wolf);
      f.set(wolf, 1);
      if (trapped) {
        const map = f.db.prepare("SELECT tiles_json json FROM tactical_maps_v58").get() as { json: string };
        const walls = (JSON.parse(map.json) as object[]).map((tile) => ({ ...tile, blocksMovement: true }));
        f.db.exec("DROP TRIGGER IF EXISTS tactical_maps_v58_immutable_layout");
        f.db.prepare("UPDATE tactical_maps_v58 SET tiles_json=?").run(JSON.stringify(walls));
      }
      expect(f.act().kind).toBe(trapped ? "attack" : "flee");
      closeRepo();
    }
  });

  it("marks a fled NPC as fled", () => {
    const f = fixture(["bandit-captain", "goblin", "cultist"]);
    const [captain, goblin] = [65, 7].map(
      (hp) => f.foes().find((row) => row.maximum_hit_points === hp)!.combatant_id,
    ) as [string, string];
    const persona = f.repo.createCharacter({
      name: "Old Hob",
      age: 40,
      archetype: "Commoner",
      boundaries: "",
      fictionalConfirmed: true,
    });
    const npc = f.repo.createCampaignNpc(OWNER, f.campaign.id, {
      personaId: persona.id,
      publicState: { name: "Old Hob" },
      privateState: { goals: "", gmNotes: "", merchantState: null },
      expectedRevision: 0,
      idempotencyKey: "hob",
    }).npc;
    // Encounters without an initiation link name their NPC through the combatant label.
    f.db
      .prepare(
        "INSERT INTO encounter_combatant_label_v67(combatant_id,encounter_id,campaign_id,label,created_at) VALUES(?,?,?,'Old Hob',?)",
      )
      .run(goblin, f.combatId, f.campaign.id, AT);
    f.reach(goblin);
    f.set(captain, 0, "defeated");
    f.set(goblin, 1);
    expect(f.act().kind).toBe("flee");
    expect(
      f.db.prepare("SELECT status FROM world_entity_status WHERE entity_kind='npc' AND entity_id=?").get(npc.npcId),
    ).toEqual({ status: "fled" });
  });

  it("lets the driver settle a surrender, pay only for the defeated and tell the narrator", () => {
    const f = fixture(["goblin", "cultist"]);
    const goblin = f.foes().find((row) => row.maximum_hit_points === 7)!.combatant_id;
    f.reach(goblin);
    f.set(f.foes().find((row) => row.combatant_id !== goblin)!.combatant_id, 0, "defeated");
    f.set(goblin, 1);
    advanceCombat(f.repo, f.campaign.id, f.room);
    expect(f.status()).toBe("completed");
    expect(combatFacts(f.campaign.id, f.room, AT).map((fact) => fact.line)).toContain(
      "Goblin surrenders, and the fight is over.",
    );
    const rewards = f.repo.listCombatRewards(OWNER, f.combatId)!;
    expect(rewards).toHaveLength(2);
    expect(rewards.every((reward) => (reward.rewards[0] as { amount: number }).amount === 1)).toBe(true);
  });

  it("says that the fallen are spared when the party is beaten", () => {
    const f = fixture(["cultist"]);
    f.set(f.hero(0).combatant_id, 0, "unconscious");
    f.set(f.hero(1).combatant_id, 0, "stable");
    advanceCombat(f.repo, f.campaign.id, f.room);
    expect(combatFacts(f.campaign.id, f.room, AT).map((fact) => fact.line)).toEqual([
      "The party has been defeated.",
      "Their enemies do not finish off the fallen.",
    ]);
  });
});
