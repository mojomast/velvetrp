import { describe, expect, it } from "vitest";
import { advanceCombat, combatFacts } from "../src/autonomy/autopilot.js";
import { AT, OWNER, releaseSkirmishes, skirmish } from "./fixtures/skirmish.js";
import { grantSrdEquipment } from "./fixtures/srdEquipment.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();
releaseSkirmishes();

type Fight = ReturnType<typeof skirmish>;

/** Clears the ground and stands everybody where the scenario wants them; the rest wait in the corners. */
function stage(f: Fight, places: Record<string, [number, number]>) {
  f.db.exec("DROP TRIGGER IF EXISTS tactical_maps_v58_immutable_layout");
  const map = f.db.prepare("SELECT map_id id,tiles_json json,width FROM tactical_maps_v58").get() as any;
  const tiles = (JSON.parse(map.json) as object[]).map((tile) => ({
    ...tile,
    blocksMovement: false,
    blocksSight: false,
    difficult: false,
    movementCost: 1,
    terrain: "floor",
  }));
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
const gap = (f: Fight, a: string, b: string) => {
  const [p, q] = [at(f, a), at(f, b)];
  return Math.max(Math.abs(p[0] - q[0]), Math.abs(p[1] - q[1])) * 5;
};
/** Empties the hero's hands, then puts the named weapon in them, with `spares` more in the pack. */
const wield = (f: Fight, hero: number, slug: string | null, spares = 0) => {
  const actor = f.actors[hero]!;
  f.db
    .prepare(
      "UPDATE rpg_inventory_entries_v25 SET equipped=0,slot_key=NULL,hand_key=NULL,grip_key=NULL WHERE actor_id=?",
    )
    .run(actor);
  if (!slug) return;
  const held = grantSrdEquipment(f.campaign.id, actor, slug);
  f.db
    .prepare(
      "UPDATE rpg_inventory_entries_v25 SET equipped=1,slot_key='hand',hand_key='main',grip_key=? WHERE entry_id=?",
    )
    .run(slug.endsWith("bow") ? "two-handed" : "one-handed", held);
  for (let spare = 0; spare < spares; spare += 1)
    grantSrdEquipment(f.campaign.id, actor, slug, `${actor}-${slug}-spare-${spare}`);
};
let key = 0;
const command = (f: Fight, legalActionId: string, targetIds: string[] = []) =>
  f.repo.resolveCombatAction(OWNER, f.combatId, {
    legalActionId,
    targetIds,
    choices: [] as [],
    expectedRevision: f.state().revision,
    idempotencyKey: `distance-${++key}`,
  }) as any;
const attackOn = (f: Fight, target: string) =>
  f.state().legalActions.find((action) => action.kind === "attack" && action.targetIds.includes(target));

describe("a hero's attack", () => {
  it("covers the ground to a foe within a turn's movement, in the same command", () => {
    const f = skirmish(["goblin"], "autopilot", { ticking: true });
    const [hero, goblin] = [f.hero(0).combatant_id, f.foes()[0]!.combatant_id];
    f.reach(hero);
    stage(f, { [hero]: [2, 2], [goblin]: [8, 2] });
    f.dice.high = true;
    const result = command(f, attackOn(f, goblin)!.legalActionId, [goblin]);
    expect(result.resolution.kind).toBe("attack");
    expect(result.resolution.outcomes[0].hit).toBe(true);
    expect(result.movement).toMatchObject({ from: { x: 2, y: 2 }, feet: 25, fell: false, reactions: [] });
    expect(gap(f, hero, goblin)).toBe(5);
    expect(f.state().turnEconomy?.movement.usedFeet).toBe(25);
  });

  it("is not offered against a foe too far away, who can only be run toward", () => {
    const f = skirmish(["goblin"], "autopilot", { ticking: true });
    const [hero, goblin] = [f.hero(0).combatant_id, f.foes()[0]!.combatant_id];
    f.reach(hero);
    stage(f, { [hero]: [0, 2], [goblin]: [14, 2] });
    expect(attackOn(f, goblin)).toBeUndefined();
    expect(f.state().legalActions.some((action) => action.kind === "grapple")).toBe(false);
    const run = command(f, `dash:${goblin}`);
    expect(run.resolution).toMatchObject({ kind: "dash", targetIds: [], outcomes: [] });
    expect(run.movement.feet).toBe(60);
    expect(gap(f, hero, goblin)).toBe(10);
    expect(f.state().turnEconomy?.action.available).toBe(false);
  });

  it("keeps its old freedom in an assisted campaign", () => {
    const f = skirmish(["goblin"], "assisted");
    const [hero, goblin] = [f.hero(0).combatant_id, f.foes()[0]!.combatant_id];
    f.reach(hero);
    stage(f, { [hero]: [0, 2], [goblin]: [14, 2] });
    const result = command(f, attackOn(f, goblin)!.legalActionId, [goblin]);
    expect(result.movement).toBeUndefined();
    expect(at(f, hero)).toEqual([0, 2]);
  });

  it("lets an unarmed or empty-quivered hero still use their fists", () => {
    const f = skirmish(["goblin"]);
    const [hero, goblin] = [f.hero(0).combatant_id, f.foes()[0]!.combatant_id];
    f.reach(hero);
    stage(f, { [hero]: [2, 2], [goblin]: [4, 2] });
    wield(f, 0, null);
    expect(attackOn(f, goblin)!.legalActionId).toBe("attack:unarmed");
    f.dice.high = true;
    const result = command(f, "attack:unarmed", [goblin]);
    expect(result.resolution.outcomes[0].damageType).toBe("bludgeoning");
    expect(gap(f, hero, goblin)).toBe(5);
  });

  it("never jams on walls that seal the two sides apart", () => {
    const f = skirmish(["goblin"]);
    const [hero, goblin] = [f.hero(0).combatant_id, f.foes()[0]!.combatant_id];
    f.reach(hero);
    stage(f, { [hero]: [2, 2], [goblin]: [8, 2] });
    const map = f.db.prepare("SELECT tiles_json json FROM tactical_maps_v58").get() as { json: string };
    const walled = (JSON.parse(map.json) as any[]).map((tile) => ({ ...tile, blocksMovement: tile.position.x === 5 }));
    f.db.prepare("UPDATE tactical_maps_v58 SET tiles_json=?").run(JSON.stringify(walled));
    expect(attackOn(f, goblin)).toBeDefined();
  });
});

describe("turning one's back", () => {
  it("draws a blow from the foe left behind, recorded with the attack it interrupts", () => {
    const f = skirmish(["ogre", "goblin"], "autopilot", { ticking: true });
    const hero = f.hero(0).combatant_id;
    const [ogre, goblin] = [68, 7].map((hp) => f.foes().find((row) => row.maximum_hit_points === hp)?.combatant_id);
    const [near, far] = [ogre ?? f.foes()[0]!.combatant_id, goblin ?? f.foes()[1]!.combatant_id];
    f.reach(hero);
    stage(f, { [hero]: [3, 5], [near]: [2, 5], [far]: [8, 5] });
    f.set(hero, 1);
    f.dice.high = true;
    const result = command(f, attackOn(f, far)!.legalActionId, [far]);
    expect(result.movement.fell).toBe(true);
    expect(result.movement.reactions).toHaveLength(1);
    expect(result.resolution.outcomes[0]).toMatchObject({ hit: false, applied: 0 });
    expect(f.hero(0)).toMatchObject({ status: "unconscious", hit_points: 0 });
    // The turn passes on, rather than asking the fallen for a death save on the spot.
    expect(f.state().currentCombatant).not.toBe(hero);
    const lines = combatFacts(f.campaign.id, f.room, AT).map((fact) => fact.line);
    expect(lines).toContain("Ada breaks away at a run.");
    expect(lines.join(" ")).toMatch(/strikes Ada as they turn away, for \d+ damage\. Ada falls\./u);
  });

  it("wounds a hero and their target in one command", () => {
    const f = skirmish(["ogre", "ogre"], "autopilot", { ticking: true });
    const hero = f.hero(0).combatant_id;
    const [near, far] = f.foes().map((row) => row.combatant_id) as [string, string];
    f.reach(hero);
    stage(f, { [hero]: [3, 5], [near]: [2, 5], [far]: [8, 5] });
    f.dice.high = true;
    f.set(hero, 1);
    // Enough health to live through the ogre's best blow.
    f.db.exec("DROP TRIGGER combatant_state_guard_v27");
    f.db.prepare("UPDATE combatant SET hit_points=60,maximum_hit_points=60 WHERE combatant_id=?").run(hero);
    f.db
      .prepare("UPDATE rpg_actor_resources SET max=60,current=60 WHERE name='health' AND actor_id=?")
      .run(f.actors[0]);
    const result = command(f, attackOn(f, far)!.legalActionId, [far]);
    expect(f.hero(0).hit_points).toBeLessThan(60);
    expect(result.resolution.outcomes[0].applied).toBeGreaterThan(0);
    const logged = f.db
      .prepare(
        `SELECT log.combatant_id id FROM combat_log log JOIN combat_events_v27 event USING(event_id)
        WHERE event.command_id=? AND event.event_type='combatant_state_changed' ORDER BY log.log_ordinal`,
      )
      .all(result.receipt.commandId);
    expect(logged).toEqual([{ id: hero }, { id: far }]);
  });

  it("finishes an enemy who walks away from an unarmed hero", () => {
    const f = skirmish(["goblin", "goblin"], "autopilot", { ticking: true });
    const [ada, brenna] = [f.hero(0).combatant_id, f.hero(1).combatant_id];
    const goblin = f.foes()[0]!.combatant_id;
    f.reach(goblin);
    wield(f, 0, null);
    stage(f, { [ada]: [2, 5], [goblin]: [3, 5], [brenna]: [8, 5] });
    f.set(goblin, 1);
    // The goblin wants the hero who is easiest to finish, and leaves Ada's side to get there.
    f.set(brenna, 1);
    f.set(ada, 12);
    f.dice.high = true;
    const revision = f.state().revision;
    const result = f.repo.executeCombatEnemyTurn(OWNER, f.combatId, {
      expectedRevision: revision,
      idempotencyKey: "walk",
    }) as any;
    expect(result.movement).toMatchObject({ combatantId: goblin, fell: true });
    expect(f.foes().find((row) => row.combatant_id === goblin)).toMatchObject({ status: "defeated", hit_points: 0 });
    expect(result.resolution).toMatchObject({ kind: "end-turn", targetIds: [], outcomes: [] });
    expect(f.state().currentCombatant).not.toBe(goblin);
  });

  it("works for a move made on the map", () => {
    // The stored layout must match its seed here, so the fighters find a clear lane instead of clearing one.
    const seeded = skirmish(["ogre"], "autopilot", { ticking: true });
    const [mover, foe] = [seeded.hero(0).combatant_id, seeded.foes()[0]!.combatant_id];
    seeded.reach(mover);
    const map = seeded.db.prepare("SELECT * FROM tactical_maps_v58 WHERE encounter_id=?").get(seeded.combatId) as any;
    const open = new Set(
      (JSON.parse(map.tiles_json) as any[])
        .filter((tile) => !tile.blocksMovement && !tile.difficult)
        .map((tile) => `${tile.position.x},${tile.position.y}`),
    );
    const others = new Set(
      seeded
        .rows()
        .filter((row) => ![mover, foe].includes(row.combatant_id))
        .map((row) => at(seeded, row.combatant_id).join()),
    );
    const free = (x: number, y: number) => open.has(`${x},${y}`) && !others.has(`${x},${y}`);
    const spot = [...open]
      .map((value) => value.split(",").map(Number) as [number, number])
      .find(([x, y]) => [0, 1, 2, 3].every((step) => free(x + step, y)))!;
    const put = (id: string, x: number) =>
      seeded.db.prepare("UPDATE tactical_map_tokens_v58 SET x=?,y=? WHERE combatant_id=?").run(x, spot[1], id);
    put(foe, spot[0]);
    put(mover, spot[0] + 1);
    seeded.dice.high = true;
    const request = {
      actorId: seeded.actors[0]!,
      destination: { x: spot[0] + 3, y: spot[1] },
      expectedMapRevision: map.map_revision,
      expectedTokenRevision: (
        seeded.db.prepare("SELECT token_revision r FROM tactical_maps_v58 WHERE map_id=?").get(map.map_id) as any
      ).r,
    };
    const preview = seeded.repo.previewTacticalMapMove(OWNER, seeded.campaign.id, seeded.room, "combat", request);
    seeded.repo.moveTacticalMapToken(OWNER, seeded.campaign.id, seeded.room, "combat", {
      ...request,
      previewId: preview.previewId,
      idempotencyKey: "walk-off",
    });
    expect(seeded.hero(0)).toMatchObject({ hit_points: 0, status: "unconscious" });
    expect(
      combatFacts(seeded.campaign.id, seeded.room, AT)
        .map((fact) => fact.line)
        .join(" "),
    ).toMatch(/strikes Ada as they turn away/u);
  });
});

describe("an enemy", () => {
  it("closes in and strikes, and runs when the party is out of reach", () => {
    const f = skirmish(["ogre"], "autopilot", { ticking: true });
    const [ada, brenna, ogre] = [f.hero(0).combatant_id, f.hero(1).combatant_id, f.foes()[0]!.combatant_id];
    f.reach(ogre);
    stage(f, { [ada]: [0, 0], [brenna]: [0, 1], [ogre]: [15, 0] });
    const first = f.act();
    expect(first).toMatchObject({ kind: "dash", targetIds: [], outcomes: [] });
    f.reach(ogre);
    const second = f.act();
    expect(second.kind).toBe("attack");
    expect(gap(f, ogre, second.targetIds[0])).toBe(5);
  });

  it("gets up before it fights, and goes nowhere while held", () => {
    const f = skirmish(["ogre"], "autopilot", { ticking: true });
    const [ada, ogre] = [f.hero(0).combatant_id, f.foes()[0]!.combatant_id];
    const afflict = (condition: string) =>
      f.db
        .prepare(
          `INSERT INTO combat_conditions_v62(encounter_id,combatant_id,condition,source_combatant_id,source_command_id,expires_at_round,applied_at)
          SELECT ?,?,?,?,command_id,9,? FROM combat_commands_v27 WHERE encounter_id=? LIMIT 1`,
        )
        .run(f.combatId, ogre, condition, ada, AT, f.combatId);
    f.reach(ogre);
    stage(f, { [ada]: [2, 5], [f.hero(1).combatant_id]: [2, 7], [ogre]: [5, 5] });
    afflict("prone");
    expect(f.act().kind).toBe("attack");
    expect(f.state().combatants.find((value) => value.combatantId === ogre)!.conditions ?? []).toEqual([]);
    f.reach(ogre);
    stage(f, { [ada]: [2, 5], [f.hero(1).combatant_id]: [2, 7], [ogre]: [9, 5] });
    afflict("grappled");
    expect(f.act().kind).toBe("end-turn");
    expect(at(f, ogre)).toEqual([9, 5]);
  });

  it("starts the fight near enough for the first round to connect", () => {
    const f = skirmish(["goblin"]);
    expect(gap(f, f.hero(0).combatant_id, f.foes()[0]!.combatant_id)).toBeLessThanOrEqual(35);
    const far = skirmish(["goblin"], "assisted");
    expect(gap(far, far.hero(0).combatant_id, far.foes()[0]!.combatant_id)).toBeGreaterThan(50);
  });
});

it("a companion played by the server runs toward a distant foe", () => {
  const f = skirmish(["ogre"], "autopilot", { ticking: true });
  const [ada, brenna, ogre] = [f.hero(0).combatant_id, f.hero(1).combatant_id, f.foes()[0]!.combatant_id];
  f.reach(brenna);
  stage(f, { [ada]: [0, 0], [brenna]: [0, 6], [ogre]: [15, 6] });
  const before = gap(f, brenna, ogre);
  advanceCombat(f.repo, f.campaign.id, f.room, f.actors[0]!);
  expect(gap(f, brenna, ogre)).toBeLessThan(before);
  expect(combatFacts(f.campaign.id, f.room, AT).map((fact) => fact.line)).toContain("Brenna runs closer to the fight.");
});

describe("a stat block on the party's side", () => {
  it("goes for the enemy, and the enemy may go for it", () => {
    const f = skirmish(["ogre"], "autopilot", { ticking: true, allied: ["guard"] });
    const guard = f.rows().find((row) => row.team === "allies" && row.combatant_kind === "enemy")!.combatant_id;
    const [ada, brenna, ogre] = [f.hero(0).combatant_id, f.hero(1).combatant_id, f.foes()[0]!.combatant_id];
    f.reach(guard);
    stage(f, { [ada]: [0, 0], [brenna]: [0, 1], [guard]: [9, 5], [ogre]: [12, 5] });
    expect(f.act()).toMatchObject({ kind: "attack", targetIds: [ogre] });
    f.reach(ogre);
    stage(f, { [ada]: [0, 0], [brenna]: [0, 1], [guard]: [9, 5], [ogre]: [12, 5] });
    f.dice.high = true;
    expect(f.act()).toMatchObject({ kind: "attack", targetIds: [guard], outcomes: [{ hit: true }] });
    expect(f.rows().find((row) => row.combatant_id === guard)!.hit_points).toBeLessThan(11);
  });

  it("may lose heart and run, but never surrenders the party's fight", () => {
    const f = skirmish(["goblin", "goblin"], "autopilot", { ticking: true, allied: ["guard"] });
    const guard = f.rows().find((row) => row.team === "allies" && row.combatant_kind === "enemy")!.combatant_id;
    f.reach(guard);
    for (const index of [0, 1]) f.set(f.hero(index).combatant_id, 0, "unconscious");
    f.set(guard, 1);
    expect(f.act().kind).toBe("flee");
    expect(f.status()).toBe("active");
    expect(f.facts()).toEqual([]);
  });
});

describe("a hero who fights from afar", () => {
  const facing = (level: "autopilot" | "assisted", weapon: string, spares: number, distance: number) => {
    const f = skirmish(["goblin"], level, { ticking: true });
    const [hero, goblin] = [f.hero(0).combatant_id, f.foes()[0]!.combatant_id];
    f.reach(hero);
    wield(f, 0, weapon, spares);
    stage(f, { [hero]: [0, 2], [goblin]: [distance, 2] });
    return { f, hero, goblin };
  };

  it("shoots a bow from where they stand, though nobody counts their arrows", () => {
    const { f, hero, goblin } = facing("autopilot", "shortbow", 0, 14);
    const attack = attackOn(f, goblin)!;
    expect(attack.legalActionId).toMatch(/^attack:ranged:/u);
    const result = command(f, attack.legalActionId, [goblin]);
    expect(result.resolution.outcomes[0]).toMatchObject({ rangeFeet: 70 });
    expect(result.resolution.outcomes[0].ammunitionResourceId).toBeUndefined();
    expect(at(f, hero)).toEqual([0, 2]);
  });

  it.each(["autopilot", "assisted"] as const)("throws a spare javelin at a distant foe (%s)", (level) => {
    const { f, hero, goblin } = facing(level, "javelin", 1, 14);
    const attack = attackOn(f, goblin)!;
    expect(attack.legalActionId).toMatch(/^attack:thrown:/u);
    const result = command(f, attack.legalActionId, [goblin]);
    expect(result.resolution.outcomes[0]).toMatchObject({ thrownItemBefore: 1, thrownItemAfter: 0 });
    // Seventy feet is within the javelin's long range, so nobody has to move.
    expect(at(f, hero)).toEqual([0, 2]);
  });

  it("stabs with the last javelin instead of losing the attack", () => {
    const { f, hero, goblin } = facing("autopilot", "javelin", 0, 4);
    const attack = attackOn(f, goblin)!;
    expect(attack.legalActionId).toMatch(/^attack:basic:/u);
    command(f, attack.legalActionId, [goblin]);
    expect(gap(f, hero, goblin)).toBe(5);
  });
});
