/** Provider-call cost of autonomous turns: the merged ruling, Director triggers, fallback and bounds. */
import path from "node:path";
import DatabaseDriver from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WorldEffect } from "@velvet/contracts";
import {
  ADVENTURE_MAX_REPLANS,
  orchestrateAdventureTurn,
  type AdventureAgentDependencies,
} from "../src/agent/adventureOrchestrator.js";
import { statesConcreteAction } from "../src/agent/declarationAttempt.js";
import { advanceCombat } from "../src/autonomy/autopilot.js";
import {
  directorAtRest,
  directorTrigger,
  scheduleAutopilotBackground,
  settleAutopilotBackground,
} from "../src/autonomy/autopilotBackground.js";
import { defaultHarnessSettings, defaultProviderSettings } from "../src/defaults.js";
import {
  ProviderHttpError,
  ProviderTransportError,
  type ProviderCompletionInput,
  type ProviderCompletionResult,
} from "../src/provider/index.js";
import { closeRepo } from "../src/repo/index.js";
import { dmCompletion, dmFixture } from "./fixtures/dmCampaign.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();
const OWNER = "local-owner";
const RULING = "submit_attempt_ruling";
const AT = "2036-01-01T00:00:00.000Z";

beforeEach(() => {
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) process.env[`FEATURE_RPG_${flag}`] = "true";
});
afterEach(async () => {
  await settleAutopilotBackground();
  delete process.env.VELVET_FALLBACK_MODEL;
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

async function fixture(maxBeatsPerTurn = 0) {
  const f = await dmFixture(true);
  let time = Date.parse("2036-01-01T00:00:00.000Z");
  f.options.clock.now = () => new Date(time);
  const later = () => void (time += 1_000);
  const persona = f.repo.createCharacter({
    name: "Old Hob",
    age: 40,
    archetype: "Commoner",
    boundaries: "",
    fictionalConfirmed: true,
  });
  const npc = f.repo.createCampaignNpc(OWNER, f.campaign.id, {
    personaId: persona.id,
    publicState: { name: "Old Hob", description: "The ferryman." },
    privateState: { goals: "", gmNotes: "", merchantState: null },
    expectedRevision: 0,
    idempotencyKey: "npc-hob",
  }).npc;
  f.repo.setCampaignAutonomy(OWNER, f.campaign.id, { level: "autopilot", maxBeatsPerTurn, expectedRevision: 0 });
  const at = new Date(time).toISOString();
  query("INSERT INTO campaign_locations_v28 VALUES('ford',?,NULL,'The Ford','','public',?)", f.campaign.id, at);
  query(
    "INSERT INTO campaign_actor_locations_v28 VALUES(?,?,'ford',?,0,?)",
    f.campaign.id,
    f.actorId,
    f.session.id,
    at,
  );
  later();
  let turns = 0;
  const turn = (declaration: string) => {
    later();
    return f.repo.createAdventureTurn(OWNER, {
      campaignId: f.campaign.id,
      timelineId: f.campaign.activeTimelineId,
      sessionId: f.session.id,
      actorId: f.actorId,
      declaration,
      expectedCampaignRevision: f.repo.getCampaignAdministration(OWNER, f.campaign.id)!.revision,
      idempotencyKey: `cost-${++turns}`,
    });
  };
  let effectKeys = 0;
  const effect = (effects: WorldEffect[]) => {
    later();
    f.repo.applyWorldEffects(OWNER, {
      campaignId: f.campaign.id,
      sessionId: f.session.id,
      actorId: null,
      origin: "gm",
      sourceId: "test",
      idempotencyKey: `effect-${++effectKeys}`,
      effects,
    });
  };
  return { ...f, npc, turn, effect, later };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

let ids = 0;
const reply = (...calls: [string, unknown][]): ProviderCompletionResult => ({
  message: {
    role: "assistant",
    content: calls.length ? null : "Prose.",
    toolCalls: calls.map(([name, args]) => ({ id: `call:${++ids}`, name, arguments: JSON.stringify(args) })),
  },
  usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
  model: { requestedModel: "fake", responseModel: "fake" },
});
const ruling = (patch: Record<string, unknown> = {}) => ({
  kind: "automatic",
  summary: "You try it",
  reason: "",
  check: null,
  effectsOnSuccess: [],
  effectsOnFailure: [],
  ...patch,
});
const gain = { kind: "item.gain", label: "smooth stone", quantity: 1 };

function provider(f: Fixture, plan: (input: ProviderCompletionInput) => ProviderCompletionResult) {
  const calls: ProviderCompletionInput[] = [];
  const dependencies: AdventureAgentDependencies = {
    complete: async (input) => {
      calls.push(input);
      return plan(input);
    },
    getProvider: async () => ({ ...defaultProviderSettings(), model: "primary" }),
    getHarness: async () => defaultHarnessSettings(),
    now: f.options.clock.now,
  };
  return { calls, dependencies };
}
/** The planner answers with `planned`; the standalone resolver answers with `resolved`. */
const scripted = (f: Fixture, planned: ProviderCompletionResult, resolved: unknown = ruling()) =>
  provider(f, (input) => (input.promptVersion === "attempt-ruling-v1" ? reply([RULING, resolved]) : planned));
const purposes = (calls: ProviderCompletionInput[]) => calls.map((call) => call.promptVersion);
const run = (f: Fixture, declaration: string, dependencies: AdventureAgentDependencies) => {
  const created = f.turn(declaration);
  return orchestrateAdventureTurn(f.repo, created.turnId, dependencies).then((result) => ({ created, result }));
};
const facts = () =>
  query<{ n: number }>("SELECT count(*) n FROM turn_attempt_executions WHERE state='committed'")[0]!.n;

describe("concrete-action classification", () => {
  it.each([
    "I kick the door in.",
    "I wait until nightfall",
    "I tell the guard to move and then shove him",
    "I look under the bed",
  ])("treats %s as a deed", (text) => expect(statesConcreteAction(text)).toBe(true));
  it.each(["I look around.", "Where am I?", "I talk to the archivist about the ledger", '"Hello there."'])(
    "treats %s as talk or observation",
    (text) => expect(statesConcreteAction(text)).toBe(false),
  );
});

describe("one decision call per turn", () => {
  it.each([
    ["observation", "I look around.", false],
    ["talk", "I talk to Old Hob about the river.", true],
    ["question", "What is this place called?", true],
  ])("spends one call on %s", async (_name, declaration, offered) => {
    const f = await fixture();
    const fake = scripted(f, reply());
    const { created, result } = await run(f, declaration, fake.dependencies);
    expect(purposes(fake.calls)).toEqual(["adventure-planning-v1"]);
    expect(fake.calls[0]!.tools!.some((tool) => tool.name === RULING)).toBe(offered);
    if (offered) {
      expect(result.hold).toBeUndefined();
      expect(f.repo.getTurnAttempt(created.turnId)).not.toBeNull();
    }
  });

  it("commits a planner ruling with one call and offers it the scene and private facts", async () => {
    const f = await fixture();
    const fake = scripted(f, reply([RULING, ruling({ effectsOnSuccess: [gain] })]));
    const { result } = await run(f, "I pocket a smooth stone.", fake.dependencies);
    expect(result.outcome).toBe("mechanics-committed");
    expect(fake.calls).toHaveLength(1);
    const prompt = fake.calls[0]!.messages.map((message) => message.content).join("\n");
    expect(prompt).toContain("CURRENT SCENE (server truth)");
    expect(prompt).toContain("PRIVATE GAME MASTER FACTS");
    expect(prompt).toContain("Exact tools always win");
    expect(facts()).toBe(1);
  });

  it("takes the ruling over a read in the same reply without another round", async () => {
    const f = await fixture();
    const fake = scripted(f, reply(["campaign_context.read", {}], [RULING, ruling()]));
    const { result } = await run(f, "I pocket a smooth stone.", fake.dependencies);
    expect(result.outcome).toBe("mechanics-committed");
    expect(fake.calls).toHaveLength(1);
  });

  it("resumes a planner ruling after a crash with no second provider call", async () => {
    const f = await fixture();
    const fake = scripted(f, reply([RULING, ruling({ effectsOnSuccess: [gain] })]));
    const commit = f.repo.commitTurnAttempt.bind(f.repo);
    f.repo.commitTurnAttempt = () => {
      throw new Error("crash before the commit");
    };
    const { created } = await run(f, "I pocket a smooth stone.", fake.dependencies);
    expect(f.repo.getTurnAttempt(created.turnId)?.state).toBe("ruled");
    f.repo.commitTurnAttempt = commit;
    const resumed = await orchestrateAdventureTurn(f.repo, created.turnId, fake.dependencies);
    expect(resumed.outcome).toBe("mechanics-committed");
    expect(fake.calls).toHaveLength(1);
    expect(facts()).toBe(1);
  });

  it.each([
    ["an unusable ruling", reply([RULING, { kind: "automatic" }])],
    ["prose", reply()],
  ])("asks the resolver exactly once after %s for a deed", async (_name, planned) => {
    const f = await fixture();
    const fake = scripted(f, planned, ruling({ effectsOnSuccess: [gain] }));
    const { result } = await run(f, "I pocket a smooth stone.", fake.dependencies);
    expect(result.outcome).toBe("mechanics-committed");
    expect(purposes(fake.calls)).toEqual(["adventure-planning-v1", "attempt-ruling-v1"]);
  });

  it("lets an exact combat action win over a ruling, and rules an improvised one, in one call each", async () => {
    const f = await fixture();
    f.repo.initiateCombatFromTarget(OWNER, {
      campaignId: f.campaign.id,
      sessionId: f.session.id,
      actorId: f.actorId,
      target: { kind: "npc", npcId: f.npc.npcId },
      idempotencyKey: "fight",
    });
    advanceCombat(f.repo, f.campaign.id, f.session.id);
    const improvised = scripted(f, reply([RULING, ruling()]));
    const first = await run(f, "I throw sand in his eyes.", improvised.dependencies);
    expect(first.result.outcome).toBe("mechanics-committed");
    expect(improvised.calls).toHaveLength(1);

    const exact = provider(f, (input) => {
      const tool = input.tools!.find((value) => value.name === "combat_action.execute")!;
      const option = (tool.parameters as { oneOf: any[] }).oneOf[0];
      return reply(
        [RULING, ruling({ effectsOnSuccess: [gain] })],
        [
          "combat_action.execute",
          {
            legalActionId: option.properties.legalActionId.const,
            legalActionDigest: option.properties.legalActionDigest.const,
          },
        ],
      );
    });
    const second = await run(f, "I attack Old Hob.", exact.dependencies);
    expect(exact.calls).toHaveLength(1);
    expect(f.repo.getTurnAttempt(second.created.turnId)).toBeNull();
  });

  it("stops re-planning a turn that keeps being superseded", async () => {
    const f = await fixture();
    f.repo.initiateCombatFromTarget(OWNER, {
      campaignId: f.campaign.id,
      sessionId: f.session.id,
      actorId: f.actorId,
      target: { kind: "npc", npcId: f.npc.npcId },
      idempotencyKey: "fight",
    });
    advanceCombat(f.repo, f.campaign.id, f.session.id);
    let executions = 0;
    f.repo.executeApprovedAgentProposalAtomically = (principal, turnId) => {
      executions += 1;
      return { status: "replan", turn: f.repo.getAdventureTurn(principal, turnId) } as never;
    };
    const fake = provider(f, (input) => {
      const tool = input.tools!.find((value) => value.name === "combat_action.execute")!;
      const option = (tool.parameters as { oneOf: any[] }).oneOf[0];
      return reply([
        "combat_action.execute",
        {
          legalActionId: option.properties.legalActionId.const,
          legalActionDigest: option.properties.legalActionDigest.const,
        },
      ]);
    });
    const { result } = await run(f, "I attack Old Hob.", fake.dependencies);
    expect(executions).toBe(ADVENTURE_MAX_REPLANS + 1);
    expect(result).toMatchObject({ outcome: "completed", hold: { reason: "attempt-clarify" } });
    expect(fake.calls).toHaveLength(1);
  });
});

/** Marks a turn finished, as narration would, so it counts as a previous turn. */
function complete(f: Fixture, turnId: string) {
  let turn = f.repo.getAdventureTurn(OWNER, turnId) as any;
  for (const [narrationStatus, terminalState] of [
    ["in-progress", undefined],
    ["completed", "completed"],
  ] as const) {
    turn = f.repo.updateAdventureTurnNarration(OWNER, {
      turnId,
      expectedTurnRevision: turn.revision,
      expectedCampaignRevision: turn.campaignRevision,
      idempotencyKey: `${narrationStatus}:${turnId}`,
      narrationStatus,
      ...(terminalState ? { terminalState, fallbackNarration: "Done." } : {}),
    });
  }
  return { ...turn, createdAt: turn.createdAt };
}

async function directed(
  director: (input: ProviderCompletionInput) => ProviderCompletionResult | Promise<ProviderCompletionResult> = (
    input,
  ) => dmCompletion(input, "ambient-beat"),
  fallbackModel?: string,
) {
  const f = await fixture(1);
  f.graph();
  f.repo.setDmControl(OWNER, f.campaign.id, { mode: "ai", expectedRevision: 0, idempotencyKey: "ai" });
  const models: string[] = [];
  const dependencies: AdventureAgentDependencies = {
    complete: async (input) => {
      // These tests count the Director's calls, not the occasional one that thinks up plans.
      if (input.promptVersion !== "world-plans-v1") models.push(input.provider.model);
      return director(input);
    },
    getProvider: async () => ({ ...defaultProviderSettings(), model: "primary" }),
    getHarness: async () => defaultHarnessSettings(),
    now: f.options.clock.now,
    fallbackModel,
  };
  const finish = (declaration: string) => complete(f, f.turn(declaration).turnId);
  const beats = async (turn: ReturnType<typeof complete>) => {
    scheduleAutopilotBackground(f.repo, turn, dependencies);
    await settleAutopilotBackground();
    return f.repo.getDmHistory(OWNER, f.campaign.id, f.session.id).runs.length;
  };
  return { ...f, models, finish, beats };
}

describe("Director triggers", () => {
  it("makes the next turn wait for a beat that is still running", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let asked = () => {};
    const asking = new Promise<void>((resolve) => (asked = resolve));
    const f = await directed(async (input) => {
      asked();
      await held;
      return dmCompletion(input, "ambient-beat");
    });
    const room = { campaignId: f.campaign.id, sessionId: f.session.id };
    await directorAtRest(room);
    const done = f.beats(f.finish("I look around."));
    await asking;
    let ready = false;
    const waiting = directorAtRest(room).then(() => (ready = true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ready).toBe(false);
    release();
    await waiting;
    expect(f.repo.getDmHistory(OWNER, f.campaign.id, f.session.id).runs[0]!.state).toBe("completed");
    await done;
  }, 60_000);

  it("opens the scene, then stays quiet until something happens", async () => {
    const f = await directed();
    const first = f.finish("I look around.");
    expect(directorTrigger(f.repo, first)).toBe("opening");
    expect(await f.beats(first)).toBe(1);

    // One quiet turn after a beat is not yet a lull: no call at all.
    const second = f.finish("I hum a tune.");
    const spent = f.models.length;
    expect(directorTrigger(f.repo, second)).toBeNull();
    expect(await f.beats(second)).toBe(1);
    expect(f.models).toHaveLength(spent);

    const third = f.finish("I hum another.");
    expect(directorTrigger(f.repo, third)).toBe("lull");
    expect(await f.beats(third)).toBe(2);
  }, 60_000);

  it("fires on time, clocks, major changes, arrivals and a finished fight", async () => {
    const f = await directed();
    await f.beats(f.finish("I look around."));
    const after = (change: () => void) => {
      const turn = f.finish("I act.");
      change();
      return directorTrigger(f.repo, turn);
    };
    expect(after(() => {})).toBeNull();
    f.repo.tickWorldTime(OWNER, f.campaign.id, f.session.id, 0, 0, "start");
    expect(
      after(() => {
        f.later();
        f.repo.tickWorldTime(OWNER, f.campaign.id, f.session.id, 0, 30, "half-hour");
      }),
    ).toBe("time-advanced");
    expect(
      after(() =>
        f.effect([
          { kind: "entity.status", entityKind: "location", entityId: "ford", status: "damaged" } as WorldEffect,
        ]),
      ),
    ).toBe("major-change");
    f.effect([
      {
        kind: "clock.create",
        name: "Flood",
        segments: 2,
        visibility: "public",
        minutesPerSegment: null,
        onCompleteText: "The river floods.",
      },
    ]);
    const clockId = query<{ id: string }>("SELECT clock_id id FROM world_clocks")[0]!.id;
    expect(after(() => f.effect([{ kind: "clock.advance", clockId, by: 2 }]))).toBe("clock-or-event");
    expect(
      after(() => {
        f.later();
        query("INSERT INTO campaign_locations_v28 VALUES('quay',?,NULL,'The Quay','','public',?)", f.campaign.id, AT);
        f.repo.setActorLocation(OWNER, f.session.id, {
          type: "set_actor_location",
          campaignId: f.campaign.id,
          actorId: f.actorId,
          locationId: "quay",
          expectedRevision: 0,
          idempotencyKey: "to-the-quay",
        });
      }),
    ).toBe("arrival");
    expect(
      after(() => {
        f.later();
        f.repo.applyWorldEffects(OWNER, {
          campaignId: f.campaign.id,
          sessionId: f.session.id,
          actorId: null,
          origin: "combat",
          sourceId: "fight",
          idempotencyKey: "combat-outcome:fight",
          effects: [],
        });
      }),
    ).toBe("encounter-ended");
  }, 60_000);
});

describe("Director fallback model", () => {
  const failing = (error: Error) => (input: ProviderCompletionInput) => {
    if (input.provider.model === "primary") throw error;
    return dmCompletion(input, "ambient-beat");
  };
  const dispatches = () =>
    query<{ model: string; status: string }>(
      "SELECT dispatch.model,dispatch.status FROM dm_dispatches dispatch JOIN dm_runs run USING(run_id) ORDER BY run.rowid",
    );

  it("claims the fallback model durably after an unprocessed 503", async () => {
    process.env.VELVET_FALLBACK_MODEL = "backup";
    const f = await directed(failing(new ProviderHttpError(503, "busy")));
    await f.beats(f.finish("I look around."));
    expect(dispatches()).toEqual([
      { model: "primary", status: "unknown" },
      { model: "backup", status: "settled" },
    ]);
    const states = f.repo.getDmHistory(OWNER, f.campaign.id, f.session.id).runs.map((value) => value.state);
    expect(states.sort()).toEqual(["blocked", "completed"]);
    expect(f.models.filter((model) => model === "primary")).toHaveLength(1);
    expect(query("SELECT model FROM dm_narration_dispatches")).toEqual([{ model: "backup" }]);
  }, 60_000);

  it.each([
    ["a mid-response disconnect", new ProviderTransportError("socket closed", { cause: { code: "ECONNRESET" } })],
    ["a gateway timeout", new ProviderHttpError(504, "timeout")],
  ])(
    "never switches models after %s",
    async (_name, error) => {
      const f = await directed(failing(error), "backup");
      await f.beats(f.finish("I look around."));
      expect(dispatches()).toEqual([{ model: "primary", status: "unknown" }]);
      expect(f.models).not.toContain("backup");
    },
    60_000,
  );
});
