/** The sheet somebody plays from: its numbers are those of real rolls, and it says what can be done with each entry. */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { playSheetSchema, type PlaySheet, type SheetReference, type WorldEffect } from "@velvet/contracts";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { createSessionCookie } from "../src/http/requestPrincipal.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { playSheet } from "../src/repo/worldState/playSheet.js";
import { LongrunGame, OWNER, execute, query } from "./fixtures/longrunCampaign.js";
import { releaseSkirmishes, skirmish } from "./fixtures/skirmish.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();
releaseSkirmishes();
beforeEach(() => {
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) process.env[`FEATURE_RPG_${flag}`] = "true";
});
afterEach(async () => {
  await settleAutopilotBackground();
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) delete process.env[`FEATURE_RPG_${flag}`];
  delete process.env.VELVET_SESSION_SECRET;
  closeRepo();
});

describe("numbers", () => {
  const read = (f: ReturnType<typeof skirmish>) =>
    playSheetSchema.parse(
      playSheet(f.db, OWNER, f.campaign.id, f.room, f.actors[0]!, f.deps.clock.now().toISOString()),
    );

  it("are what a real check adds to the die, for every skill and ability", () => {
    const f = skirmish(["guard"]);
    const sheet = read(f);
    const { turnId } = f.repo.createAdventureTurn(OWNER, {
      campaignId: f.campaign.id,
      timelineId: f.campaign.activeTimelineId,
      sessionId: f.room,
      actorId: f.actors[0]!,
      declaration: "I try something",
      expectedCampaignRevision: f.repo.getCampaignAdministration(OWNER, f.campaign.id)!.revision,
      idempotencyKey: "try",
    });
    // Every die shows a one here.
    const added = (ability: string, skill: string | null) =>
      f.repo.rollAdventureAttemptCheck(OWNER, turnId, {
        ability: ability as never,
        skill,
        difficulty: "medium",
        mode: "normal",
      })!.total - 1;
    expect(sheet.skills).toHaveLength(18);
    expect(sheet.skills.some(({ trained }) => trained)).toBe(true);
    for (const { ability, id, bonus } of sheet.skills) expect(bonus, id).toBe(added(ability, id));
    expect(sheet.abilities.map(({ short }) => short)).toEqual(["Str", "Dex", "Con", "Int", "Wis", "Cha"]);
    for (const { id, modifier } of sheet.abilities) expect(modifier, id).toBe(added(id, null));
  });

  it("count borrowed health, and the way to the next level only where there is one", () => {
    const f = skirmish(["guard"]);
    expect(read(f).health).not.toHaveProperty("temporary");
    f.db.pragma("foreign_keys=OFF");
    f.db
      .prepare("INSERT INTO combat_temporary_hit_points_v62 VALUES(?,?,7,'gift',?)")
      .run(f.combatId, f.hero(0).combatant_id, "2026-10-01T10:00:00.000Z");
    expect(read(f).health!.temporary).toBe(7);
    // Heroes only ever rise, and only by the proper way; here the numbers are simply set.
    const guards = "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='character_progression_v23'";
    for (const { name } of f.db.prepare(guards).all() as { name: string }[]) f.db.exec(`DROP TRIGGER "${name}"`);
    const at = (level: number, xp: number, mode: string) => {
      f.db
        .prepare(
          `UPDATE character_progression_v23 SET level=?,total_xp=?,profile_id=(SELECT profile_id
          FROM rpg_progression_profiles_v23 WHERE mode=? LIMIT 1) WHERE actor_id=?`,
        )
        .run(level, xp, mode, f.actors[0]!);
      return read(f).who.progress;
    };
    expect(at(2, 450, "xp")).toEqual({ from: 300, now: 450, next: 900 });
    expect(at(3, 950, "xp")).toBeUndefined();
    expect(at(2, 450, "milestone")).toBeUndefined();
  });

  it("are what a real fight uses for initiative, armour and every weapon in hand", () => {
    const f = skirmish(["guard"]);
    const hero = f.hero(0);
    expect(read(f).initiative).toBe(hero.initiative - 1);
    f.set(f.foes()[0]!.combatant_id, 200);
    const weapons = read(f).weapons;
    expect(weapons.length).toBeGreaterThan(0);
    let struck = 0;
    for (const weapon of weapons) {
      if (weapon.notNow) continue;
      const entryId = weapon.pick.reference.key.slice("item:".length);
      f.repo.applyWorldEffects(OWNER, {
        campaignId: f.campaign.id,
        sessionId: f.room,
        actorId: f.actors[0]!,
        origin: "combat",
        sourceId: "draw",
        idempotencyKey: `draw-${entryId}`,
        effects: [{ kind: "item.wield", itemId: entryId }],
      });
      f.reach(hero.combatant_id);
      const now = read(f).weapons.find(({ pick }) => pick.reference.key === weapon.pick.reference.key)!;
      expect(now.inHand).toBe(true);
      const attack = f.state().legalActions.find((action) => action.kind === "attack");
      if (!attack) continue;
      f.dice.high = true;
      const result = f.repo.resolveCombatAction(OWNER, f.combatId, {
        legalActionId: attack.legalActionId,
        targetIds: [f.foes()[0]!.combatant_id],
        choices: [],
        expectedRevision: f.state().revision,
        idempotencyKey: `strike-${entryId}`,
      }).resolution.outcomes[0] as {
        attackRoll: number;
        attackTotal: number;
        requested: number;
        damageRolls: number[];
      };
      f.dice.high = false;
      struck += 1;
      expect(result.attackTotal - result.attackRoll, weapon.name).toBe(now.attackBonus);
      const rolled = result.damageRolls.reduce((sum, die) => sum + die, 0);
      expect(result.requested - rolled, weapon.name).toBe(now.damage.bonus);
      const [, sides] = now.damage.dice.split("d").map(Number);
      expect(Math.max(...result.damageRolls)).toBe(sides);
    }
    expect(struck).toBeGreaterThan(0);
    f.reach(f.foes()[0]!.combatant_id);
    expect(f.act().outcomes[0].armorClass).toBe(read(f).armour);
  });

  it("say how a trouble gets in the way", () => {
    const f = skirmish(["guard"]);
    const before = read(f).speed;
    f.repo.applyWorldEffects(OWNER, {
      campaignId: f.campaign.id,
      sessionId: f.room,
      actorId: f.actors[0]!,
      origin: "gm",
      sourceId: "hurt",
      idempotencyKey: "hurt",
      effects: [{ kind: "condition.set", actorId: f.actors[0]!, condition: "injured-leg", minutes: null }],
    });
    const sheet = read(f);
    expect(sheet.conditions).toMatchObject([{ harder: expect.stringContaining("Strength and Dexterity rolls") }]);
    expect(sheet.abilities.filter(({ hampered }) => hampered).map(({ id }) => id)).toEqual(["strength", "dexterity"]);
    expect(sheet.speed).toBeLessThan(before);
  });

  it("stay the same in an assisted campaign", () => {
    const f = skirmish(["guard"], "assisted");
    expect(read(f).skills).toHaveLength(18);
    expect(read(f).weapons.length).toBeGreaterThan(0);
  });
});

/** Every reference on the sheet, wherever it stands. */
const picksOn = (sheet: PlaySheet): SheetReference[] => {
  const { magic, money, abilities, skills, weapons, features, resources, things, conditions, aims, ties } = sheet;
  return [
    ...[abilities, skills, weapons, features, resources, things, conditions, aims, ties].flat(),
    ...(magic?.spells ?? []),
    ...(money ? [money] : []),
  ].map(({ pick }) => pick.reference);
};

it("is served to whoever plays the hero, with references a turn accepts, and to nobody else", async () => {
  process.env.VELVET_SESSION_SECRET = "test-session-secret";
  const game = new LongrunGame();
  await game.start();
  const { campaignId, sessionId, actorId } = game;
  const second = query<{ id: string }>(
    "SELECT id FROM campaign_actors WHERE campaign_id=? AND id<>?",
    campaignId,
    actorId,
  )[0]!.id;
  execute("INSERT INTO principals(id,display_name,is_local) VALUES('player-two','Second player',0)");
  execute("INSERT INTO campaign_memberships VALUES(?,'player-two','player',?)", campaignId, new Date().toISOString());
  execute("UPDATE campaign_actor_private_state SET controller_principal_id='player-two' WHERE actor_id=?", second);
  const get = (hero: string, principal: string | null, room = sessionId) =>
    game.app.inject({
      method: "GET",
      url: `/api/rpg/v1/campaigns/${campaignId}/rooms/${room}/actors/${hero}/play-sheet`,
      headers: principal ? { cookie: createSessionCookie(principal).split(";")[0]! } : {},
    });
  const sheetOf = async (hero = actorId) => {
    const response = await get(hero, null);
    expect(response.statusCode, response.body).toBe(200);
    return playSheetSchema.parse(response.json());
  };
  const apply = (effects: WorldEffect[], deed?: { actorId: string; kind: "theft"; npcId: string }) =>
    createRepository().applyWorldEffects(OWNER, {
      campaignId,
      sessionId,
      actorId,
      origin: "gm",
      sourceId: "test",
      idempotencyKey: randomUUID(),
      effects,
      ...(deed ? { deed } : {}),
    });

  // Who may look
  expect((await get(second, "player-two")).statusCode).toBe(200);
  expect((await get(actorId, "player-two")).statusCode).toBe(404);
  expect((await get(actorId, "stranger")).statusCode).toBe(404);
  expect((await get(actorId, null, "no-such-room")).statusCode).toBe(404);

  // What it says
  const [npc] = query<{ id: string; name: string }>(
    "SELECT npc_id id,public_name name FROM campaign_npcs_v28 WHERE campaign_id=? ORDER BY rowid LIMIT 1",
    campaignId,
  );
  const place = query<{ id: string }>(
    "SELECT location_id id FROM campaign_actor_locations_v28 WHERE campaign_id=? AND actor_id=?",
    campaignId,
    actorId,
  )[0]!.id;
  apply([{ kind: "npc.move", npcId: npc!.id, locationId: place }]);
  apply(
    [
      { kind: "item.gain", label: "damper log", quantity: 1 },
      { kind: "item.gain", label: "dagger", quantity: 1 },
      { kind: "goal.set", title: "Win the yard", steps: ["Talk to the crews", "Take the keys"] },
      { kind: "condition.set", actorId, condition: "poisoned", minutes: null },
    ],
    { actorId, kind: "theft", npcId: npc!.id },
  );
  const sheet = await sheetOf();
  expect(sheet.who).toMatchObject({
    name: "Tessel Venn",
    ancestry: "High Elf",
    level: 3,
    classes: [{ name: "Wizard" }],
  });
  expect(sheet.weapons[0]).toMatchObject({ name: "Quarterstaff", inHand: true, important: true, reachFeet: 5 });
  expect(sheet.weapons[0]!.can).not.toContain("give");
  const daggers = sheet.weapons.filter(({ name }) => name === "Dagger");
  expect(daggers.map(({ from }) => from).sort()).toEqual([`Taken from ${npc!.name}`, null].sort());
  expect(daggers[0]!.can).toEqual(
    expect.arrayContaining(["attack", "trick", "threaten", "wield", "give", "drop", "mention"]),
  );
  expect(sheet.weapons.find(({ name }) => name === "Light Crossbow")).toMatchObject({
    twoHanded: true,
    reachFeet: null,
    ammunition: { left: null },
  });
  expect(sheet.things.find(({ name }) => name === "damper log")).toMatchObject({
    kind: "keepsake",
    from: `Taken from ${npc!.name}`,
  });
  expect(sheet.things.find(({ kind }) => kind === "armour")).toMatchObject({ state: "worn" });
  expect(sheet.aims).toMatchObject([{ title: "Win the yard", steps: [{ done: false }, { done: false }] }]);
  expect(sheet.conditions).toMatchObject([{ name: "poisoned" }]);
  expect(sheet.magic!.spells.length).toBeGreaterThan(0);
  expect(sheet.magic!.spells.map(({ level }) => level)).toEqual(sheet.magic!.spells.map(({ level }) => level).sort());

  // Every single reference is one that a turn accepts.
  const references = picksOn(sheet);
  expect(new Set(references.map((value) => JSON.stringify(value))).size).toBe(references.length);
  for (let from = 0; from < references.length; from += 16) {
    const turn = await game.play("I think it over", { tag: "x" }, references.slice(from, from + 16));
    expect(turn.status, JSON.stringify(references.slice(from, from + 16))).toBe(200);
  }

  // A slot less, and nobody about.
  execute("UPDATE rpg_actor_resources SET current=0 WHERE actor_id=? AND name LIKE '%slot-%'", actorId);
  apply([{ kind: "npc.move", npcId: npc!.id, locationId: null }]);
  execute("DELETE FROM campaign_actor_locations_v28 WHERE actor_id=?", second);
  const alone = await sheetOf();
  const spent = alone.magic!.spells.find(({ level }) => level > 0)!;
  expect(spent).toMatchObject({
    ready: false,
    notNow: expect.stringContaining("no spell slot left"),
    can: ["mention"],
  });
  expect(alone.weapons[0]!.can).not.toContain("attack");

  // Quick enough to ask for after every turn.
  const repo = createRepository();
  repo.getPlaySheet(OWNER, campaignId, sessionId, actorId);
  // Time on the processor, so that a busy machine does not decide the test.
  const began = process.cpuUsage();
  for (let index = 0; index < 20; index += 1) repo.getPlaySheet(OWNER, campaignId, sessionId, actorId);
  const { user, system } = process.cpuUsage(began);
  const each = (user + system) / 20 / 1000;
  console.info(`play sheet: ${each.toFixed(1)} ms`);
  expect(each).toBeLessThan(15);
}, 240_000);
