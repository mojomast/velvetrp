/** What the player picked on the sheet decides with what, how and at whom, whatever the ruling says. */
import { randomUUID } from "node:crypto";
import path from "node:path";
import DatabaseDriver from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { personReference, skillReference, type SheetReference, type WorldEffect } from "@velvet/contracts";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { createSessionCookie } from "../src/http/requestPrincipal.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { LongrunGame, OWNER, execute, query, type CheckSpec, type RulingSpec } from "./fixtures/longrunCampaign.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();
beforeEach(() => {
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) process.env[`FEATURE_RPG_${flag}`] = "true";
});
afterEach(async () => {
  await settleAutopilotBackground();
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) delete process.env[`FEATURE_RPG_${flag}`];
  closeRepo();
});

const CHECK: CheckSpec = { ability: "charisma", skill: "persuasion", difficulty: "very-easy", mode: "normal" };
const item = (id: string): SheetReference => ({ section: "inventory", key: `item:${id}` });
const ability = (id: string): SheetReference => ({ section: "attributes", key: id });

/** Gives everybody in the fight the health to outlast it, which production only allows through a combat event. */
function sturdy(): void {
  const db = new DatabaseDriver(path.join(process.env.VELVET_DATA_DIR!, "velvet.sqlite"));
  const guards = db
    .prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger' AND tbl_name='combatant'")
    .all() as {
    name: string;
    sql: string;
  }[];
  for (const guard of guards) db.exec(`DROP TRIGGER ${guard.name}`);
  db.exec("UPDATE combatant SET hit_points=90,maximum_hit_points=90");
  for (const guard of guards) db.exec(guard.sql);
  db.exec("UPDATE rpg_actor_resources SET current=90,max=90 WHERE name='health'");
  db.close();
}

async function start() {
  const game = new LongrunGame();
  await game.start();
  const { campaignId, sessionId, actorId } = game;
  const stored = () => {
    const row = query<{ ruling: string; result: string | null; state: string }>(
      "SELECT ruling_json ruling,result_json result,state FROM turn_attempt_executions ORDER BY rowid DESC LIMIT 1",
    )[0]!;
    return { ...JSON.parse(row.ruling), ...(row.result ? JSON.parse(row.result) : {}), state: row.state } as any;
  };
  const rule = (text: string, picked: SheetReference[], ruling: Partial<RulingSpec> = {}) =>
    game.play(text, { tag: "x", ruling: { kind: "automatic", summary: "You try it.", ...ruling } }, picked);
  const entry = (name: string) =>
    query<{ id: string }>(
      "SELECT entry_id id FROM rpg_inventory_entries_v25 WHERE actor_id=? AND item_definition_id=? ORDER BY rowid",
      actorId,
      `srd-5.1:item:${name}`,
    ).map((row) => row.id);
  const inHand = () =>
    query<{ item: string }>(
      "SELECT item_definition_id item FROM rpg_inventory_entries_v25 WHERE actor_id=? AND equipped=1 AND slot_key='hand'",
      actorId,
    ).map((row) => row.item.split(":").at(-1));
  const here = query<{ id: string; name: string }>(
    `SELECT npc_id id,public_name name FROM campaign_npcs_v28 WHERE campaign_id=? AND public_name NOT LIKE 'passer%'
    ORDER BY rowid LIMIT 2`,
    campaignId,
  );
  const place = query<{ id: string }>(
    "SELECT location_id id FROM campaign_actor_locations_v28 WHERE campaign_id=? AND actor_id=?",
    campaignId,
    actorId,
  )[0]!.id;
  /** The game master sets the scene. */
  const apply = (effects: WorldEffect[]) =>
    createRepository().applyWorldEffects(OWNER, {
      campaignId,
      sessionId,
      actorId,
      origin: "gm",
      sourceId: "test",
      idempotencyKey: randomUUID(),
      effects,
    });
  /** Starts a fight that nobody loses in a round or two, with the hero up first. */
  const fight = (npcId: string) => {
    const { combat } = createRepository().initiateCombatFromTarget(OWNER, {
      campaignId,
      sessionId,
      actorId,
      target: { kind: "npc", npcId },
      struckFirst: true,
      idempotencyKey: randomUUID(),
    });
    sturdy();
    return combat.encounterId;
  };
  const rewindable = async () => {
    const timeline = query<{ id: string; revision: number }>(
      `SELECT timeline.id,timeline.revision FROM campaigns campaign JOIN campaign_timelines timeline
        ON timeline.id=campaign.active_timeline_id`,
    )[0]!;
    const post = async (path: string, payload: object) => {
      const response = await game.http("POST", `/api/rpg/v1/campaigns/${campaignId}/${path}`, {
        ...payload,
        expectedRevision: game.revision(),
        idempotencyKey: randomUUID(),
      });
      expect(response.statusCode, `${path} ${response.body}`).toBeLessThan(300);
      return response.json();
    };
    const made = await post("checkpoints", {
      timelineId: timeline.id,
      timelineRevision: timeline.revision,
      label: "before",
    });
    return async () => post("checkpoint-restores", { checkpointId: made.checkpoint.id });
  };
  apply(here.map(({ id }) => ({ kind: "npc.move", npcId: id, locationId: place })));
  const heroes = query<{ id: string; name: string }>(
    `SELECT actor.id,persona.name FROM campaign_actors actor JOIN campaign_characters hero
      ON hero.id=actor.campaign_character_id JOIN characters persona ON persona.id=hero.character_id
    WHERE actor.campaign_id=? AND actor.id<>?`,
    campaignId,
    actorId,
  );
  return { game, campaignId, sessionId, actorId, stored, rule, entry, inHand, here, heroes, apply, fight, rewindable };
}

const fighting = () => query("SELECT 1 FROM encounter WHERE status='active'").length > 0;

describe("how", () => {
  it("rolls the picked skill, trained or not, and says so", async () => {
    const f = await start();
    await f.rule("I get the clerk to let me see the ledger", [skillReference("acrobatics")], {
      kind: "check",
      check: CHECK,
    });
    expect(f.stored().result.check).toMatchObject({ ability: "Dexterity", skill: "Acrobatics" });
    await f.rule("I force the shutter open", [ability("strength")], {
      kind: "check",
      check: { ...CHECK, ability: "dexterity", skill: "sleight of hand" },
    });
    expect(f.stored().result.check).toMatchObject({ ability: "Strength", skill: null });
    await f.rule("I force the grate open", [ability("strength")], {
      kind: "check",
      check: { ...CHECK, ability: "strength", skill: "athletics" },
    });
    expect(f.stored().result.check).toMatchObject({ ability: "Strength", skill: "Athletics" });
  }, 60_000);

  it("starts no roll by itself, and is of no use where it plainly cannot help", async () => {
    const f = await start();
    await f.rule("I hang my coat on the peg", [skillReference("athletics")]);
    expect(f.stored().result.check).toBeNull();
    await f.rule("I recall who built this place", [skillReference("athletics")], {
      kind: "check",
      check: { ...CHECK, ability: "intelligence", skill: "history" },
    });
    expect(f.stored().result).toMatchObject({
      check: { skill: "History" },
      noted: "Athletics is no help with this",
    });
    const [transcript] = (
      await f.game.http(
        "GET",
        `/api/rpg/v1/adventure-turns/transcript?campaignId=${f.campaignId}&sessionId=${f.sessionId}`,
      )
    )
      .json()
      .turns.slice(-1);
    expect(transcript.changes).toContain("Athletics is no help with this");
  }, 60_000);

  it("tells the planner, the standalone ruling and the narrator, in few words", async () => {
    const f = await start();
    const person = f.here[0]!;
    await f.game.play(
      "I flip over the counter past them",
      {
        tag: "x",
        ruling: { kind: "conversation", summary: "Talk" },
        retry: { kind: "check", summary: "You flip.", check: CHECK },
      },
      [skillReference("acrobatics"), item(f.entry("dagger")[0]!), personReference(person.name)],
    );
    for (const purpose of ["planning", "ruling", "narration"]) {
      const text = f.game.providerRecords.filter((record) => record.purpose === purpose).at(-1)!.text;
      const block = JSON.parse(text).find(({ content }: any) => content?.startsWith("PICKED BY THE PLAYER"))?.content;
      expect(block, purpose).toContain("how: Acrobatics");
      expect(block).toContain("with: Dagger");
      expect(block).toContain(`at or with: ${person.name}`);
      expect(block.length / 4).toBeLessThan(120);
    }
    expect(f.stored().result.check.skill).toBe("Acrobatics");
  }, 60_000);
});

describe("with what", () => {
  it("draws the picked weapon for a declared attack and strikes with it", async () => {
    const f = await start();
    expect(f.inHand()).toEqual(["quarterstaff"]);
    const target = f.here[0]!;
    await f.game.play(`I attack ${target.name}`, { tag: "x" }, [
      item(f.entry("dagger")[0]!),
      personReference(target.name),
    ]);
    // A lucky first blow may already have ended it, so what counts is that there was a fight.
    expect(query("SELECT 1 FROM encounter WHERE status<>'preparing'")).toHaveLength(1);
    expect(f.inHand()).toEqual(["dagger"]);
    const turns = (
      await f.game.http(
        "GET",
        `/api/rpg/v1/adventure-turns/transcript?campaignId=${f.campaignId}&sessionId=${f.sessionId}`,
      )
    ).json().turns;
    expect(turns.at(-1).changes).toEqual(expect.arrayContaining([expect.stringContaining("takes the Dagger in hand")]));
  }, 60_000);

  it("changes weapons in the middle of a fight, and strikes the opponent who was picked", async () => {
    const f = await start();
    const [first, second] = f.here;
    f.fight(first!.id);
    f.apply([{ kind: "fight.join", npcId: second!.id }]);
    sturdy();
    await f.game.play("I shoot, keeping my distance", { tag: "x" }, [
      item(f.entry("light-crossbow")[0]!),
      personReference(second!.name),
    ]);
    expect(f.inHand()).toEqual(["light-crossbow"]);
    const asked = f.game.providerRecords.find(({ purpose }) => purpose === "combat")!.text;
    expect(new Set(asked.match(/Basic attack against Enemy combatant \d/gu)).size).toBe(1);
    const struck = query<{ label: string }>(
      `SELECT label.label FROM combat_commands_v27 command JOIN encounter_combatant_label_v67 label
        ON label.combatant_id=json_extract(command.canonical_request_json,'$.targetIds[0]')
      WHERE command.actor_id=? AND command.command_type='resolve_action'`,
      f.actorId,
    );
    expect(struck.map(({ label }) => label)).toEqual([second!.name]);
  }, 60_000);

  it("puts the weapon back after a rewind", async () => {
    const f = await start();
    await f.rule("I hang my coat on the peg", []);
    const rewind = await f.rewindable();
    await f.rule("I draw it and lay it on the table", [item(f.entry("dagger")[0]!)]);
    expect(f.inHand()).toEqual(["dagger"]);
    await rewind();
    expect(f.inHand()).toEqual(["quarterstaff"]);
  }, 60_000);

  it("draws nothing for mere talk of a weapon, and draws it for a threat", async () => {
    const f = await start();
    const dagger = f.entry("dagger")[0]!;
    const target = f.here[0]!;
    await f.rule("I ask whether anybody has seen a blade like this?", [item(dagger)], { kind: "conversation" });
    expect(f.inHand()).toEqual(["quarterstaff"]);
    await f.rule("I show them who gives the orders here", [item(dagger), personReference(target.name)], {
      kind: "check",
      check: { ...CHECK, skill: "intimidation" },
      deed: { kind: "threat", npcId: null },
    });
    expect(f.inHand()).toEqual(["dagger"]);
    expect(f.stored().ruling.deed.npcId).toBe(target.id);
  }, 60_000);

  it("says why a weapon cannot be used, and nothing is spent", async () => {
    const f = await start();
    execute(
      "UPDATE rpg_inventory_entries_v25 SET item_definition_id='srd-5.1:item:shield',grip_key=NULL,hand_key='off' WHERE entry_id=?",
      f.entry("quarterstaff")[0]!,
    );
    const target = f.here[0]!;
    const turn = await f.game.play(`I shoot ${target.name}`, { tag: "x" }, [item(f.entry("light-crossbow")[0]!)]);
    expect(turn.narration).toMatch(/Crossbow needs both hands, and your Shield is on your arm/u);
    expect(turn.outcome).toBe("done");
    expect(fighting()).toBe(false);
    expect(f.game.providerRecords.filter(({ purpose }) => purpose === "planning")).toHaveLength(0);
  }, 60_000);

  it("moves that very thing and never its twin", async () => {
    const f = await start();
    const old = f.entry("dagger")[0]!;
    await f.rule("I pick up a dagger from the floor", [], {
      onSuccess: () => [{ kind: "item.gain", label: "dagger", quantity: 1 }],
    });
    const fresh = f.entry("dagger").find((id) => id !== old)!;
    const friend = f.heroes[0]!;
    // The ruling names the other dagger, and the wrong hands.
    const wrong = (id: string): WorldEffect[] => [{ kind: "item.take", itemId: id, quantity: 1 }];
    await f.rule("I hand it over and wink, then sit down", [item(fresh), personReference(friend.name)], {
      onSuccess: () => wrong(old),
    });
    expect(f.entry("dagger")).toEqual([old]);
    expect(
      query("SELECT 1 FROM rpg_inventory_entries_v25 WHERE entry_id=? AND actor_id=?", fresh, friend.id),
    ).toHaveLength(1);
  }, 60_000);

  it("offers only the row of that thing to the exact lane, and takes it when the words are plain", async () => {
    const f = await start();
    const old = f.entry("dagger")[0]!;
    await f.rule("I pick up a dagger from the floor", [], {
      onSuccess: () => [{ kind: "item.gain", label: "dagger", quantity: 1 }],
    });
    const turn = await f.game.play("I drop my dagger", { tag: "x" }, [item(old)]);
    expect(turn.confirmations).toBe(1);
    const [proposal] = query<{ command: string; label: string }>(
      `SELECT candidate.private_command_json command,candidate.item_label label
      FROM adventure_inventory_proposal_bindings_v55 binding
      JOIN adventure_inventory_candidates_v55 candidate ON candidate.candidate_id=binding.candidate_id`,
    );
    expect(JSON.parse(proposal!.command)).toMatchObject({ kind: "drop", entryId: old });
  }, 60_000);

  it("lets go of a keepsake the ruling forgot to take", async () => {
    const f = await start();
    await f.rule("I pocket the damper log", [], {
      onSuccess: () => [{ kind: "item.gain", label: "damper log", quantity: 1 }],
    });
    const carried = () =>
      query("SELECT 1 FROM world_facts WHERE predicate LIKE 'carries-%' AND superseded_at IS NULL").length;
    expect(carried()).toBe(1);
    await f.rule("I give them the log", [item("carried:damper-log"), personReference(f.here[0]!.name)]);
    expect(carried()).toBe(0);
  }, 60_000);

  it("refuses something sold in the meantime", async () => {
    const f = await start();
    const dagger = f.entry("dagger")[0]!;
    execute("DELETE FROM rpg_inventory_entries_v25 WHERE entry_id=?", dagger);
    const turn = await f.game.play("I drop my dagger", { tag: "x" }, [item(dagger)]);
    expect(turn.status).toBe(409);
    expect(query("SELECT 1 FROM adventure_turns")).toHaveLength(0);
  }, 60_000);

  it("casts the picked spell through the exact lane, or says why it cannot be cast", async () => {
    const f = await start();
    const sheet = (await f.game.http("GET", `/api/rpg/v1/actors/${f.actorId}/gameplay-sheet`)).json();
    const power = sheet.knownPowers.find((value: any) => /magic missile/iu.test(value.label));
    const spell: SheetReference = {
      section: "powers",
      key: JSON.stringify([power.power.kind, power.power.packId, power.power.packVersion, power.power.definitionId]),
    };
    const target = f.here[0]!;
    f.fight(target.id);
    const uses = () =>
      query("SELECT 1 FROM adventure_exact_action_executions_v56 WHERE action_kind='combat-power'").length;
    const proposals = () => query("SELECT 1 FROM tool_proposals WHERE tool_name='combat_power_use'").length;
    // The model would have struck with the staff.
    await f.game.play(`I cast Magic Missile at ${target.name}`, { tag: "x" }, [spell, personReference(target.name)]);
    expect(proposals()).toBe(1);
    expect(uses()).toBe(1);
    expect(fighting()).toBe(true);
    execute("UPDATE rpg_actor_resources SET current=0 WHERE actor_id=? AND name LIKE '%slot-%'", f.actorId);
    const before = query("SELECT 1 FROM combat_commands_v27").length;
    const turn = await f.game.play(`I cast Magic Missile at ${target.name}`, { tag: "x" }, [spell]);
    expect(turn.narration).toMatch(/cannot use Magic Missile now: no spell slot left.*You still have your turn/u);
    expect(query("SELECT 1 FROM combat_commands_v27")).toHaveLength(before);
    // Asking about it is no attempt to cast it.
    const talk = await f.game.play("What does Magic Missile do?", { tag: "x" }, [spell]);
    expect(talk.narration).not.toMatch(/no spell slot/u);
  }, 60_000);
});

describe("at whom", () => {
  it("aims the deed and the trick at the person picked", async () => {
    const f = await start();
    const [first, second] = f.here;
    if (!second) throw new Error("the scene needs two people");
    const violence = (npcId: string): Partial<RulingSpec> => ({
      kind: "check",
      check: { ...CHECK, ability: "strength", skill: "athletics" },
      deed: { kind: "kindness", npcId },
    });
    await f.rule("I share my bread with them", [personReference(second.name)], violence(first!.id));
    expect(f.stored().ruling.deed).toEqual({ kind: "kindness", npcId: second.id });
    // Words that name somebody else outright win.
    await f.rule(`I share my bread with ${first!.name}`, [personReference(second.name)], violence(first!.id));
    expect(f.stored().ruling.deed.npcId).toBe(first!.id);
  }, 60_000);

  it("strikes whoever was picked when the words name nobody", async () => {
    const f = await start();
    const target = f.here.at(-1)!;
    await f.game.play("I attack him with my staff", { tag: "x" }, [personReference(target.name)]);
    expect(query("SELECT 1 FROM encounter WHERE status<>'preparing'")).toHaveLength(1);
    expect(
      query("SELECT 1 FROM encounter_combatant_label_v67 WHERE label=?", target.name).length +
        query("SELECT 1 FROM world_effect_commands WHERE json_extract(request_json,'$.deed.npcId')=?", target.id)
          .length,
    ).toBeGreaterThan(0);
  }, 60_000);

  it("knows nobody who is elsewhere or made up, and says the same of both", async () => {
    const f = await start();
    const [gone] = f.here;
    f.apply([{ kind: "npc.move", npcId: gone!.id, locationId: null }]);
    for (const name of ["Nobody At All", gone!.name]) {
      const turn = await f.game.play("I wave at them", { tag: "x" }, [personReference(name)]);
      expect(turn.status, name).toBe(409);
    }
    expect((await f.game.play("I wave at them", { tag: "x" }, [personReference(f.here[1]!.name)])).status).toBe(200);
  }, 60_000);
});

it("drinks the picked potion and no stronger one, in a fight and out of it", async () => {
  const f = await start();
  const left = (name: string) =>
    query<{ n: number }>("SELECT quantity n FROM rpg_inventory_entries_v25 WHERE entry_id=?", f.entry(name)[0]!)[0]!.n;
  const potion = item(f.entry("potion-of-healing-greater")[0]!);
  execute("UPDATE rpg_actor_resources SET current=3 WHERE name='health' AND actor_id=?", f.actorId);
  await f.game.play("I drink it", { tag: "x" }, [potion]);
  expect(left("potion-of-healing-greater")).toBe(9);
  f.fight(f.here[0]!.id);
  await f.game.play("I drink it", { tag: "x" }, [potion]);
  expect(left("potion-of-healing-greater")).toBe(8);
  expect(left("potion-of-healing-supreme")).toBe(10);
}, 60_000);

it("keeps somebody hidden a secret, and serves every signed-in player as themselves", async () => {
  process.env.VELVET_SESSION_SECRET = "test-session-secret";
  const f = await start();
  const clerk = f.here[1];
  f.apply([{ kind: "npc.introduce", name: "Velda Shade", about: "Somebody who watches from the gallery" }]);
  const [shade] = query<{ id: string; name: string }>(
    "SELECT npc_id id,public_name name FROM campaign_npcs_v28 WHERE public_name='Velda Shade'",
  );
  const db = new DatabaseDriver(path.join(process.env.VELVET_DATA_DIR!, "velvet.sqlite"));
  db.pragma("foreign_keys=OFF");
  db.prepare(
    `INSERT INTO campaign_generation_accepted_artifacts_v52(campaign_id,artifact_key,artifact_kind,visibility,
      canonical_json,canonical_digest,source_draft_id,server_resource_id,accepted_at)
    VALUES(?,'npc:shade','npc','gm','{}',?,'missing-draft',?,?)`,
  ).run(f.campaignId, "b".repeat(64), shade!.id, new Date().toISOString());
  db.close();
  const other = f.heroes[0]!;
  execute("INSERT INTO principals(id,display_name,is_local) VALUES('player-two','Second player',0)");
  execute("INSERT INTO campaign_memberships VALUES(?,'player-two','player',?)", f.campaignId, new Date().toISOString());
  execute("UPDATE campaign_actor_private_state SET controller_principal_id='player-two' WHERE actor_id=?", other.id);
  const say = (picked: SheetReference) =>
    f.game.app.inject({
      method: "POST",
      url: "/api/rpg/v1/adventure-turns/stream",
      headers: {
        "content-type": "application/json",
        cookie: createSessionCookie("player-two").split(";")[0]!,
      },
      payload: {
        campaignId: f.campaignId,
        sessionId: f.sessionId,
        actorId: other.id,
        declaration: "I wave",
        sheetReferences: [picked],
        expectedRevision: f.game.revision(),
        idempotencyKey: randomUUID(),
      },
    });
  const hidden = await say(personReference(shade!.name));
  const madeUp = await say(personReference("Nobody At All"));
  expect([hidden.statusCode, madeUp.statusCode]).toEqual([409, 409]);
  expect(hidden.json().detail).toBe(madeUp.json().detail);
  // Another player's belongings are not theirs to pick.
  expect((await say(item(f.entry("dagger")[0]!))).statusCode).toBe(409);
  expect((await say(personReference(clerk!.name))).statusCode).toBe(200);
  const [turn] = query<{ by: string; hero: string }>(
    "SELECT principal_id by,actor_id hero FROM adventure_turns ORDER BY rowid DESC LIMIT 1",
  );
  expect(turn).toEqual({ by: "player-two", hero: other.id });
  delete process.env.VELVET_SESSION_SECRET;
}, 60_000);

it("changes nothing in an assisted campaign", async () => {
  const f = await start();
  execute("UPDATE campaign_autonomy SET level='assisted' WHERE campaign_id=?", f.campaignId);
  const target = f.here[0]!;
  await f.game.play(`I attack ${target.name}`, { tag: "x" }, [item(f.entry("dagger")[0]!)]);
  expect(f.inHand()).toEqual(["quarterstaff"]);
  const text = f.game.providerRecords.find(({ purpose }) => purpose === "planning" || purpose === "combat")!.text;
  expect(text).toContain("PLAYER-SELECTED CHARACTER SHEET CONTEXT AT DECLARATION");
  expect(text).not.toContain("PICKED BY THE PLAYER");
}, 60_000);
