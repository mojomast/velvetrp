import DatabaseDriver from "better-sqlite3";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { orchestrateCampaignDmBeat } from "../src/agent/campaignDmOrchestrator.js";
import { declaresAttack, detectAttackTarget, ATTACK_VERBS } from "../src/agent/attackIntent.js";
import { orchestrateAdventureTurn, type AdventureAgentDependencies } from "../src/agent/adventureOrchestrator.js";
import { deliberateHoldNarration } from "../src/routes/rpg/v1/adventureTurns.js";
import { SRD_5_1_STARTER_CATALOG } from "../src/repo/index.js";
import { defaultHarnessSettings, defaultProviderSettings } from "../src/defaults.js";
import type { ProviderCompletionInput } from "../src/provider/index.js";
import { dmDependencies, dmFixture } from "./fixtures/dmCampaign.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();

const OWNER = "local-owner";
const AT = "2036-01-01T00:00:00.000Z";
const CULTIST = "srd-5.1:enemy-template:cultist";

const database = () => new DatabaseDriver(path.join(process.env.VELVET_DATA_DIR!, "velvet.sqlite"));

type Fixture = Awaited<ReturnType<typeof fixture>>;

async function fixture() {
  const base = await dmFixture(true);
  let npcRevision = 0;
  const createNpc = (name: string, description: string, key: string) => {
    const persona = base.repo.createCharacter({
      name,
      age: 40,
      archetype: "Commoner",
      boundaries: "",
      fictionalConfirmed: true,
    });
    return base.repo.createCampaignNpc(OWNER, base.campaign.id, {
      personaId: persona.id,
      publicState: { name, description },
      privateState: { goals: "", gmNotes: "", merchantState: null },
      expectedRevision: npcRevision++,
      idempotencyKey: key,
    }).npc;
  };
  const hob = createNpc("Old Hob", "The village ferryman who tends the crossing.", "attack-npc-hob");
  const watch = createNpc("Gate Watch", "A loyal guard at the east gate.", "attack-npc-watch");
  const turnAs = (principalId: string, declaration: string, key: string) =>
    base.repo.createAdventureTurn(principalId, {
      campaignId: base.campaign.id,
      timelineId: base.campaign.activeTimelineId,
      sessionId: base.session.id,
      actorId: base.actorId,
      declaration,
      expectedCampaignRevision: base.repo.getCampaignAdministration(OWNER, base.campaign.id)!.revision,
      idempotencyKey: key,
    });
  return { ...base, hob, watch, turn: (declaration: string, key: string) => turnAs(OWNER, declaration, key), turnAs };
}

function deps(f: Fixture, complete: AdventureAgentDependencies["complete"]): AdventureAgentDependencies {
  return {
    complete,
    getProvider: async () => ({ ...defaultProviderSettings(), model: "attack-fixture" }),
    getHarness: async () => defaultHarnessSettings(),
    now: f.options.clock.now,
  };
}

/** Records every planning dispatch and answers with a plain completed decision (no tool calls). */
function recorder() {
  const calls: ProviderCompletionInput[] = [];
  const complete: AdventureAgentDependencies["complete"] = async (input) => {
    calls.push(input);
    return {
      message: { role: "assistant", content: "Private planning prose is discarded.", toolCalls: [] },
      usage: null,
      model: { requestedModel: "attack-fixture", responseModel: "attack-fixture" },
    };
  };
  return { calls, complete };
}

describe("detectAttackTarget", () => {
  const candidates = [
    { kind: "npc" as const, id: "npc-hob", name: "Old Hob" },
    { kind: "npc" as const, id: "npc-ferryman", name: "Ferryman" },
    { kind: "actor" as const, id: "actor-bram", name: "Bram the Bold" },
  ];

  it("keeps the violent verb vocabulary in one exported constant", () => {
    expect(ATTACK_VERBS).toEqual([
      "attack",
      "hit",
      "strike",
      "stab",
      "swing at",
      "slash",
      "shoot",
      "kill",
      "fight",
      "draw on",
      "charge",
      "punch",
      "kick",
      "throw at",
    ]);
    expect(Object.isFrozen(ATTACK_VERBS)).toBe(true);
  });

  it.each([
    ["I attack Old Hob with my sword.", "npc-hob"],
    ["I hit Hob.", "npc-hob"],

    ["I am attacking Old Hob", "npc-hob"],

    ["I swing at Old Hob", "npc-hob"],
    ["I throw at Hob", "npc-hob"],
    ["I shoot the ferryman", "npc-ferryman"],
    ["I attack Bram", "actor-bram"],
    ["I fight Bram the Bold", "actor-bram"],
  ])("matches an attack declaration %s", (declaration, expectedId) => {
    expect(detectAttackTarget(declaration, candidates)?.id).toBe(expectedId);
  });

  it.each([
    ["I greet Old Hob.", "no violent verb"],
    ["I stab Hob's boat", "property is not its owner"],
    ["I attack the goblin near Hob", "name is not the object"],
    ["I attack Hob and Bram", "multiple targets"],
    ["she attacks Old Hob", "not the declaring actor"],
    ["I do not attack Hob", "negation"],
    ["I ask Hob who attacked the caravan", "reported speech"],
    ["If Hob attacks, I will flee", "conditional"],
    ["Hob attacks me", "wrong subject"],
    ["I don't attack Hob", "contracted negation"],
    ["Tell me about Old Hob.", "no violent verb"],
    ["I attack the watchman.", "role-only reference is not a public name"],
    ["I attack the dragon.", "unknown target"],
    ["I attack Hobgoblin.", "word-boundary safety"],
    ["I attack the Hobs.", "plural does not match a singular name token"],
    ["", "empty declaration"],
    ["I attack.", "no named target"],
  ])("returns null for %s (%s)", (declaration) => {
    expect(detectAttackTarget(declaration, candidates)).toBeNull();
  });

  it("returns null when no candidate list is supplied", () => {
    expect(detectAttackTarget("I attack Old Hob", [])).toBeNull();
  });

  it("prefers the most specific full name and refuses unresolved name collisions", () => {
    const nested = [
      { kind: "npc" as const, id: "npc-hob", name: "Hob" },
      { kind: "npc" as const, id: "npc-old-hob", name: "Old Hob" },
    ];
    expect(detectAttackTarget("I attack Old Hob", nested)?.id).toBe("npc-old-hob");
    expect(detectAttackTarget("I attack Hob", nested)?.id).toBe("npc-hob");
    const colliding = [
      { kind: "npc" as const, id: "npc-hob-corr", name: "Hob Corr" },
      { kind: "npc" as const, id: "npc-hob-vale", name: "Hob Vale" },
    ];
    expect(detectAttackTarget("I attack Hob", colliding)).toBeNull();
    expect(detectAttackTarget("I attack Hob Corr", colliding)?.id).toBe("npc-hob-corr");
  });
});

describe("player attack declarations initiate real combat", () => {
  it("materializes and starts a fixture NPC encounter with the resolved template and tactical map", async () => {
    const f = await fixture();
    try {
      const created = f.turn("I attack Old Hob with my longsword.", "attack-create");
      const dispatch = recorder();
      const result = await orchestrateAdventureTurn(f.repo, created.turnId, deps(f, dispatch.complete));

      expect(result.outcome, JSON.stringify(result.turn)).toBe("completed");
      expect(dispatch.calls).toHaveLength(1);
      // The rest of the turn already sees the active encounter and its legal combat actions.
      expect(dispatch.calls[0]!.tools?.map((tool) => tool.name)).toContain("combat_action.execute");

      const db = database();
      try {
        const encounters = db
          .prepare("SELECT encounter_id,status FROM encounter WHERE campaign_id=?")
          .all(f.campaign.id) as Array<{ encounter_id: string; status: string }>;
        expect(encounters).toHaveLength(1);
        expect(encounters[0]!.status).toBe("active");
        expect(
          db
            .prepare(
              "SELECT pack_id,pack_version,definition_id FROM encounter_enemy_provenance_v31 WHERE encounter_id=?",
            )
            .get(encounters[0]!.encounter_id),
        ).toEqual({
          pack_id: SRD_5_1_STARTER_CATALOG.manifest.packId,
          pack_version: SRD_5_1_STARTER_CATALOG.manifest.packVersion,
          definition_id: CULTIST,
        });
        const map = db
          .prepare("SELECT map_id,mode,active FROM tactical_maps_v58 WHERE encounter_id=?")
          .get(encounters[0]!.encounter_id) as { map_id: string; mode: string; active: number } | undefined;
        expect(map).toMatchObject({ mode: "combat", active: 1 });
        const tokens = db
          .prepare("SELECT disposition,label FROM tactical_map_tokens_v58 WHERE map_id=? ORDER BY token_id")
          .all(map!.map_id) as Array<{ disposition: string; label: string }>;
        expect(tokens).toHaveLength(2);
        expect(tokens.some((token) => token.disposition === "friendly")).toBe(true);
        expect(tokens.some((token) => token.disposition === "hostile")).toBe(true);
      } finally {
        db.close();
      }

      const candidates = f.repo.listCombatInitiationCandidates(OWNER, f.campaign.id, f.session.id, f.actorId);
      expect(candidates).toContainEqual({ kind: "npc", id: f.hob.npcId, name: "Old Hob" });
      expect(candidates.some((candidate) => candidate.kind === "actor" && candidate.id === f.actorId)).toBe(false);
    } finally {
      f.repo.close();
    }
  });

  it.each([
    ["I greet Old Hob politely.", "attack-no-verb"],
    ["I attack the unseen dragon.", "attack-unknown-target"],
  ])("leaves no encounter for %s", async (declaration, key) => {
    const f = await fixture();
    try {
      const created = f.turn(declaration, key);
      const dispatch = recorder();
      const result = await orchestrateAdventureTurn(f.repo, created.turnId, deps(f, dispatch.complete));

      expect(result.outcome).toBe("completed");
      expect(dispatch.calls).toHaveLength(1);
      const db = database();
      try {
        expect(db.prepare("SELECT count(*) count FROM encounter WHERE campaign_id=?").get(f.campaign.id)).toEqual({
          count: 0,
        });
      } finally {
        db.close();
      }
    } finally {
      f.repo.close();
    }
  });

  it("never materializes a second encounter while one is already active", async () => {
    const f = await fixture();
    try {
      const prepared = f.prepare();
      f.repo.startEncounter(OWNER, prepared.encounterId, {
        expectedRevision: prepared.revision,
        idempotencyKey: "attack-active-start",
      });
      const created = f.turn("I attack Gate Watch.", "attack-active");
      const dispatch = recorder();
      const result = await orchestrateAdventureTurn(f.repo, created.turnId, deps(f, dispatch.complete));

      expect(result.outcome).toBe("completed");
      const db = database();
      try {
        expect(db.prepare("SELECT count(*) count FROM encounter WHERE campaign_id=?").get(f.campaign.id)).toEqual({
          count: 1,
        });
        expect(
          db
            .prepare(
              `SELECT provenance.definition_id definition_id FROM encounter_enemy_provenance_v31 provenance
          WHERE provenance.campaign_id=?`,
            )
            .get(f.campaign.id),
        ).toEqual({ definition_id: f.enemy.definitionId });
      } finally {
        db.close();
      }
    } finally {
      f.repo.close();
    }
  });

  it("does not initiate combat from an observer turn", async () => {
    const f = await fixture();
    try {
      const player = "attack-observer-principal";
      const db = database();
      db.pragma("foreign_keys=ON");
      db.prepare("INSERT INTO principals(id,display_name,is_local) VALUES(?,?,0)").run(player, player);
      db.prepare("INSERT INTO campaign_memberships(campaign_id,principal_id,role,created_at) VALUES(?,?,?,?)").run(
        f.campaign.id,
        player,
        "player",
        AT,
      );
      db.prepare(
        "UPDATE campaign_actor_private_state SET controller_principal_id=? WHERE campaign_id=? AND actor_id=?",
      ).run(player, f.campaign.id, f.actorId);
      db.close();

      const created = f.turnAs(player, "I attack Old Hob with my sword.", "attack-observer-turn");
      // The turn creator becomes an observer and no longer controls the actor. Both facts are
      // changed directly so the campaign administration revision (and the turn's context
      // ancestry) stays intact while the service's own authorization still rejects initiation.
      const demote = database();
      demote
        .prepare("UPDATE campaign_memberships SET role='observer' WHERE campaign_id=? AND principal_id=?")
        .run(f.campaign.id, player);
      demote
        .prepare("UPDATE campaign_actor_private_state SET controller_principal_id=? WHERE campaign_id=? AND actor_id=?")
        .run(OWNER, f.campaign.id, f.actorId);
      demote.close();

      const dispatch = recorder();
      const result = await orchestrateAdventureTurn(f.repo, created.turnId, deps(f, dispatch.complete));

      expect(result.outcome).toBe("completed");
      expect(dispatch.calls).toHaveLength(1);
      const after = database();
      try {
        expect(after.prepare("SELECT count(*) count FROM encounter WHERE campaign_id=?").get(f.campaign.id)).toEqual({
          count: 0,
        });
      } finally {
        after.close();
      }
    } finally {
      f.repo.close();
    }
  });
});

describe("attack phrasing", () => {
  const mara = { kind: "npc" as const, id: "npc-mara", name: "Mara Voss" };
  const other = { kind: "npc" as const, id: "npc-hob", name: "Old Hob" };

  it.each([
    "I draw my sword and attack Mara Voss",
    "I lunge at Mara Voss with my dagger",
    "I throw my mug at Mara Voss",
    "I quietly stab Mara Voss",
    "I tackle Mara Voss",
    "I shove Mara Voss off the pier",
    "I shoot an arrow at Mara Voss",
    "Suddenly, I punch Mara Voss",
  ])("starts a fight for %s", (declaration) => {
    expect(detectAttackTarget(declaration, [mara, other])?.id).toBe("npc-mara");
    expect(declaresAttack(declaration)).toBe(true);
  });

  it.each(["I hurl a rock at Mara Voss", "I throw a dagger at Mara Voss", "I lob a chunk of brick at Mara Voss"])(
    "starts a fight when something harmful is thrown: %s",
    (declaration) => {
      expect(detectAttackTarget(declaration, [mara, other])?.id).toBe("npc-mara");
    },
  );

  it.each([
    "I throw a rope at Mara Voss",
    "I toss a coin at Mara Voss",
    "I fling a bag of coins at Mara Voss",
    "I lob a flower at Mara Voss",
  ])("leaves a harmless throw to the ruling: %s", (declaration) => {
    expect(detectAttackTarget(declaration, [mara])).toBeNull();
    expect(declaresAttack(declaration)).toBe(false);
  });

  it.each(["I attack her", "I attack him.", "I attack them with my axe"])(
    "resolves a pronoun only with exactly one candidate: %s",
    (declaration) => {
      expect(detectAttackTarget(declaration, [mara])?.id).toBe("npc-mara");
      expect(detectAttackTarget(declaration, [mara, other])).toBeNull();
      expect(detectAttackTarget(declaration, [])).toBeNull();
      expect(declaresAttack(declaration)).toBe(true);
    },
  );

  it.each([
    "I draw Mara Voss a map",
    "I shoot Mara Voss a smile",
    "I shoot Mara a smile",
    "I strike a deal with Mara Voss",
    "I kick back with Mara Voss",
    "I hit it off with Mara Voss",
    "I shoot a glance at Mara Voss",
    "I throw a party at Mara Voss's house",
    "I draw my sword and greet Mara Voss",
    "I attack her guard",
    "I do not tackle Mara Voss",
    "Should I shove Mara Voss?",
    "Mara Voss tackles me",
  ])("does not start a fight for %s", (declaration) => {
    expect(detectAttackTarget(declaration, [mara])).toBeNull();
  });

  it("reports attack intent without a resolvable target", () => {
    expect(declaresAttack("I attack the dragon")).toBe(true);
    expect(declaresAttack("I draw my sword and charge the gate")).toBe(true);
    for (const declaration of [
      "I greet Mara Voss",
      "I strike a deal with Mara Voss",
      "I hit it off with Mara Voss",
      "I shoot Mara Voss a smile",
      "I never attack anyone",
    ])
      expect(declaresAttack(declaration), declaration).toBe(false);
  });
});

describe("prepared encounters and refused attacks", () => {
  it("starts an improvised fight beside a prepared encounter", async () => {
    const f = await fixture();
    try {
      const prepared = f.prepare();
      const created = f.turn("I tackle Gate Watch.", "attack-beside-prepared");
      const result = await orchestrateAdventureTurn(f.repo, created.turnId, deps(f, recorder().complete));

      expect(result.hold?.reason).not.toBe("combat-refused");
      const statuses = f.repo.listEncounters(OWNER, f.campaign.id)!.map((e) => [e.encounterId, e.status]);
      expect(statuses).toHaveLength(2);
      expect(statuses).toContainEqual([prepared.encounterId, "preparing"]);
      expect(statuses.filter(([, status]) => status === "active")).toHaveLength(1);
    } finally {
      f.repo.close();
    }
  });

  it("holds with a readable reason when a named target cannot be fought", async () => {
    const f = await fixture();
    try {
      f.repo.mutateActorResource(OWNER, {
        type: "set_actor_resource",
        campaignId: f.campaign.id,
        actorId: f.actorId,
        resourceId: "health",
        current: 0,
        expectedRevision: 0,
        idempotencyKey: "attack-downed",
      });
      const created = f.turn("I tackle Old Hob.", "attack-downed-turn");
      const dispatch = recorder();
      const result = await orchestrateAdventureTurn(f.repo, created.turnId, deps(f, dispatch.complete));

      expect(dispatch.calls).toHaveLength(0);
      expect(result.hold).toMatchObject({ reason: "combat-refused" });
      expect(result.hold!.message).toContain("Old Hob");
      expect(result.hold!.message).toContain("no state to fight");
      expect(deliberateHoldNarration(result.hold, "I tackle Old Hob.", [])).toContain(result.hold!.message);
      expect(f.repo.listEncounters(OWNER, f.campaign.id)).toEqual([]);
    } finally {
      f.repo.close();
    }
  });
});

describe("AI director beside a prepared encounter", () => {
  it("never offers to start the prepared encounter while an improvised fight runs", async () => {
    const f = await fixture();
    try {
      f.prepare();
      f.repo.initiateCombatFromTarget(OWNER, {
        campaignId: f.campaign.id,
        sessionId: f.session.id,
        actorId: f.actorId,
        target: { kind: "npc", npcId: f.hob.npcId },
      });
      f.repo.setDmControl(OWNER, f.campaign.id, { mode: "ai", expectedRevision: 0, idempotencyKey: "beside-ai" });
      const run = f.repo.openDmBeat(OWNER, f.campaign.id, f.session.id, {
        intent: "open",
        expectedModeRevision: 1,
        idempotencyKey: "beside-open",
      });
      const complete = vi.fn(dmDependencies().complete);
      await orchestrateCampaignDmBeat(f.repo, OWNER, run.runId, { ...dmDependencies(), complete });

      expect(JSON.stringify(complete.mock.calls)).not.toContain("encounter-start");
      const receipts = f.repo.getDmRun(OWNER, f.campaign.id, f.session.id, run.runId).receipts;
      expect(receipts.map((receipt) => receipt.action)).not.toContain("encounter-start");
    } finally {
      f.repo.close();
    }
  });
});
