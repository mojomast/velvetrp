/** Violence that is not aimed at an opponent: at a hero of the same party, or at somebody standing by. */
import path from "node:path";
import DatabaseDriver from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHARACTER_BUILDER_STANDARD_ARRAY, SRD_5_1_CHARACTER_BUILDER_ATTRIBUTE_IDS } from "@velvet/contracts";
import type { AttemptRuling, WorldEffect } from "@velvet/contracts";
import { orchestrateAdventureTurn, type AdventureAgentDependencies } from "../src/agent/adventureOrchestrator.js";
import { recordAttemptRuling, settleStoredAttempt } from "../src/autonomy/attemptResolver.js";
import { advanceCombat, combatFacts } from "../src/autonomy/autopilot.js";
import { defaultHarnessSettings, defaultProviderSettings } from "../src/defaults.js";
import { closeRepo, SRD_5_1_STARTER_CATALOG } from "../src/repo/index.js";
import { dmFixture } from "./fixtures/dmCampaign.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();
const OWNER = "local-owner";
const AT = "2036-01-01T00:00:00.000Z";
beforeEach(() => {
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) process.env[`FEATURE_RPG_${flag}`] = "true";
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) delete process.env[`FEATURE_RPG_${flag}`];
  closeRepo();
});

function query<T = any>(sql: string, ...values: unknown[]): T[] {
  const db = new DatabaseDriver(path.join(process.env.VELVET_DATA_DIR!, "velvet.sqlite"));
  try {
    const statement = db.prepare(sql);
    if (statement.reader) return statement.all(...values) as T[];
    statement.run(...values);
    return [];
  } finally {
    db.close();
  }
}

type Fighter = {
  id: string;
  actor: string | null;
  team: string;
  status: string;
  hp: number;
  max: number;
  initiative: number;
  label: string | null;
};
const fighters = () =>
  query<Fighter>(
    `SELECT combatant.combatant_id id,actor_id actor,team,status,hit_points hp,maximum_hit_points max,initiative,
      label.label FROM combatant LEFT JOIN encounter_combatant_label_v67 label USING(combatant_id)
      ORDER BY combatant.rowid`,
  );
const labelled = (name: string) => fighters().find((value) => value.label === name);
const running = () =>
  query<{ id: string; current: string | null }>(
    `SELECT encounter_id id,(SELECT actor_id FROM combatant WHERE combatant_id=current_turn_combatant_id) current
    FROM encounter WHERE status='active'`,
  )[0];
const health = (actorId: string) =>
  query<{ current: number }>("SELECT current FROM rpg_actor_resources WHERE actor_id=? AND name='health'", actorId)[0]!
    .current;
const conditions = (id: string) =>
  query<{ condition: string }>("SELECT condition FROM combat_conditions_v62 WHERE combatant_id=?", id).map(
    (row) => row.condition,
  );
const memories = (actorId: string) =>
  query<{ value: string }>(
    "SELECT value_text value FROM world_facts WHERE subject_id=? AND predicate LIKE 'attacked-by-%' AND superseded_at IS NULL",
    actorId,
  ).map((row) => row.value);

const deeds = () =>
  query("SELECT 1 FROM world_effect_commands WHERE json_extract(request_json,'$.deed.kind')='violence'").length;

async function scene(level: "autopilot" | "assisted" = "autopilot") {
  /** Whose rolls come up best; everybody else's come up worst. */
  const dice = { high: (_actorId: string | null | undefined) => false };
  const f = await dmFixture(true, {
    rng: { integer: (min, max) => (dice.high(running()?.current) ? max - 1 : min) },
  });
  if (level !== "assisted")
    f.repo.setCampaignAutonomy(OWNER, f.campaign.id, { level, maxBeatsPerTurn: 0, expectedRevision: 0 });
  query("INSERT INTO campaign_locations_v28 VALUES('ford',?,NULL,'The Ford','','public',?)", f.campaign.id, AT);
  const place = (actorId: string) =>
    query(
      "INSERT INTO campaign_actor_locations_v28 VALUES(?,?,'ford',?,0,?)",
      f.campaign.id,
      actorId,
      f.session.id,
      AT,
    );
  place(f.actorId);
  let npcs = 0;
  let keys = 0;
  const effects = (list: WorldEffect[], actorId: string | null = null) => {
    const { rejected } = f.repo.applyWorldEffects(OWNER, {
      campaignId: f.campaign.id,
      sessionId: f.session.id,
      actorId,
      origin: "gm",
      sourceId: "scene",
      idempotencyKey: `scene-${++keys}`,
      effects: list,
    });
    expect(rejected).toEqual([]);
  };
  const npc = (name: string) => {
    const persona = f.repo.createCharacter({
      name,
      age: 40,
      archetype: "Commoner",
      boundaries: "",
      fictionalConfirmed: true,
    });
    const { npcId } = f.repo.createCampaignNpc(OWNER, f.campaign.id, {
      personaId: persona.id,
      publicState: { name, description: "Tends the crossing." },
      privateState: { goals: "", gmNotes: "", merchantState: null },
      expectedRevision: npcs++,
      idempotencyKey: `npc-${npcs}`,
    }).npc;
    effects([{ kind: "npc.move", npcId, locationId: "ford" }]);
    return npcId;
  };
  const companion = (controller = OWNER) => {
    const persona = f.repo.createCharacter({
      name: "Brenna",
      age: 30,
      archetype: "Warden",
      boundaries: "",
      fictionalConfirmed: true,
    });
    const definitions = SRD_5_1_STARTER_CATALOG.definitions;
    const first = (kind: string) => definitions.find((entry) => entry.reference.kind === kind)!.reference;
    const draft = f.repo.createCharacterDraft(OWNER, f.campaign.id, {
      personaId: persona.id,
      controllerPrincipalId: OWNER,
      durability: "durable",
      allocation: {
        method: "standard-array",
        scores: Object.fromEntries(
          SRD_5_1_CHARACTER_BUILDER_ATTRIBUTE_IDS.map((id, i) => [id, CHARACTER_BUILDER_STANDARD_ARRAY[i]]),
        ) as never,
      },
      idempotencyKey: "draft-2",
    });
    const selected = f.repo.updateCharacterDraft(OWNER, draft.draft.id, {
      expectedRevision: 0,
      idempotencyKey: "select-2",
      selections: {
        race: first("race"),
        background: first("background"),
        class: first("class"),
        starterGrant: "kit",
      },
    } as never);
    const { actorId } = f.repo.finalizeCharacterDraft(OWNER, draft.draft.id, {
      expectedRevision: selected.draft.revision,
      idempotencyKey: "final-2",
    }).receipt;
    if (controller !== OWNER) {
      query("INSERT INTO principals(id,display_name,is_local) VALUES(?,'Second player',0)", controller);
      query("INSERT INTO campaign_memberships VALUES(?,?,'player',?)", f.campaign.id, controller, AT);
      query("UPDATE campaign_actor_private_state SET controller_principal_id=? WHERE actor_id=?", controller, actorId);
    }
    place(actorId);
    return actorId;
  };
  const advance = () => advanceCombat(f.repo, f.campaign.id, f.session.id, f.actorId);
  const declare = (declaration: string) => {
    const { turnId } = f.repo.createAdventureTurn(OWNER, {
      campaignId: f.campaign.id,
      timelineId: query<{ id: string }>("SELECT active_timeline_id id FROM campaigns")[0]!.id,
      sessionId: f.session.id,
      actorId: f.actorId,
      declaration,
      expectedCampaignRevision: f.repo.getCampaignAdministration(OWNER, f.campaign.id)!.revision,
      idempotencyKey: `turn-${++keys}`,
    });
    return f.repo.getAdventureTurn(OWNER, turnId) as Parameters<typeof recordAttemptRuling>[1];
  };
  /** One improvised act, ruled as given and settled, without the opposition's reply. */
  const act = (ruling: Partial<AttemptRuling>) => {
    const turn = declare("I lash out.");
    const fight = running();
    recordAttemptRuling(
      f.repo,
      turn,
      {
        kind: "check",
        summary: "You lash out",
        reason: "",
        check: { ability: "strength", skill: "athletics", difficulty: "medium", mode: "normal" },
        effectsOnSuccess: [],
        effectsOnFailure: [],
        ...ruling,
      } as AttemptRuling,
      fight ? { encounterId: fight.id } : null,
    );
    const outcome = settleStoredAttempt(f.repo, turn);
    const row = query<{ json: string | null }>(
      "SELECT result_json json FROM turn_attempt_executions WHERE turn_id=?",
      turn.turnId,
    )[0]!;
    const applied = row.json ? (JSON.parse(row.json).applied as { summary: string | null }[]) : [];
    return { outcome, turn, told: applied.map((entry) => entry.summary) };
  };
  /** A fight with Old Hob, up to the hero's turn. */
  const brawl = () => {
    const hob = npc("Old Hob");
    f.repo.initiateCombatFromTarget(OWNER, {
      campaignId: f.campaign.id,
      sessionId: f.session.id,
      actorId: f.actorId,
      target: { kind: "npc", npcId: hob },
      struckFirst: true,
      idempotencyKey: "brawl",
    });
    expect(running()?.current).toBe(f.actorId);
    return hob;
  };
  const say = (declaration: string) => {
    const reply = (name?: string, args?: unknown) => ({
      message: {
        role: "assistant" as const,
        content: name ? null : "complete",
        toolCalls: name ? [{ id: `call:${++keys}`, name, arguments: JSON.stringify(args) }] : [],
      },
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      model: { requestedModel: "fake", responseModel: "fake" },
    });
    const dependencies: AdventureAgentDependencies = {
      complete: async () => reply(),
      getProvider: async () => ({ ...defaultProviderSettings(), model: "fake" }),
      getHarness: async () => defaultHarnessSettings(),
      now: f.options.clock.now,
    };
    return orchestrateAdventureTurn(f.repo, declare(declaration).turnId, dependencies);
  };
  return { ...f, dice, npc, companion, effects, advance, act, brawl, say };
}
type Scene = Awaited<ReturnType<typeof scene>>;
const violence = (npcId: string, does?: "trip" | "hurt" | "blind" | "disarm"): Partial<AttemptRuling> => ({
  deed: { kind: "violence", npcId },
  ...(does ? { stunt: { target: npcId, does, touch: true, heavy: false } } : {}),
});

describe("lashing out at somebody who stands by", () => {
  it("draws them in on the other side, and a won trick lands on them", async () => {
    const f = await scene();
    const mira = f.npc("Mira Vane");
    const hob = f.brawl();
    f.dice.high = (id) => id === f.actorId;
    const { told } = f.act(violence("Mira Vane", "trip"));
    expect(told).toEqual(
      expect.arrayContaining(["Mira Vane joins the fight against Hero", "Mira Vane is knocked to the ground"]),
    );
    const joined = labelled("Mira Vane")!;
    expect(joined).toMatchObject({ team: "enemies", status: "active", hp: joined.max });
    expect(conditions(joined.id)).toEqual(["prone"]);
    expect(conditions(labelled("Old Hob")!.id)).toEqual([]);
    const spots = query("SELECT x,y,disposition FROM tactical_map_tokens_v58");
    expect(spots).toHaveLength(3);
    expect(new Set(spots.map(({ x, y }) => `${x},${y}`)).size).toBe(3);
    // The trick took the hero's turn; both opponents answer before the hero is up again.
    f.dice.high = () => false;
    f.advance();
    expect(running()?.current).toBe(f.actorId);
    const acted = query<{ id: string }>(
      `SELECT DISTINCT json_extract(canonical_result_json,'$.resolution.actingCombatantId') id FROM combat_receipts_v27`,
    ).map((row) => row.id);
    expect(acted).toEqual(expect.arrayContaining([joined.id, labelled("Old Hob")!.id]));
    // It is held against the hero, though the fight was already on.
    expect(
      query("SELECT 1 FROM world_effect_commands WHERE json_extract(request_json,'$.deed.npcId')=?", mira),
    ).toHaveLength(1);
    expect(mira).not.toBe(hob);
  }, 60_000);

  it("draws them in unhurt when the roll is lost, once, however often the turn is settled", async () => {
    const f = await scene();
    const mira = f.npc("Mira Vane");
    f.brawl();
    const { told, turn } = f.act({ ...violence(mira), kind: "automatic", check: null });
    expect(told).toEqual(expect.arrayContaining(["Mira Vane joins the fight against Hero"]));
    expect(labelled("Mira Vane")).toMatchObject({ hp: labelled("Mira Vane")!.max });
    expect(running()?.current).not.toBe(f.actorId);
    settleStoredAttempt(f.repo, turn);
    expect(fighters()).toHaveLength(3);
  }, 60_000);

  it("needs a blow: a threat, a scare or a helping hand leaves them out of it", async () => {
    const f = await scene();
    const mira = f.npc("Mira Vane");
    f.brawl();
    const frighten = { target: "Mira Vane", does: "frighten", touch: false, heavy: false } as const;
    f.act({ deed: { kind: "threat", npcId: mira }, stunt: frighten });
    expect(fighters()).toHaveLength(2);
    f.advance();
    f.act({ deed: { kind: "kindness", npcId: mira }, stunt: { ...frighten, does: "push", touch: true } });
    expect(fighters()).toHaveLength(2);
  }, 60_000);

  it("takes a blow for violence even when the ruling did not say so", async () => {
    const f = await scene();
    f.npc("Mira Vane");
    f.brawl();
    f.act({ deed: null, stunt: { target: "Mira Vane", does: "hurt", touch: true, heavy: false } });
    expect(labelled("Mira Vane")?.team).toBe("enemies");
  }, 60_000);

  it("draws in three at most, and the fourth attempt costs nothing", async () => {
    const f = await scene();
    const names = ["Mira Vane", "Tam Reed", "Jory Pike", "Wen Ash"];
    const people = names.map((name) => f.npc(name));
    f.brawl();
    for (const npcId of people.slice(0, 3)) {
      f.act(violence(npcId));
      f.advance();
      expect(running()?.current).toBe(f.actorId);
    }
    expect(fighters()).toHaveLength(5);
    const { outcome } = f.act(violence(people[3]!));
    expect(outcome).toMatchObject({
      kind: "impossible",
      message: expect.stringContaining("You still have your action"),
    });
    expect(fighters()).toHaveLength(5);
    expect(running()?.current).toBe(f.actorId);
  }, 90_000);

  it("is refused against whoever fights beside the hero", async () => {
    const f = await scene();
    const mira = f.npc("Mira Vane");
    f.effects([{ kind: "npc.join", npcId: mira }], f.actorId);
    f.companion();
    f.brawl();
    for (const friend of [mira, "Brenna"]) {
      const { outcome } = f.act(violence(friend, "trip"));
      expect(outcome).toMatchObject({ kind: "impossible", message: expect.stringContaining("on your side") });
    }
    expect(running()?.current).toBe(f.actorId);
  }, 60_000);

  it("still means the opponent when an opponent is named", async () => {
    const f = await scene();
    f.npc("Mira Vane");
    const hob = f.brawl();
    f.dice.high = (id) => id === f.actorId;
    f.act(violence(hob, "trip"));
    expect(fighters()).toHaveLength(2);
    expect(conditions(labelled("Old Hob")!.id)).toEqual(["prone"]);
  }, 60_000);
});

describe("turning on another hero", () => {
  const duel = async (f: Scene, brenna: string, ruling = violence(brenna)) => {
    const result = f.act(ruling);
    expect(fighters().map(({ actor, team }) => [actor, team])).toEqual([
      [f.actorId, "allies"],
      [brenna, "enemies"],
    ]);
    return result;
  };

  it("starts a duel with the attacker up first, and is remembered", async () => {
    const f = await scene();
    const brenna = f.companion();
    const mira = f.npc("Mira Vane");
    const { told } = await duel(f, brenna, violence("Brenna", "disarm"));
    expect(told).toContain("Hero and Brenna come to blows");
    // The blow missed, so the turn is still the attacker's.
    expect(running()?.current).toBe(f.actorId);
    expect(memories(brenna)).toEqual(["Hero attacked Brenna"]);
    // Somebody standing by stays out of it.
    const { outcome } = f.act(violence(mira));
    expect(outcome).toMatchObject({ kind: "impossible", message: expect.stringContaining("stays out of it") });
    expect(fighters()).toHaveLength(2);
  }, 60_000);

  it("lands a won trick at once", async () => {
    const f = await scene();
    const brenna = f.companion();
    f.dice.high = () => true;
    const { told } = await duel(f, brenna, violence(brenna, "trip"));
    expect(told).toContain("Brenna is knocked to the ground");
    expect(running()?.current).toBe(brenna);
  }, 60_000);

  it.each(["the attacker", "the one attacked"])(
    "ends when %s is knocked out, and nobody dies",
    async (loser) => {
      const f = await scene();
      const brenna = f.companion();
      const [winner, beaten] = loser === "the attacker" ? [brenna, f.actorId] : [f.actorId, brenna];
      query("UPDATE rpg_actor_resources SET current=1 WHERE name='health' AND actor_id=?", beaten);
      await duel(f, brenna);
      f.dice.high = (id) => id === winner;
      for (let turn = 0; turn < 12 && running(); turn += 1) {
        const { id: combatId } = running()!;
        const state = f.repo.getCombatState(OWNER, combatId)!;
        const attack = state.legalActions.find((action) => action.kind === "attack");
        f.repo.resolveCombatAction(OWNER, combatId, {
          legalActionId: attack?.legalActionId ?? "end-turn",
          targetIds: attack ? [attack.targetIds[0]!] : [],
          choices: [],
          expectedRevision: state.revision,
          idempotencyKey: `blow-${turn}`,
        });
        f.advance();
      }
      expect(running()).toBeUndefined();
      expect(fighters().map(({ actor, status }) => [actor, status])).toEqual(
        [f.actorId, brenna].map((id) => [id, id === beaten ? "stable" : "active"]),
      );
      expect(health(beaten)).toBe(1);
      expect(memories(brenna)).toEqual([
        loser === "the attacker"
          ? "Hero attacked Brenna, and Brenna knocked Hero out"
          : "Hero attacked Brenna and knocked Brenna out",
      ]);
      expect(query("SELECT 1 FROM world_facts WHERE predicate IN ('party-defeated','party-slain')")).toEqual([]);
      expect(query("SELECT 1 FROM reward_bundle")).toEqual([]);
      const lines = combatFacts(f.campaign.id, f.session.id, AT).map((fact) => fact.line);
      expect(lines.at(-1)).toMatch(/is knocked out, and the fight is over/u);
    },
    90_000,
  );

  it("is refused when somebody else plays that hero, by whatever words", async () => {
    const f = await scene();
    const brenna = f.companion("player-two");
    f.npc("Mira Vane");
    const { outcome } = f.act(violence(brenna, "trip"));
    expect(outcome).toMatchObject({ kind: "impossible", message: expect.stringContaining("another player") });
    const said = await f.say("I attack Brenna.");
    expect(said.hold).toMatchObject({ reason: "combat-refused", message: expect.stringContaining("another player") });
    expect(fighters()).toEqual([]);
    expect(memories(brenna)).toEqual([]);
    // Nothing happened, so nobody has seen anything.
    expect(deeds()).toBe(0);
  }, 60_000);

  it("works by plain declaration too", async () => {
    const f = await scene();
    const brenna = f.companion();
    f.npc("Mira Vane");
    await f.say("I attack Brenna.");
    expect(running()?.current).toBe(f.actorId);
    expect(deeds()).toBe(1);
    expect(memories(brenna)).toEqual(["Hero attacked Brenna"]);
  }, 60_000);

  it("is not started by a trick that is no blow", async () => {
    const f = await scene();
    f.companion();
    f.act({ deed: null, stunt: { target: "Brenna", does: "push", touch: true, heavy: false } });
    expect(fighters()).toEqual([]);
  }, 60_000);

  it("is taken back by a rewind, memory and all", async () => {
    const f = await scene();
    const brenna = f.companion();
    const [timeline] = query<{ id: string; revision: number }>("SELECT id,revision FROM campaign_timelines");
    const revision = () => f.repo.getCampaignAdministration(OWNER, f.campaign.id)!.revision;
    const checkpoint = f.repo.createCampaignCheckpoint(OWNER, f.campaign.id, {
      timelineId: timeline!.id,
      timelineRevision: timeline!.revision,
      label: "Before",
      expectedRevision: revision(),
      idempotencyKey: "before",
    } as never).value.id;
    // Straight through the world's own command: a rewind waits for unfinished turns.
    f.effects([{ kind: "encounter.start", npcId: brenna, struckFirst: true }], f.actorId);
    expect(memories(brenna)).toHaveLength(1);
    expect(running()).toBeDefined();
    f.repo.restoreCampaignCheckpoint(OWNER, f.campaign.id, {
      checkpointId: checkpoint,
      expectedRevision: revision(),
      idempotencyKey: "back",
    } as never);
    expect(memories(brenna)).toEqual([]);
    expect(running()).toBeUndefined();
  }, 60_000);

  it("stays an ordinary fight in an assisted campaign: no refusal, no memory, and one can lie dying", async () => {
    const f = await scene("assisted");
    const brenna = f.companion("player-two");
    query("UPDATE rpg_actor_resources SET current=1 WHERE name='health' AND actor_id=?", brenna);
    f.repo.initiateCombatFromTarget(OWNER, {
      campaignId: f.campaign.id,
      sessionId: f.session.id,
      actorId: f.actorId,
      target: { kind: "actor", actorId: brenna },
      struckFirst: true,
      idempotencyKey: "assisted",
    });
    expect(memories(brenna)).toEqual([]);
    f.dice.high = (id) => id === f.actorId;
    const state = f.repo.getCombatState(OWNER, running()!.id)!;
    const attack = state.legalActions.find((action) => action.kind === "attack")!;
    f.repo.resolveCombatAction(OWNER, running()!.id, {
      legalActionId: attack.legalActionId,
      targetIds: [attack.targetIds[0]!],
      choices: [],
      expectedRevision: state.revision,
      idempotencyKey: "blow",
    });
    expect(fighters()[1]!.status).toMatch(/unconscious|dead/u);
  }, 60_000);
});
