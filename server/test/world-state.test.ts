import DatabaseDriver from "better-sqlite3";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { worldEffectSchema, type WorldEffect } from "@velvet/contracts";
import { WorldAuthorizationError, WorldConflictError, WorldStaleError } from "../src/repo/index.js";
import { dmFixture } from "./fixtures/dmCampaign.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();

const OWNER = "local-owner";
const AT = "2036-01-01T00:00:00.000Z";
const database = () => new DatabaseDriver(path.join(process.env.VELVET_DATA_DIR!, "velvet.sqlite"));

async function fixture() {
  const base = await dmFixture(true);
  const { repo, campaign, session, actorId } = base;
  const persona = repo.createCharacter({
    name: "Marta",
    age: 40,
    archetype: "Commoner",
    boundaries: "",
    fictionalConfirmed: true,
  });
  const npcId = repo.createCampaignNpc(OWNER, campaign.id, {
    personaId: persona.id,
    publicState: { name: "Marta", description: "A ferrywoman." },
    privateState: { goals: "", gmNotes: "", merchantState: null },
    expectedRevision: 0,
    idempotencyKey: "npc",
  }).npc.npcId;
  const db = database();
  const location = (id: string, name: string, visibility: string) =>
    db
      .prepare(
        `INSERT INTO campaign_locations_v28(location_id,campaign_id,parent_location_id,public_name,public_description,visibility,created_at)
        VALUES(?,?,NULL,?,'',?,?)`,
      )
      .run(id, campaign.id, name, visibility, AT);
  location("dock", "The Dock", "public");
  location("vault", "Secret Vault", "gm");
  db.prepare("INSERT INTO campaign_actor_locations_v28 VALUES(?,?,?,?,0,?)").run(
    campaign.id,
    actorId,
    "dock",
    session.id,
    AT,
  );
  db.close();
  let n = 0;
  const apply = (effects: unknown[], key = `key-${++n}`, actor: string | null = actorId) =>
    repo.applyWorldEffects(OWNER, {
      campaignId: campaign.id,
      sessionId: session.id,
      actorId: actor,
      origin: "gm",
      sourceId: key,
      idempotencyKey: key,
      effects: effects as WorldEffect[],
    });
  const state = (audience: "player" | "gm" = "player") =>
    repo.getWorldStateForPrompt(OWNER, campaign.id, session.id, audience, { locationId: "dock", actorId });
  const query = <T>(sql: string, ...values: unknown[]) => {
    const connection = database();
    try {
      return connection.prepare(sql).all(...values) as T[];
    } finally {
      connection.close();
    }
  };
  return { ...base, npcId, apply, state, query };
}

const fact = (subjectId: string, value: string, extra: Record<string, unknown> = {}) => ({
  kind: "fact.set",
  subjectKind: "location",
  subjectId,
  predicate: "condition",
  value,
  visibility: "public",
  significance: "minor",
  ...extra,
});

describe("world effect contract", () => {
  it("is strict and forbids nested scheduling and mismatched statuses", () => {
    expect(worldEffectSchema.safeParse({ kind: "time.advance", minutes: 5, extra: 1 }).success).toBe(false);
    expect(
      worldEffectSchema.safeParse({ kind: "entity.status", entityKind: "shop", entityId: "s", status: "dead" }).success,
    ).toBe(false);
    const schedule = { kind: "event.schedule", afterMinutes: 1, summary: "x", visibility: "gm", effects: [] };
    expect(worldEffectSchema.safeParse(schedule).success).toBe(true);
    expect(worldEffectSchema.safeParse({ ...schedule, effects: [schedule] }).success).toBe(false);
  });
});

describe("applyWorldEffects", () => {
  it("commits valid effects, rejects invalid ones, supersedes facts and replays once", async () => {
    const f = await fixture();
    const first = f.apply([fact("dock", "quiet"), fact("nowhere", "lost"), { kind: "bogus" }], "one");
    expect(first.applied).toHaveLength(1);
    expect(first.applied[0]!.summary).toBe("The Dock: condition - quiet");
    expect(first.rejected.map((r) => r.reason)).toEqual([
      "location does not exist in this campaign",
      "effect is malformed",
    ]);
    const replay = f.apply([fact("dock", "quiet"), fact("nowhere", "lost"), { kind: "bogus" }], "one");
    expect(replay).toEqual({ ...first, replayed: true });
    expect(() => f.apply([fact("dock", "loud")], "one")).toThrow(WorldConflictError);

    f.apply([fact("dock", "burning")]);
    expect(f.query("SELECT value_text v,superseded_at IS NULL active FROM world_facts ORDER BY rowid")).toEqual([
      { v: "quiet", active: 0 },
      { v: "burning", active: 1 },
    ]);
    expect(f.state().facts).toEqual([{ subject: "The Dock", predicate: "condition", value: "burning" }]);
    const db = database();
    expect(() => db.prepare("DELETE FROM world_facts").run()).toThrow(/never deleted/);
    expect(() => db.prepare("UPDATE world_facts SET value_text='x'").run()).toThrow(/superseded once/);
    expect(() => db.prepare("UPDATE world_effect_commands SET origin='gm'").run()).toThrow(/immutable/);
    db.close();

    expect(
      f.apply([{ kind: "fact.retract", subjectKind: "location", subjectId: "dock", predicate: "condition" }]).applied,
    ).toHaveLength(1);
    expect(f.state().facts).toEqual([]);
    f.repo.close();
  });

  it("keeps gm facts and hidden subjects away from players", async () => {
    const f = await fixture();
    const result = f.apply([
      fact("dock", "trapped", { visibility: "gm" }),
      fact("vault", "open"),
      { kind: "entity.status", entityKind: "location", entityId: "vault", status: "damaged" },
    ]);
    expect(result.applied.map((a) => a.summary)).toEqual([null, null, null]);
    expect(f.state().facts).toEqual([]);
    expect(f.state().statuses).toEqual([]);
    expect(f.state("gm").facts).toHaveLength(2);
    expect(f.state("gm").statuses).toEqual([{ entity: "Secret Vault", kind: "location", status: "damaged" }]);
    f.repo.close();
  });

  it("bounds the prompt projection", async () => {
    const f = await fixture();
    for (let batch = 0; batch < 9; batch += 1)
      f.apply(
        Array.from({ length: 6 }, (_, i) => fact("dock", "x".repeat(250), { predicate: `detail-${batch}-${i}` })),
      );
    const state = f.state();
    expect(state.facts.length).toBeGreaterThan(5);
    expect(state.facts.length).toBeLessThanOrEqual(40);
    expect(Buffer.byteLength(JSON.stringify(state))).toBeLessThanOrEqual(6000);
    f.repo.close();
  });

  it("moves NPCs, changes attitudes, routes and carried items", async () => {
    const f = await fixture();
    const attitude = { kind: "npc.attitude", npcId: f.npcId, actorId: f.actorId, affinity: 5, trust: 0, fear: -2 };
    const result = f.apply([
      { kind: "npc.move", npcId: f.npcId, locationId: "dock" },
      attitude,
      { kind: "item.gain", label: "Rusty Nail", quantity: 2 },
      { kind: "item.take", itemId: "missing", quantity: 1 },
    ]);
    expect(result.rejected.map((r) => r.reason)).toEqual(["the character does not carry that item"]);
    expect(f.query("SELECT state,location_id l FROM campaign_npc_presence_v43")).toEqual([
      { state: "present", l: "dock" },
    ]);
    expect(f.query("SELECT affinity,trust,fear FROM campaign_npc_relationships_v32")).toEqual([
      { affinity: 5, trust: 0, fear: -2 },
    ]);
    expect(f.state().facts).toContainEqual({
      subject: "Hero",
      predicate: "carries-rusty-nail",
      value: "Rusty Nail (x2)",
    });
    expect(f.apply([{ kind: "npc.move", npcId: f.npcId, locationId: null }]).applied).toHaveLength(1);
    f.repo.close();
  });

  it("removes a real inventory item from the acting character", async () => {
    const f = await fixture();
    const [entry] = f.query<{ id: string; quantity: number }>(
      "SELECT entry_id id,quantity FROM rpg_inventory_entries_v25 WHERE actor_id=? AND equipped=0 LIMIT 1",
      f.actorId,
    );
    expect(entry).toBeDefined();
    const result = f.apply([{ kind: "item.take", itemId: entry!.id, quantity: entry!.quantity }]);
    expect(result.rejected).toEqual([]);
    expect(f.query("SELECT 1 FROM rpg_inventory_entries_v25 WHERE entry_id=?", entry!.id)).toEqual([]);
    f.repo.close();
  });

  it("cascades an NPC death into presence, shops and a major public fact", async () => {
    const f = await fixture();
    f.apply([{ kind: "npc.move", npcId: f.npcId, locationId: "dock" }]);
    const db = database();
    db.prepare("INSERT INTO rpg_shop_definitions_v25 VALUES('shop',?,'Stall',?)").run(f.campaign.id, AT);
    db.prepare("INSERT INTO campaign_npc_shop_bindings_v57 VALUES(?,?,'shop',?,?)").run(
      f.campaign.id,
      f.npcId,
      AT,
      OWNER,
    );
    db.close();
    expect(f.repo.isNpcAvailable(f.campaign.id, f.npcId)).toBe(true);
    const result = f.apply([{ kind: "entity.status", entityKind: "npc", entityId: f.npcId, status: "dead" }]);
    expect(result.applied[0]!.summary).toBe("Marta is now dead");
    expect(f.repo.isNpcAvailable(f.campaign.id, f.npcId)).toBe(false);
    expect(f.query("SELECT state FROM campaign_npc_presence_v43")).toEqual([{ state: "left" }]);
    expect(f.state().statuses).toContainEqual({ entity: "Stall", kind: "shop", status: "closed" });
    expect(f.query("SELECT significance,visibility,value_text v FROM world_facts")).toEqual([
      { significance: "major", visibility: "public", v: "Marta is dead" },
    ]);
    expect(f.apply([{ kind: "npc.move", npcId: f.npcId, locationId: "dock" }]).rejected).toHaveLength(1);
    f.repo.close();
  });

  it("starts and ends a real encounter", async () => {
    const f = await fixture();
    expect(f.apply([{ kind: "encounter.start", npcId: f.npcId }]).rejected[0]!.reason).toMatch(/location/);
    f.apply([{ kind: "npc.move", npcId: f.npcId, locationId: "dock" }]);
    const started = f.apply([{ kind: "encounter.start", npcId: f.npcId }]);
    expect(started.rejected).toEqual([]);
    expect(f.query("SELECT status FROM encounter")).toEqual([{ status: "active" }]);
    const ended = f.apply([{ kind: "encounter.end", reason: "parley" }]);
    expect(ended.rejected).toEqual([]);
    expect(f.query("SELECT status FROM encounter")).toEqual([{ status: "completed" }]);
    f.repo.close();
  });

  it("limits players to their own character", async () => {
    const f = await fixture();
    expect(() =>
      f.repo.applyWorldEffects("stranger", {
        campaignId: f.campaign.id,
        sessionId: f.session.id,
        actorId: f.actorId,
        origin: "player-attempt",
        sourceId: "s",
        idempotencyKey: "s",
        effects: [],
      }),
    ).toThrow(WorldAuthorizationError);
    f.repo.close();
  });
});

describe("world time", () => {
  it("advances clocks and fires due events exactly once", async () => {
    const f = await fixture();
    const created = f.apply([
      {
        kind: "clock.create",
        name: "Flood",
        segments: 2,
        visibility: "public",
        minutesPerSegment: 30,
        onCompleteText: "The dock floods.",
      },
      {
        kind: "event.schedule",
        afterMinutes: 45,
        summary: "The bell tolls.",
        visibility: "public",
        effects: [fact("dock", "noisy")],
      },
    ]);
    expect(created.rejected).toEqual([]);
    const tick = (from: number, to: number, source: string) =>
      f.repo.tickWorldTime(OWNER, f.campaign.id, f.session.id, from, to, source);
    expect(tick(0, 40, "a").fired).toEqual([]);
    expect(f.state().clocks).toEqual([{ name: "Flood", segments: 2, filled: 1, status: "active" }]);
    const second = tick(40, 60, "b");
    expect(second.fired.map((e) => e.summary)).toEqual(["The bell tolls."]);
    expect(second.completedClocks).toHaveLength(1);
    expect(tick(40, 60, "b")).toEqual({ ...second, replayed: true });
    expect(tick(60, 90, "c").fired).toEqual([]);
    expect(
      f
        .state()
        .facts.map((x) => x.predicate)
        .sort(),
    ).toEqual(["clock-flood-completed", "condition"]);
    expect(f.query("SELECT 1 FROM world_facts")).toHaveLength(2);
    f.repo.close();
  });

  it("time.advance moves the expedition clock and ticks", async () => {
    const f = await fixture();
    f.apply([{ kind: "event.schedule", afterMinutes: 10, summary: "Rain.", visibility: "public", effects: [] }]);
    const result = f.apply([{ kind: "time.advance", minutes: 15 }]);
    expect(result.applied.map((a) => a.summary)).toEqual(["15 minutes pass"]);
    expect(f.query("SELECT elapsed_minutes m FROM world_expeditions_v60")).toEqual([{ m: 15 }]);
    expect(f.query("SELECT status FROM world_scheduled_events")).toEqual([{ status: "fired" }]);
    f.repo.close();
  });
});

describe("autonomy, turn attempts and summaries", () => {
  it("defaults to assisted and updates under a revision check", async () => {
    const f = await fixture();
    expect(f.repo.getCampaignAutonomy(OWNER, f.campaign.id)).toMatchObject({
      level: "assisted",
      maxBeatsPerTurn: 1,
      revision: 0,
    });
    const input = { level: "full" as const, maxBeatsPerTurn: 3, expectedRevision: 0 };
    expect(f.repo.setCampaignAutonomy(OWNER, f.campaign.id, input)).toMatchObject({ level: "full", revision: 1 });
    expect(() => f.repo.setCampaignAutonomy(OWNER, f.campaign.id, input)).toThrow(WorldStaleError);
    expect(() => f.repo.setCampaignAutonomy("stranger", f.campaign.id, input)).toThrow(WorldAuthorizationError);
    f.repo.close();
  });

  it("records a ruling and commits it once", async () => {
    const f = await fixture();
    const turn = f.repo.createAdventureTurn(OWNER, {
      campaignId: f.campaign.id,
      timelineId: f.campaign.activeTimelineId,
      sessionId: f.session.id,
      actorId: f.actorId,
      declaration: "I shove the crate into the river.",
      expectedCampaignRevision: f.repo.getCampaignAdministration(OWNER, f.campaign.id)!.revision,
      idempotencyKey: "turn",
    });
    const input = {
      campaignId: f.campaign.id,
      sessionId: f.session.id,
      actorId: f.actorId,
      turnId: turn.turnId,
      ruling: { difficulty: 12 },
    };
    const ruled = f.repo.recordTurnAttemptRuling(OWNER, input);
    expect(f.repo.recordTurnAttemptRuling(OWNER, input)).toEqual(ruled);
    expect(() => f.repo.recordTurnAttemptRuling(OWNER, { ...input, ruling: { difficulty: 5 } })).toThrow(
      WorldConflictError,
    );
    let calls = 0;
    const commit = () =>
      f.repo.commitTurnAttempt(OWNER, turn.turnId, () => {
        calls += 1;
        return { result: { success: true }, effects: [fact("dock", "cluttered") as WorldEffect] };
      });
    const first = commit();
    const again = commit();
    expect(calls).toBe(1);
    expect(again).toMatchObject({ replayed: true, result: { success: true } });
    expect(again.effects.commandId).toBe(first.effects.commandId);
    expect(f.repo.getTurnAttempt(turn.turnId)!.state).toBe("committed");
    expect(f.query("SELECT 1 FROM world_facts")).toHaveLength(1);
    const db = database();
    expect(() => db.prepare("UPDATE turn_attempt_executions SET state='committed'").run()).toThrow(/once/);
    db.close();
    f.repo.close();
  });

  it("stores scene summaries once per boundary", async () => {
    const f = await fixture();
    const input = {
      campaignId: f.campaign.id,
      sessionId: f.session.id,
      tier: "scene" as const,
      firstTurnId: "t1",
      lastTurnId: "t2",
      turnCount: 2,
      text: "The hero reached the dock.",
    };
    const first = f.repo.insertSceneSummary(OWNER, input);
    expect(f.repo.insertSceneSummary(OWNER, { ...input, text: "other" })).toEqual(first);
    expect(f.repo.listSceneSummaries(OWNER, f.campaign.id, f.session.id)).toEqual([first]);
    expect(f.state().recentSummaries).toEqual([{ tier: "scene", text: input.text, createdAt: first.createdAt }]);
    f.repo.close();
  });
});

describe("player projection privacy", () => {
  it("never names a GM-only generated NPC, its shop or its statuses to players", async () => {
    const f = await fixture();
    const shadePersona = f.repo.createCharacter({
      name: "Shade",
      age: 50,
      archetype: "Spy",
      boundaries: "",
      fictionalConfirmed: true,
    });
    const shadeId = f.repo.createCampaignNpc(OWNER, f.campaign.id, {
      personaId: shadePersona.id,
      publicState: { name: "Shade" },
      privateState: { goals: "Ruin", gmNotes: "Secret", merchantState: null },
      expectedRevision: 1,
      idempotencyKey: "shade",
    }).npc.npcId;
    const db = database();
    db.pragma("foreign_keys=OFF"); // generation draft provenance is not needed for this projection test
    db.prepare(
      `INSERT INTO campaign_generation_accepted_artifacts_v52(campaign_id,artifact_key,artifact_kind,visibility,
        canonical_json,canonical_digest,source_draft_id,server_resource_id,accepted_at)
      VALUES(?,'npc:shade','npc','gm','{}',?,'missing-draft',?,?)`,
    ).run(f.campaign.id, "b".repeat(64), shadeId, AT);
    db.prepare("INSERT INTO rpg_shop_definitions_v25 VALUES('back-room',?,'Back Room',?)").run(f.campaign.id, AT);
    db.prepare("INSERT INTO campaign_npc_shop_bindings_v57 VALUES(?,?,'back-room',?,?)").run(
      f.campaign.id,
      shadeId,
      AT,
      OWNER,
    );
    db.close();

    const result = f.apply([
      { kind: "npc.move", npcId: shadeId, locationId: "dock" },
      {
        kind: "fact.set",
        subjectKind: "npc",
        subjectId: shadeId,
        predicate: "motive",
        value: "Blackmail",
        visibility: "public",
        significance: "major",
      },
      { kind: "entity.status", entityKind: "npc", entityId: shadeId, status: "dead" },
    ]);
    expect(result.rejected).toEqual([]);
    expect(result.applied.map((a) => a.summary)).toEqual([null, null, null]);

    const player = JSON.stringify(f.state("player"));
    expect(player).not.toMatch(/Shade|Back Room|Blackmail|Ruin|Secret/);
    expect(f.state("gm").statuses).toEqual(
      expect.arrayContaining([
        { entity: "Shade", kind: "npc", status: "dead" },
        { entity: "Back Room", kind: "shop", status: "closed" },
      ]),
    );
    f.repo.close();
  });
});
