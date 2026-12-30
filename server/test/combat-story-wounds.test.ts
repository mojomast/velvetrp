/** What the story did to a hero counts in a fight, for as long as it lasts and no longer. */
import { describe, expect, it } from "vitest";
import type { ActorCondition } from "@velvet/contracts";
import { handleDamageEffect } from "../src/repo/encounter/effectHandlers/damage.js";
import { limpingFeet } from "../src/repo/encounter/storyWounds.js";
import { OWNER, releaseSkirmishes, skirmish } from "./fixtures/skirmish.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();
releaseSkirmishes();
type Fight = ReturnType<typeof skirmish>;
let key = 0;

const change = (f: Fight, kind: "condition.set" | "condition.clear", condition: ActorCondition, hero = 0) => {
  const { rejected } = f.repo.applyWorldEffects(OWNER, {
    campaignId: f.campaign.id,
    sessionId: f.room,
    actorId: null,
    origin: "gm",
    sourceId: "story",
    idempotencyKey: `story-${++key}`,
    effects: [
      kind === "condition.set"
        ? { kind, actorId: f.actors[hero]!, condition, minutes: null }
        : { kind, actorId: f.actors[hero]!, condition },
    ],
  });
  expect(rejected).toEqual([]);
};
/** Everybody on open floor, the first hero beside the enemy. */
function beside(f: Fight) {
  f.db.exec("DROP TRIGGER IF EXISTS tactical_maps_v58_immutable_layout");
  const { json } = f.db.prepare("SELECT tiles_json json FROM tactical_maps_v58").get() as { json: string };
  const tiles = (JSON.parse(json) as object[]).map((tile) => ({
    ...tile,
    blocksMovement: false,
    blocksSight: false,
    difficult: false,
    movementCost: 1,
    terrain: "floor",
  }));
  f.db.prepare("UPDATE tactical_maps_v58 SET tiles_json=?").run(JSON.stringify(tiles));
  const put = f.db.prepare("UPDATE tactical_map_tokens_v58 SET x=?,y=? WHERE combatant_id=?");
  put.run(2, 5, f.hero(0).combatant_id);
  put.run(3, 5, f.foes()[0]!.combatant_id);
  put.run(0, 0, f.hero(1).combatant_id);
}
function fight(level: "autopilot" | "assisted" = "autopilot") {
  const f = skirmish(["guard"], level);
  f.reach(f.hero(0).combatant_id);
  beside(f);
  return f;
}
const strike = (f: Fight) => {
  const attack = f.state().legalActions.find((action) => action.kind === "attack")!;
  return f.repo.resolveCombatAction(OWNER, f.combatId, {
    legalActionId: attack.legalActionId,
    targetIds: [f.foes()[0]!.combatant_id],
    choices: [],
    expectedRevision: f.state().revision,
    idempotencyKey: `strike-${++key}`,
  }).resolution.outcomes[0] as { disadvantage: boolean };
};
const allowance = (f: Fight) => f.state().turnEconomy!.movement.allowanceFeet;
const nextTurn = (f: Fight) => {
  f.reach(f.hero(1).combatant_id);
  f.reach(f.hero(0).combatant_id);
};
/** The d20s one command throws. */
function d20s(f: Fight, act: () => unknown): number {
  const before = f.d20s();
  act();
  return f.d20s() - before;
}

describe("a hero's blows", () => {
  it.each(["poisoned", "exhausted", "frightened", "blinded", "injured-arm"] as const)(
    "land worse while %s, and as well as ever once cured",
    (condition) => {
      const f = fight();
      change(f, "condition.set", condition);
      expect(strike(f).disadvantage).toBe(true);
      nextTurn(f);
      beside(f);
      change(f, "condition.clear", condition);
      expect(strike(f).disadvantage).toBe(false);
    },
  );

  it("are not hampered by a bad leg, by nothing at all, or by what ails somebody else", () => {
    const f = fight();
    change(f, "condition.set", "injured-leg");
    change(f, "condition.set", "poisoned", 1);
    expect(strike(f).disadvantage).toBe(false);
  });

  it("strike a netted enemy evenly when hampered: the two cancel", () => {
    const f = fight();
    const guard = f.foes()[0]!.combatant_id;
    f.repo.performStunt(OWNER, f.combatId, {
      targetId: guard,
      does: "entangle",
      touch: true,
      heavy: false,
      expectedRevision: f.state().revision,
      idempotencyKey: `net-${++key}`,
    });
    f.reach(f.hero(0).combatant_id);
    beside(f);
    change(f, "condition.set", "poisoned");
    expect(d20s(f, () => strike(f))).toBe(1);
  });

  it("are left alone in an assisted campaign, and so is the hero's stride", () => {
    const f = fight("assisted");
    change(f, "condition.set", "poisoned");
    change(f, "condition.set", "injured-leg");
    expect(strike(f).disadvantage).toBe(false);
    const full = allowance(f);
    nextTurn(f);
    expect(allowance(f)).toBe(full);
    expect(JSON.stringify(f.state())).not.toContain("storyConditions");
  });
});

describe("being struck", () => {
  it("is easier for an enemy while the hero cannot see", () => {
    const f = fight();
    const guard = f.foes()[0]!.combatant_id;
    // Alone in reach, so there is no doubt whom the guard goes for.
    f.set(f.hero(1).combatant_id, 0, "stable");
    f.reach(guard);
    beside(f);
    const plain = d20s(f, () => f.act());
    f.reach(guard);
    beside(f);
    change(f, "condition.set", "blinded");
    expect(d20s(f, () => f.act())).toBe(plain + 1);
  });
});

describe("a bad leg", () => {
  it("halves the hero's movement from their next turn, in whole squares, until it heals", () => {
    const f = fight();
    const full = allowance(f);
    change(f, "condition.set", "injured-leg");
    nextTurn(f);
    expect(allowance(f)).toBe(Math.floor(full / 10) * 5);
    expect(limpingFeet(f.db, f.campaign.id, f.actors[0]!, 25)).toBe(10);
    change(f, "condition.clear", "injured-leg");
    nextTurn(f);
    expect(allowance(f)).toBe(full);
  });
});

describe("spells", () => {
  const cast = (f: Fight) => {
    const thrown = d20s(f, () => {
      handleDamageEffect(
        {
          db: f.db,
          deps: f.deps,
          action: {
            campaignId: f.campaign.id,
            encounterId: f.combatId,
            sourceActorId: f.actors[0]!,
            definition: { reference: { kind: "spell" }, mechanics: { attackType: "ranged" } },
          },
          target: f.foes()[0]!,
          dnd: true,
          at: "2038-06-01T00:00:00.000Z",
          hp: 11,
          outcomes: [],
        } as never,
        { type: "damage", damageType: "fire", dice: { count: 1, sides: 10, modifier: 0 } },
      );
    });
    return thrown;
  };
  it("are aimed worse by a hampered hero", () => {
    const f = fight();
    expect(cast(f)).toBe(1);
    change(f, "condition.set", "injured-arm");
    expect(cast(f)).toBe(2);
  });
});

it("is shown beside the fight's own conditions", () => {
  const f = fight();
  change(f, "condition.set", "injured-arm");
  const shown = f.state().combatants.map((value) => ("storyConditions" in value ? value.storyConditions : undefined));
  expect(shown.filter(Boolean)).toEqual([["injured-arm"]]);
});
