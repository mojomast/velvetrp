import DatabaseDriver from "better-sqlite3";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { adventureTurnStreamEventSchema, campaignHistoryHttpPublicReceiptResponseSchema } from "@velvet/contracts";
import { orchestrateAdventureTurn, type AdventureAgentDependencies } from "../src/agent/adventureOrchestrator.js";
import { reconcileNarration } from "../src/autonomy/reconcileNarration.js";
import { buildApp } from "../src/app.js";
import { defaultHarnessSettings, defaultProviderSettings } from "../src/defaults.js";
import type { ProviderCompletionInput, ProviderCompletionResult } from "../src/provider/index.js";
import {
  deliberateHoldNarration,
  narrationGateFailure,
  providerNarrationMatchesReceipts,
} from "../src/routes/rpg/v1/adventureTurns.js";
import { dmFixture } from "./fixtures/dmCampaign.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();
const OWNER = "local-owner";
const AT = "2036-01-01T00:00:00.000Z";

afterEach(() => {
  delete process.env.FEATURE_RPG_CAMPAIGN;
  delete process.env.FEATURE_RPG_MECHANICS;
  delete process.env.FEATURE_RPG_COMBAT;
});

const database = () => new DatabaseDriver(path.join(process.env.VELVET_DATA_DIR!, "velvet.sqlite"));
const query = <T>(sql: string, ...values: string[]): T[] => {
  const db = database();
  try {
    return db.prepare(sql).all(...values) as T[];
  } finally {
    db.close();
  }
};

async function fixture(level: "assisted" | "full" = "full") {
  const base = await dmFixture(true);
  const persona = base.repo.createCharacter({
    name: "Marta",
    age: 40,
    archetype: "Innkeeper",
    boundaries: "",
    fictionalConfirmed: true,
  });
  const npc = base.repo.createCampaignNpc(OWNER, base.campaign.id, {
    personaId: persona.id,
    publicState: { name: "Marta", description: "Keeps the tavern." },
    privateState: { goals: "", gmNotes: "", merchantState: null },
    expectedRevision: 0,
    idempotencyKey: "npc-marta",
  }).npc;
  const db = database();
  db.prepare("INSERT INTO campaign_locations_v28 VALUES('tavern',?,NULL,'Red Tavern','','public',?)").run(
    base.campaign.id,
    AT,
  );
  db.prepare("INSERT INTO campaign_actor_locations_v28 VALUES(?,?,'tavern',?,0,?)").run(
    base.campaign.id,
    base.actorId,
    base.session.id,
    AT,
  );
  db.close();
  base.repo.mutateNpcPresence(OWNER, {
    campaignId: base.campaign.id,
    sessionId: base.session.id,
    npcId: npc.npcId,
    expectedRevision: 0,
    idempotencyKey: "place-marta",
    mutation: { kind: "place", locationId: "tavern" },
  });
  if (level !== "assisted")
    base.repo.setCampaignAutonomy(OWNER, base.campaign.id, { level, maxBeatsPerTurn: 0, expectedRevision: 0 });
  let turns = 0;
  const turn = (declaration: string) =>
    base.repo.createAdventureTurn(OWNER, {
      campaignId: base.campaign.id,
      timelineId: base.campaign.activeTimelineId,
      sessionId: base.session.id,
      actorId: base.actorId,
      declaration,
      expectedCampaignRevision: base.repo.getCampaignAdministration(OWNER, base.campaign.id)!.revision,
      idempotencyKey: `attempt-turn-${++turns}`,
    });
  const state = () => base.repo.getActorWorldState(OWNER, base.campaign.id, base.session.id, base.actorId);
  const dice = (value: number) => {
    base.options.rng.integer = () => value;
  };
  return { ...base, npcId: npc.npcId, turn, state, dice };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const reply = (name: string | null, value?: unknown): ProviderCompletionResult => ({
  message: {
    role: "assistant",
    content: name ? null : "complete",
    toolCalls: name ? [{ id: `call-${name}`, name, arguments: JSON.stringify(value) }] : [],
  },
  usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
  model: { requestedModel: "fake", responseModel: "fake" },
});

/** The planner always holds; the resolver answers with the scripted ruling. */
function scripted(f: Fixture, ruling: unknown, narration = "The room stays watchful.") {
  const calls: ProviderCompletionInput[] = [];
  const dependencies: AdventureAgentDependencies = {
    complete: async (input) => {
      calls.push(input);
      const tool = input.tools?.[0]?.name;
      if (input.promptVersion === "attempt-ruling-v1") return reply("submit_attempt_ruling", ruling);
      if (tool === "submit_adventure_narration") return reply(tool, { narration });
      return reply(null);
    },
    getProvider: async () => ({ ...defaultProviderSettings(), model: "fake" }),
    getHarness: async () => defaultHarnessSettings(),
    now: f.options.clock.now,
  };
  return { calls, dependencies };
}
/** The standalone forced ruling; the planner's own request also offers the ruling tool. */
const resolverCalls = (calls: ProviderCompletionInput[]) =>
  calls.filter((call) => call.promptVersion === "attempt-ruling-v1");

const ruling = (patch: Record<string, unknown>) => ({
  kind: "automatic",
  summary: "You try it",
  reason: "",
  check: null,
  effectsOnSuccess: [],
  effectsOnFailure: [],
  ...patch,
});
const sleight = { ability: "dexterity", skill: "sleight-of-hand", difficulty: "medium", mode: "normal" };
const gainRing = { kind: "item.gain", label: "silver ring", quantity: 1 };
const annoy = (npcId: string) => ({
  kind: "npc.attitude",
  npcId,
  actorId: "model-invented-actor",
  affinity: -5,
  trust: -10,
  fear: 0,
});
const relationship = (f: Fixture) =>
  query<{ trust: number; actor_id: string }>(
    "SELECT trust,actor_id FROM campaign_npc_relationships_v32 WHERE campaign_id=?",
    f.campaign.id,
  );
const commandCount = (f: Fixture) =>
  query("SELECT 1 FROM world_effect_commands WHERE campaign_id=? AND origin<>'world-tick'", f.campaign.id).length;
const links = (f: Fixture, turnId: string) =>
  (f.repo.getAdventureTurn(OWNER, turnId) as { receiptLinks: { linkId: string; commandId: string }[] }).receiptLinks;
const receiptOf = (f: Fixture, turnId: string) =>
  f.repo.getAttemptPublicReceipt(OWNER, f.campaign.id, links(f, turnId)[0]!.commandId)!;

describe("autonomous attempt resolution", () => {
  it("commits a successful theft: item gained and attitude dropped, without advertising dice", async () => {
    const f = await fixture();
    try {
      f.dice(20);
      const provider = scripted(
        f,
        ruling({
          kind: "check",
          summary: "You reach for Marta's ring",
          check: sleight,
          effectsOnSuccess: [gainRing, annoy(f.npcId)],
        }),
      );
      const created = f.turn("I steal the silver ring from Marta.");
      const result = await orchestrateAdventureTurn(f.repo, created.turnId, provider.dependencies);

      expect(result.outcome).toBe("mechanics-committed");
      const planning = provider.calls[0]!.tools!.map((tool) => tool.name);
      expect(planning).not.toContain("exact_srd_check.select");
      expect(planning).not.toContain("actor_dice.roll");
      expect(resolverCalls(provider.calls)).toHaveLength(1);
      expect(f.state().facts).toContainEqual(expect.objectContaining({ value: "silver ring" }));
      expect(relationship(f)).toEqual([{ trust: -10, actor_id: f.actorId }]);
      const receipt = receiptOf(f, created.turnId);
      expect(receipt).toMatchObject({ ruling: "check", check: { skill: "Sleight of Hand", outcome: "success" } });
      expect(receipt.effects).toContainEqual(expect.stringContaining("picks up silver ring"));
      campaignHistoryHttpPublicReceiptResponseSchema.parse({ receipt: { kind: "attempt", ...receipt } });
    } finally {
      f.repo.close();
    }
  });

  it("keeps dice advertised when the player asks to roll, and never changes assisted campaigns", async () => {
    const f = await fixture();
    const assisted = scripted(f, ruling({}));
    try {
      const asked = f.turn("I roll a perception check.");
      const provider = scripted(f, ruling({ kind: "conversation" }));
      await orchestrateAdventureTurn(f.repo, asked.turnId, provider.dependencies);
      expect(provider.calls[0]!.tools!.map((tool) => tool.name)).toContain("actor_dice.roll");
      f.repo.setCampaignAutonomy(OWNER, f.campaign.id, { level: "assisted", maxBeatsPerTurn: 0, expectedRevision: 1 });
      const created = f.turn("I burn the tavern down.");
      await orchestrateAdventureTurn(f.repo, created.turnId, assisted.dependencies);
      expect(resolverCalls(assisted.calls)).toHaveLength(0);
      expect(commandCount(f)).toBe(0);
    } finally {
      f.repo.close();
    }
  });

  it("burns the tavern and shows the new world state to the next turn's planner", async () => {
    const f = await fixture();
    try {
      const provider = scripted(
        f,
        ruling({
          summary: "You set the tavern alight",
          effectsOnSuccess: [
            { kind: "entity.status", entityKind: "location", entityId: "tavern", status: "destroyed" },
          ],
        }),
      );
      await orchestrateAdventureTurn(f.repo, f.turn("I burn the tavern down.").turnId, provider.dependencies);
      expect(f.state().statuses).toContainEqual({ entity: "Red Tavern", kind: "location", status: "destroyed" });

      const next = scripted(f, ruling({ kind: "conversation", summary: "You look" }));
      await orchestrateAdventureTurn(f.repo, f.turn("What is left here?").turnId, next.dependencies);
      const prompt = next.calls[0]!.messages.map((message) => message.content).join("\n");
      expect(prompt).toContain('"currentWorldState"');
      expect(prompt).toContain('"status":"destroyed"');
    } finally {
      f.repo.close();
    }
  });

  it("applies only the failure effects on a failed check and ignores model-supplied totals", async () => {
    const f = await fixture();
    try {
      f.dice(1);
      const provider = scripted(f, {
        ...ruling({
          kind: "check",
          check: { ...sleight, total: 99, dc: 1 },
          effectsOnSuccess: [gainRing],
          effectsOnFailure: [annoy(f.npcId)],
        }),
        total: 99,
        outcome: "success",
      });
      const created = f.turn("I pickpocket Marta.");
      await orchestrateAdventureTurn(f.repo, created.turnId, provider.dependencies);
      const receipt = receiptOf(f, created.turnId);
      expect(receipt.check).toMatchObject({ outcome: "failure", dc: 15 });
      expect(receipt.check!.total).toBeLessThan(15);
      expect(f.state().facts).not.toContainEqual(expect.objectContaining({ value: "silver ring" }));
      expect(relationship(f)).toHaveLength(1);
    } finally {
      f.repo.close();
    }
  });

  it("makes the next ordinary try easier after a failed one, and only that", async () => {
    const f = await fixture();
    try {
      const dcAfter = async (difficulty: string, die: number, words: string) => {
        f.dice(die);
        const provider = scripted(f, ruling({ kind: "check", check: { ...sleight, difficulty } }));
        const created = f.turn(words);
        await orchestrateAdventureTurn(f.repo, created.turnId, provider.dependencies);
        return receiptOf(f, created.turnId).check!.dc;
      };
      expect(await dcAfter("medium", 1, "I pickpocket Marta.")).toBe(15);
      expect(await dcAfter("hard", 1, "I pickpocket Marta while she stares at me.")).toBe(20);
      expect(await dcAfter("medium", 20, "I pickpocket Marta once more.")).toBe(10);
      expect(await dcAfter("medium", 20, "I pickpocket Marta yet again.")).toBe(15);
    } finally {
      f.repo.close();
    }
  });

  it("gives the reason for an impossible attempt and commits nothing", async () => {
    const f = await fixture();
    try {
      const provider = scripted(f, ruling({ kind: "impossible", reason: "The moon is far out of reach." }));
      const created = f.turn("I lasso the moon.");
      const result = await orchestrateAdventureTurn(f.repo, created.turnId, provider.dependencies);
      expect(result.hold).toMatchObject({ reason: "attempt-impossible", message: "The moon is far out of reach." });
      expect(deliberateHoldNarration(result.hold, "I lasso the moon.", [])).toBe("The moon is far out of reach.");
      expect(links(f, created.turnId)).toEqual([]);
      expect(commandCount(f)).toBe(0);
    } finally {
      f.repo.close();
    }
  });

  it.each([
    ["conversation", ruling({ kind: "conversation", effectsOnSuccess: [gainRing] })],
    ["invalid output", { kind: "automatic", effectsOnSuccess: "everything" }],
  ])("commits nothing for %s", async (label, output) => {
    const f = await fixture();
    try {
      const provider = scripted(f, output);
      const created = f.turn("I compliment Marta's apron.");
      const result = await orchestrateAdventureTurn(f.repo, created.turnId, provider.dependencies);
      expect(result.outcome).toBe("completed");
      expect(resolverCalls(provider.calls)).toHaveLength(1);
      // A conversation ruling carries no hold; unusable output falls back to the ordinary hold.
      expect(Boolean(result.hold)).toBe(label === "invalid output");
      expect(links(f, created.turnId)).toEqual([]);
      expect(commandCount(f)).toBe(0);
    } finally {
      f.repo.close();
    }
  });

  it("resumes a ruled turn without a second provider call and applies effects once", async () => {
    const f = await fixture();
    try {
      f.dice(20);
      const provider = scripted(f, ruling({ kind: "check", check: sleight, effectsOnSuccess: [gainRing] }));
      const created = f.turn("I steal the silver ring.");
      const commit = f.repo.commitTurnAttempt.bind(f.repo);
      f.repo.commitTurnAttempt = () => {
        throw new Error("crash before the roll");
      };
      await orchestrateAdventureTurn(f.repo, created.turnId, provider.dependencies);
      expect(f.repo.getTurnAttempt(created.turnId)?.state).toBe("ruled");
      expect(commandCount(f)).toBe(0);
      f.repo.commitTurnAttempt = commit;

      const offline = scripted(f, null);
      for (let resume = 0; resume < 2; resume++)
        await orchestrateAdventureTurn(f.repo, created.turnId, offline.dependencies);
      expect(offline.calls).toHaveLength(0);
      expect(commandCount(f)).toBe(1);
      expect(f.state().facts.filter((fact) => fact.value.includes("silver ring"))).toEqual([
        expect.objectContaining({ value: "silver ring" }),
      ]);
      expect(links(f, created.turnId)).toHaveLength(1);
    } finally {
      f.repo.close();
    }
  });

  it("reconciles a new minor detail and never supersedes an existing fact", async () => {
    const f = await fixture();
    try {
      const fact = (predicate: string, value: string) => ({
        subjectKind: "location",
        subjectId: "tavern",
        predicate,
        value,
      });
      f.repo.applyWorldEffects(OWNER, {
        campaignId: f.campaign.id,
        sessionId: f.session.id,
        actorId: null,
        origin: "gm",
        sourceId: "seed",
        idempotencyKey: "seed-hearth",
        effects: [
          { kind: "fact.set", ...fact("hearth", "cold"), visibility: "public", significance: "major" } as never,
        ],
      });
      const turn = f.turn("I look around.");
      const provider = scripted(f, null);
      provider.dependencies.complete = async () =>
        reply("submit_narration_details", {
          facts: [fact("hearth", "roaring"), { ...fact("sign", "a painted fox"), significance: "major" }],
        });
      await reconcileNarration(f.repo, turn as never, "A painted fox sign creaks.", provider.dependencies);
      expect(
        query(
          "SELECT predicate,value_text value,significance FROM world_facts WHERE superseded_at IS NULL ORDER BY predicate",
        ),
      ).toEqual([
        { predicate: "hearth", value: "cold", significance: "major" },
        { predicate: "sign", value: "a painted fox", significance: "minor" },
      ]);
    } finally {
      f.repo.close();
    }
  });

  it.each(["assisted", "full"] as const)("handles an undefined stranger at level %s", async (level) => {
    const f = await fixture(level);
    try {
      const provider = scripted(f, ruling({ kind: "conversation", summary: "You greet the stranger" }));
      const created = f.turn("I approach a hooded stranger.");
      const result = await orchestrateAdventureTurn(f.repo, created.turnId, provider.dependencies);
      // Assisted refuses before planning; autonomy lets the game master rule on it.
      expect(result.hold?.reason).toBe(level === "assisted" ? "unknown-person" : undefined);
      expect(resolverCalls(provider.calls)).toHaveLength(level === "assisted" ? 0 : 1);
    } finally {
      f.repo.close();
    }
  });

  it("lets the narration gate accept only applied effects", () => {
    const attempt = (effectKinds: ("item.gain" | "npc.move")[]) => ({
      kind: "attempt" as const,
      summary: "You reach for the ring",
      ruling: "automatic" as const,
      check: null,
      effects: ["Hero picks up silver ring"],
      effectKinds,
    });
    const text = "You gain the silver ring as Marta looks away.";
    expect(providerNarrationMatchesReceipts(text, [attempt(["item.gain"])])).toBe(true);
    expect(narrationGateFailure(text, [attempt(["item.gain"])])).toBeNull();
    expect(providerNarrationMatchesReceipts(text, [attempt(["npc.move"])])).toBe(false);
    expect(narrationGateFailure(text, [attempt(["npc.move"])])).toBe("unsupported-inventory");
  });

  it("streams an attempt end to end: receipt link, public receipt, narration and completion", async () => {
    process.env.FEATURE_RPG_CAMPAIGN = "true";
    process.env.FEATURE_RPG_MECHANICS = "true";
    process.env.FEATURE_RPG_COMBAT = "true";
    const f = await fixture();
    const provider = scripted(
      f,
      ruling({ summary: "You pocket the ring", effectsOnSuccess: [gainRing] }),
      "You gain the silver ring while Marta is busy.",
    );
    const app = buildApp({
      campaignRepositoryFactory: () => f.repo,
      adventureAgentDependencies: provider.dependencies,
    });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/rpg/v1/adventure-turns/stream",
        headers: { "content-type": "application/json" },
        payload: {
          campaignId: f.campaign.id,
          sessionId: f.session.id,
          actorId: f.actorId,
          declaration: "I pocket the silver ring.",
          expectedRevision: f.repo.getCampaignAdministration(OWNER, f.campaign.id)!.revision,
          idempotencyKey: "attempt-stream",
        },
      });
      expect(response.statusCode, response.body).toBe(200);
      const events = response.body
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => adventureTurnStreamEventSchema.parse(JSON.parse(line.slice(6))));
      const terminal = events.at(-1)!;
      if (terminal.type !== "terminal") throw new Error("terminal event is missing");
      expect(terminal.payload.outcome).toBe("done");
      expect(terminal.payload.narrationStatus.text).toContain("You gain the silver ring");
      const receipt = await app.inject({
        method: "GET",
        url: `/api/rpg/v1/campaigns/${f.campaign.id}/commands/${terminal.payload.receipts[0]!.commandId}/receipt`,
      });
      expect(receipt.statusCode, receipt.body).toBe(200);
      expect(receipt.json().receipt).toMatchObject({ kind: "attempt", summary: "You pocket the ring" });
    } finally {
      await app.close();
      f.repo.close();
    }
  });
});

const npcStatus = (f: Fixture) =>
  query<{ status: string }>("SELECT status FROM world_entity_status WHERE entity_kind='npc' AND entity_id=?", f.npcId);
const resolveWith = async (f: Fixture, patch: Record<string, unknown>, declaration = "I act against Marta.") => {
  const provider = scripted(f, ruling(patch));
  const created = f.turn(declaration);
  const result = await orchestrateAdventureTurn(f.repo, created.turnId, provider.dependencies);
  return { ...provider, created, result };
};

describe("an NPC's fate needs a successful check", () => {
  const fate = (npcId: string, status: string) => ({
    kind: "entity.status",
    entityKind: "npc",
    entityId: npcId,
    status,
  });
  const later = (effect: unknown) => ({
    kind: "event.schedule",
    afterMinutes: 5,
    summary: "Something follows",
    visibility: "public",
    effects: [effect],
  });
  const scheduled = () => query<{ effects_json: string }>("SELECT effects_json FROM world_scheduled_events");

  it("drops death and capture from automatic rulings at every level, and tells the model", async () => {
    const f = await fixture();
    try {
      const { calls } = await resolveWith(f, {
        effectsOnSuccess: [fate(f.npcId, "dead"), later(fate(f.npcId, "captured"))],
      });
      expect(npcStatus(f)).toEqual([]);
      expect(scheduled()).toEqual([{ effects_json: "[]" }]);
      expect(resolverCalls(calls)[0]!.messages[0]!.content).toContain(
        "dead or captured only in effectsOnSuccess of a check",
      );
    } finally {
      f.repo.close();
    }
  });

  it("drops it from a failed check and honours it on success", async () => {
    const f = await fixture();
    try {
      f.dice(1);
      const patch = {
        kind: "check",
        check: sleight,
        effectsOnSuccess: [fate(f.npcId, "captured")],
        effectsOnFailure: [fate(f.npcId, "dead")],
      };
      await resolveWith(f, patch);
      expect(npcStatus(f)).toEqual([]);
      f.dice(20);
      await resolveWith(f, patch);
      // A captive of the hero's own is still in the story, so their status does not change.
      expect(npcStatus(f)).toEqual([]);
      expect(
        query("SELECT 1 FROM world_facts WHERE predicate='fate' AND value_text LIKE '%held captive'"),
      ).toHaveLength(1);
    } finally {
      f.repo.close();
    }
  });
});

describe("a condition hampers the next check", () => {
  it("rolls two dice for a poisoned character and keeps the worse one", async () => {
    const f = await fixture();
    try {
      const rolls: number[] = [];
      const check = { kind: "check", check: sleight };
      const roll = async () => {
        rolls.length = 0;
        f.options.rng.integer = () => {
          rolls.push(rolls.length ? 1 : 20);
          return rolls.at(-1)!;
        };
        const { created } = await resolveWith(f, check);
        return receiptOf(f, created.turnId).check!.outcome;
      };
      expect(await roll()).toBe("success");
      expect(rolls).toEqual([20]);
      await resolveWith(f, {
        effectsOnSuccess: [{ kind: "condition.set", actorId: f.actorId, condition: "poisoned", minutes: null }],
      });
      expect(await roll()).toBe("failure");
      expect(rolls).toEqual([20, 1]);
    } finally {
      f.repo.close();
    }
  });
});

describe("important items are not taken by a ruling", () => {
  const carried = (f: Fixture, definition: string) =>
    query<{ id: string }>(
      "SELECT entry_id id FROM rpg_inventory_entries_v25 WHERE actor_id=? AND item_definition_id=?",
      f.actorId,
      definition,
    );
  const takeBoth = (f: Fixture) => ({
    effectsOnSuccess: ["srd-5.1:item:longsword", "srd-5.1:item:acolyte-equipment"].map((definition) => ({
      kind: "item.take",
      itemId: carried(f, definition)[0]!.id,
      quantity: 1,
    })),
  });

  it("keeps a valuable item below full, says so in the receipt, and still takes a mundane one", async () => {
    const f = await fixture();
    try {
      f.repo.setCampaignAutonomy(OWNER, f.campaign.id, { level: "autopilot", maxBeatsPerTurn: 0, expectedRevision: 1 });
      const { created } = await resolveWith(f, takeBoth(f), "I hand my things to Marta.");
      expect(carried(f, "srd-5.1:item:longsword")).toHaveLength(1);
      expect(carried(f, "srd-5.1:item:acolyte-equipment")).toEqual([]);
      expect(receiptOf(f, created.turnId).effects).toContainEqual(expect.stringMatching(/still has Longsword.*drop/i));
      const narration = f.repo.getAttemptNarrationReceipt(
        OWNER,
        f.campaign.id,
        links(f, created.turnId)[0]!.commandId,
      )!;
      expect(narration.effectKinds).toEqual(["item.take"]);
    } finally {
      f.repo.close();
    }
  });

  it("allows it at full", async () => {
    const f = await fixture();
    try {
      await resolveWith(f, takeBoth(f), "I hand my things to Marta.");
      expect(carried(f, "srd-5.1:item:longsword")).toEqual([]);
    } finally {
      f.repo.close();
    }
  });
});

describe("secrets stay out of player-visible ruling text", () => {
  /** A GM-only NPC standing in the tavern, and a GM-only fact about the tavern. */
  function hide(f: Fixture) {
    const persona = f.repo.createCharacter({
      name: "Shade",
      age: 50,
      archetype: "Spy",
      boundaries: "",
      fictionalConfirmed: true,
    });
    const shadeId = f.repo.createCampaignNpc(OWNER, f.campaign.id, {
      personaId: persona.id,
      publicState: { name: "Shade" },
      privateState: { goals: "Ruin", gmNotes: "Secret", merchantState: null },
      expectedRevision: 1,
      idempotencyKey: "shade",
    }).npc.npcId;
    const db = database();
    db.pragma("foreign_keys=OFF");
    db.prepare(
      `INSERT INTO campaign_generation_accepted_artifacts_v52(campaign_id,artifact_key,artifact_kind,visibility,
        canonical_json,canonical_digest,source_draft_id,server_resource_id,accepted_at)
      VALUES(?,'npc:shade','npc','gm','{}',?,'missing-draft',?,?)`,
    ).run(f.campaign.id, "b".repeat(64), shadeId, AT);
    db.close();
    f.repo.mutateNpcPresence(OWNER, {
      campaignId: f.campaign.id,
      sessionId: f.session.id,
      npcId: shadeId,
      expectedRevision: 1,
      idempotencyKey: "place-shade",
      mutation: { kind: "place", locationId: "tavern" },
    });
    f.repo.applyWorldEffects(OWNER, {
      campaignId: f.campaign.id,
      sessionId: f.session.id,
      actorId: null,
      origin: "gm",
      sourceId: "secret",
      idempotencyKey: "secret",
      effects: [
        {
          kind: "fact.set",
          subjectKind: "location",
          subjectId: "tavern",
          predicate: "cellar",
          value: "A tunnel runs to the keep",
          visibility: "gm",
          significance: "minor",
        },
      ],
    });
    return shadeId;
  }
  const publicFact = (subjectKind: string, subjectId: string, value: string) => ({
    kind: "fact.set",
    subjectKind,
    subjectId,
    predicate: "rumour",
    value,
    visibility: "public",
    significance: "minor",
  });
  const rumours = () => query<{ value_text: string }>("SELECT value_text FROM world_facts WHERE predicate='rumour'");

  it("lists hidden NPCs privately, neutralises the text and drops leaking effects", async () => {
    const f = await fixture();
    try {
      hide(f);
      const { calls, created } = await resolveWith(f, {
        summary: "You watch Shade by the hearth",
        reason: "a tunnel runs to the keep",
        effectsOnSuccess: [
          publicFact("campaign", f.campaign.id, "Shade lurks here"),
          {
            kind: "clock.create",
            name: "Shade closes in",
            segments: 4,
            visibility: "public",
            minutesPerSegment: null,
            onCompleteText: "Too late",
          },
          publicFact("actor", f.actorId, "heard that A tunnel runs to the keep"),
          publicFact("campaign", f.campaign.id, "The hearth is cold"),
        ],
      });
      const messages = resolverCalls(calls)[0]!.messages.map((message) => String(message.content));
      const scene = messages.find((content) => content.startsWith("CURRENT SCENE"))!;
      expect(scene).not.toContain("Shade");
      expect(messages.find((content) => content.startsWith("PRIVATE"))).toContain("Shade");
      expect(receiptOf(f, created.turnId).summary).toBe("You make your attempt.");
      expect(f.repo.getTurnAttempt(created.turnId)!.ruling).toMatchObject({ ruling: { reason: "" } });
      expect(rumours()).toEqual([{ value_text: "The hearth is cold" }]);
      expect(query("SELECT 1 FROM world_clocks")).toEqual([]);
    } finally {
      f.repo.close();
    }
  });

  it("lets a successful check reveal a fact about the same subject", async () => {
    const f = await fixture();
    try {
      hide(f);
      f.dice(20);
      await resolveWith(f, {
        kind: "check",
        check: sleight,
        effectsOnSuccess: [publicFact("location", "tavern", "A tunnel runs to the keep")],
      });
      expect(rumours()).toEqual([{ value_text: "A tunnel runs to the keep" }]);
    } finally {
      f.repo.close();
    }
  });
});
