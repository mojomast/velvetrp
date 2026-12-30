/** Tricks in a fight: tripping, blinding, disarming and the like change what happens next. */
import { describe, expect, it } from "vitest";
import type { AttemptStunt } from "@velvet/contracts";
import { conditionsFor } from "../src/repo/encounter/combatConditionRuntime.js";
import { knowsTrick, stuntPosition } from "../src/repo/encounter/stunts.js";
import { OWNER, releaseSkirmishes, skirmish } from "./fixtures/skirmish.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();
releaseSkirmishes();
type Fight = ReturnType<typeof skirmish>;

/** An empty floor with everybody where the scenario wants them; `walls` stand in the way. */
function stage(f: Fight, places: Record<string, [number, number]>, walls: [number, number][] = []) {
  f.db.exec("DROP TRIGGER IF EXISTS tactical_maps_v58_immutable_layout");
  const map = f.db.prepare("SELECT tiles_json json,width FROM tactical_maps_v58").get() as any;
  const tiles = (JSON.parse(map.json) as any[]).map((tile) => {
    const wall = walls.some(([x, y]) => tile.position.x === x && tile.position.y === y);
    return { ...tile, blocksMovement: wall, blocksSight: wall, difficult: false, movementCost: 1, terrain: "floor" };
  });
  f.db.prepare("UPDATE tactical_maps_v58 SET tiles_json=?").run(JSON.stringify(tiles));
  let spare = 0;
  for (const row of f.rows()) {
    const [x, y] = places[row.combatant_id] ?? [map.width - 1, spare++];
    f.db.prepare("UPDATE tactical_map_tokens_v58 SET x=?,y=? WHERE combatant_id=?").run(x, y, row.combatant_id);
  }
}
const at = (f: Fight, id: string) => {
  const { x, y } = f.db.prepare("SELECT x,y FROM tactical_map_tokens_v58 WHERE combatant_id=?").get(id) as any;
  return [x, y];
};
let key = 0;
const stunt = (
  f: Fight,
  targetId: string,
  does: AttemptStunt["does"],
  more: { touch?: boolean; heavy?: boolean } = {},
) =>
  f.repo.performStunt(OWNER, f.combatId, {
    targetId,
    does,
    touch: more.touch ?? true,
    heavy: more.heavy ?? false,
    expectedRevision: f.state().revision,
    idempotencyKey: `stunt-${++key}`,
  });
const round = (f: Fight) => f.state().round;
const conditions = (f: Fight, id: string) => [...conditionsFor(f.db, f.combatId, id, round(f))];
const position = (f: Fight, hero: any, foe: any) =>
  stuntPosition(f.db, f.campaign.id, f.combatId, hero.combatant_id, {
    combatantId: foe.combatant_id,
    isStatBlock: true,
  });

/** One guard and the first hero, with the hero up. */
function duel(enemy = "guard", gap = 1) {
  const f = skirmish([enemy]);
  const hero = f.hero(0);
  const foe = f.foes()[0]!;
  f.reach(hero.combatant_id);
  stage(f, { [hero.combatant_id]: [2, 5], [foe.combatant_id]: [2 + gap, 5] });
  return { f, hero, foe };
}

describe("a trick that works", () => {
  it.each([
    ["trip", "prone"],
    ["blind", "blinded"],
    ["entangle", "restrained"],
    ["frighten", "frightened"],
  ] as const)("%s leaves the target %s through its next turn, and ends the hero's", (does, condition) => {
    const { f, hero, foe } = duel();
    expect(stunt(f, foe.combatant_id, does)).toMatchObject({ does, landed: true });
    expect(conditions(f, foe.combatant_id)).toEqual([condition]);
    expect(f.state().currentCombatant).not.toBe(hero.combatant_id);
    const last = round(f);
    expect([...conditionsFor(f.db, f.combatId, foe.combatant_id, last + 2)]).toEqual([]);
  });

  it("makes a blinded enemy strike worse", () => {
    const { f, foe } = duel();
    stunt(f, foe.combatant_id, "blind");
    f.reach(foe.combatant_id);
    expect(f.act().outcomes[0]).toMatchObject({ kind: "damage" });
    expect(conditions(f, foe.combatant_id)).toEqual(["blinded"]);
  });

  it("disarms only somebody with a weapon, who then hits with bare hands", () => {
    const { f, hero, foe } = duel();
    expect(position(f, hero, foe).armed).toBe(true);
    expect(f.plan(foe.combatant_id).sequence[0]!.label).toMatch(/spear/iu);
    stunt(f, foe.combatant_id, "disarm");
    expect(position(f, hero, foe).armed).toBe(false);
    expect(f.plan(foe.combatant_id).sequence).toMatchObject([
      { damageDie: { count: 1, sides: 4 }, damageModifier: 0, damageType: "bludgeoning" },
    ]);
    f.reach(foe.combatant_id);
    f.dice.high = true;
    expect(f.act().outcomes[0].requested).toBeLessThanOrEqual(8);
    const beast = duel("giant-fire-beetle");
    expect(position(beast.f, beast.hero, beast.foe).armed).toBe(false);
    const bird = duel("axe-beak");
    expect(position(bird.f, bird.hero, bird.foe).armed).toBe(false);
  });

  it("gives the weapon back after the target's turns are over", () => {
    const { f, foe } = duel();
    stunt(f, foe.combatant_id, "disarm");
    const last = round(f);
    for (let guard = 0; guard < 9 && round(f) < last + 2; guard += 1) {
      f.reach(foe.combatant_id);
      f.act();
    }
    expect(f.plan(foe.combatant_id).sequence[0]!.label).toMatch(/spear/iu);
    expect(f.plan(foe.combatant_id).sequence[0]!.damageModifier).toBeGreaterThan(0);
  });

  it("pushes the target ten feet back, or off its feet when something is behind it", () => {
    const { f, foe } = duel();
    expect(stunt(f, foe.combatant_id, "push")).toMatchObject({ pushedFeet: 10 });
    expect(at(f, foe.combatant_id)).toEqual([5, 5]);
    expect(conditions(f, foe.combatant_id)).toEqual([]);

    const walled = duel();
    stage(walled.f, { [walled.hero.combatant_id]: [2, 5], [walled.foe.combatant_id]: [3, 5] }, [[4, 5]]);
    expect(stunt(walled.f, walled.foe.combatant_id, "push").pushedFeet).toBeUndefined();
    expect(at(walled.f, walled.foe.combatant_id)).toEqual([3, 5]);
    expect(conditions(walled.f, walled.foe.combatant_id)).toEqual(["prone"]);
  });

  it("hurts for dice the server rolls, and can win the fight", () => {
    const { f, foe } = duel();
    expect(stunt(f, foe.combatant_id, "hurt", { touch: false })).toMatchObject({ damage: 1, felled: false });
    expect(f.foes()[0]!.hit_points).toBe(foe.hit_points - 1);
    f.reach(f.hero(0).combatant_id);
    f.set(foe.combatant_id, 5);
    f.dice.high = true;
    expect(stunt(f, foe.combatant_id, "hurt", { touch: false, heavy: true })).toMatchObject({
      damage: 5,
      felled: true,
    });
    expect(f.foes()[0]!.status).toBe("defeated");
    expect(f.state().currentCombatant).toBeNull();
  });
});

describe("where a trick can be tried", () => {
  it("closes in first when the hero has to be beside the target", () => {
    const { f, hero, foe } = duel("guard", 5);
    expect(position(f, hero, foe)).toMatchObject({ canTouch: true, canThrowAt: true });
    stunt(f, foe.combatant_id, "trip");
    expect(at(f, hero.combatant_id)[0]).toBe(6);
  });

  it("steps to where the target can be seen before throwing", () => {
    const { f, hero, foe } = duel("guard", 4);
    stage(f, { [hero.combatant_id]: [2, 5], [foe.combatant_id]: [6, 5] }, [
      [3, 5],
      [4, 5],
      [5, 5],
    ]);
    stunt(f, foe.combatant_id, "blind", { touch: false });
    expect(at(f, hero.combatant_id)).not.toEqual([2, 5]);
    expect(conditions(f, foe.combatant_id)).toEqual(["blinded"]);
  });

  it("is refused, and costs nothing, when the target is out of reach", () => {
    const { f, hero, foe } = duel("guard", 9);
    expect(position(f, hero, foe)).toMatchObject({ canTouch: false, canThrowAt: true });
    const { revision } = f.state();
    expect(() => stunt(f, foe.combatant_id, "trip")).toThrow(/out of reach/u);
    expect(f.state()).toMatchObject({ revision, currentCombatant: hero.combatant_id });
  });

  it("never lands on a friend or the fallen", () => {
    const { f, foe } = duel();
    expect(() => stunt(f, f.hero(1).combatant_id, "trip")).toThrow(/unavailable/u);
    f.set(foe.combatant_id, 0, "defeated");
    expect(() => stunt(f, foe.combatant_id, "trip")).toThrow();
  });

  it("is remembered by whoever fell for it", () => {
    const { f, foe } = duel();
    expect(knowsTrick(f.db, f.combatId, foe.combatant_id, "blind")).toBe(false);
    stunt(f, foe.combatant_id, "blind");
    expect(knowsTrick(f.db, f.combatId, foe.combatant_id, "blind")).toBe(true);
    expect(knowsTrick(f.db, f.combatId, foe.combatant_id, "trip")).toBe(false);
  });
});
