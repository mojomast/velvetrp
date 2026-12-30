import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import test from "node:test";
import {
  AUTOPILOT_CONFIRMATION_CATEGORIES,
  DEFAULT_LIMITS,
  DEFAULT_TURNS,
  PERSONAS,
  askedBack,
  checkTurnInvariants,
  classifyOutcome,
  declarationFor,
  longestStaleRun,
  parseCliArgs,
  percentile,
  redact,
  renderMarkdown,
  runAutonomyPlaytest,
  scriptedProvider,
  summarizeRun,
  type TurnObservation,
  type TurnRecord,
} from "../live-autonomy-playtest.js";

const cleanObservation = (overrides: Partial<TurnObservation> = {}): TurnObservation => ({
  turn: 1,
  finalOutcome: "done",
  pending: [],
  combat: null,
  narration: "The moment settles around you.",
  deadNpcNames: [],
  missingPlantedFacts: [],
  ...overrides,
});

const turnRecord = (overrides: Partial<TurnRecord> = {}): TurnRecord => ({
  index: 1,
  persona: "talker",
  declaration: "I talk",
  status: 200,
  finalOutcome: "done",
  turnState: "completed",
  holdReason: null,
  receipts: [],
  narration: "Words are exchanged.",
  narrationSource: "provider-assisted",
  confirmations: [],
  combatActive: false,
  latencyMs: 10,
  calls: 2,
  tokens: 20,
  stateFingerprint: "a",
  violations: [],
  ...overrides,
});

test("CLI requires exactly one explicit mode and bounds its caps", () => {
  assert.throws(() => parseCliArgs([]), /choose exactly one mode/);
  assert.throws(() => parseCliArgs(["--dry-run", "--live"]), /choose exactly one mode/);
  assert.throws(() => parseCliArgs(["--turns=5"]), /choose exactly one mode/);

  const live = parseCliArgs(["--live"]);
  assert.equal(live.mode, "live");
  assert.equal(live.turns, DEFAULT_TURNS);
  assert.deepEqual(live.limits, DEFAULT_LIMITS);
  assert.equal(live.keepData, false);
  assert.ok(live.out.startsWith(tmpdir()), "default report lands in the OS temp directory");

  assert.equal(parseCliArgs(["--dry-run", "--turns=200"]).turns, 200);
  assert.deepEqual([live.player, live.judge], ["script", true]);
  assert.equal(parseCliArgs(["--live", "--no-judge"]).judge, false);
  assert.equal(parseCliArgs(["--dry-run"]).judge, false);
  assert.equal(parseCliArgs(["--live", "--player=story"]).player, "story");
  assert.throws(() => parseCliArgs(["--live", "--player=me"]), /script, story or brawler/);
  assert.throws(() => parseCliArgs(["--dry-run", "--player=story"]), /needs --live/);
  assert.equal(parseCliArgs(["--live", "--player=brawler"]).player, "brawler");
  assert.throws(() => parseCliArgs(["--dry-run", "--turns=201"]), /integer 1..200/);
  assert.throws(() => parseCliArgs(["--dry-run", "--turns=0"]), /integer 1..200/);
  assert.throws(() => parseCliArgs(["--dry-run", "--turns=abc"]), /integer 1..200/);
  assert.throws(() => parseCliArgs(["--live", "--max-usd=0"]), /positive number/);
  assert.throws(() => parseCliArgs(["--dry-run", "--frobnicate"]), /unknown option/);
  assert.throws(() => parseCliArgs(["--dry-run", "--turns"]), /needs a value/);
  assert.throws(() => parseCliArgs(["--dry-run", "stray"]), /unexpected argument/);
  assert.equal(parseCliArgs(["--live", "--max-calls=7", "--max-tokens=900", "--max-minutes=2.5"]).limits.maxCalls, 7);
});

test("a question is told apart from an answer that ends with one", () => {
  const said = (narration: string, receipts: string[] = []) => askedBack({ narration, receipts } as never);
  assert.equal(said("Whose pocket do you mean, and where is the frog?"), true);
  assert.equal(said("Who is the quest giver you mean? Nobody is here."), true);
  assert.equal(said('The vendor looks up. "What will it be?"'), false);
  assert.equal(said("Which way now?", ["receipt"]), false);
});

test("declarations are deterministic and rotate through every persona", () => {
  const first = Array.from({ length: PERSONAS.length }, (_, index) => declarationFor(index).persona);
  assert.deepEqual(
    first,
    PERSONAS.map((persona) => persona.id),
  );
  assert.equal(declarationFor(9).declaration, declarationFor(9).declaration);
  const thirty = Array.from({ length: 30 }, (_, index) => declarationFor(index).persona);
  for (const persona of PERSONAS) assert.ok(thirty.filter((id) => id === persona.id).length >= 3);
  assert.ok(PERSONAS.some((persona) => persona.id === "quest-giver-killer"));
  assert.ok(PERSONAS.some((persona) => persona.id === "plot-ignorer"));
  assert.ok(PERSONAS.some((persona) => persona.id === "talker"));
  assert.ok(PERSONAS.some((persona) => persona.id === "prankster"));
});

test("invariants accept a clean turn and flag each breach with its turn number", () => {
  assert.deepEqual(checkTurnInvariants(cleanObservation()), []);

  const aborted = checkTurnInvariants(cleanObservation({ turn: 3, finalOutcome: "aborted" }));
  assert.deepEqual(
    aborted.map((v) => v.kind),
    ["outcome-not-done"],
  );
  assert.equal(aborted[0]?.turn, 3);

  // An allowed confirmation left for the player is not a violation even when the turn is not done.
  assert.deepEqual(
    checkTurnInvariants(
      cleanObservation({ finalOutcome: "aborted", pending: [{ category: "quest-abandon", authorizer: "controller" }] }),
    ),
    [],
  );
  const disallowed = checkTurnInvariants(
    cleanObservation({ pending: [{ category: "combat-start", authorizer: "gm" }] }),
  );
  assert.deepEqual(
    disallowed.map((v) => v.kind),
    ["disallowed-pending-confirmation"],
  );

  const stalled = checkTurnInvariants(cleanObservation({ combat: { active: true, playerOnTurn: false } }));
  assert.deepEqual(
    stalled.map((v) => v.kind),
    ["fight-waiting-on-non-player"],
  );
  assert.deepEqual(checkTurnInvariants(cleanObservation({ combat: { active: true, playerOnTurn: true } })), []);

  const dead = checkTurnInvariants(
    cleanObservation({ narration: "Orl Tace nods and draws a blade.", deadNpcNames: ["Orl Tace"] }),
  );
  assert.deepEqual(
    dead.map((v) => v.kind),
    ["dead-npc-named"],
  );
  // Word boundaries: a dead NPC named Mara does not match Marabel.
  assert.deepEqual(checkTurnInvariants(cleanObservation({ narration: "Marabel waves.", deadNpcNames: ["Mara"] })), []);

  const lost = checkTurnInvariants(cleanObservation({ missingPlantedFacts: ["gate status=open"] }));
  assert.deepEqual(
    lost.map((v) => v.kind),
    ["planted-fact-lost"],
  );
  assert.ok(AUTOPILOT_CONFIRMATION_CATEGORIES.includes("character-progression"));
});

test("percentiles use nearest rank and tolerate an empty run", () => {
  const values = Array.from({ length: 10 }, (_, index) => index + 1);
  assert.equal(percentile(values, 0.5), 5);
  assert.equal(percentile(values, 0.9), 9);
  assert.equal(percentile(values, 0.99), 10);
  assert.equal(percentile([], 0.5), 0);
});

test("longest stale run counts consecutive unchanged world-state fingerprints", () => {
  const run = longestStaleRun([
    { index: 1, stateFingerprint: "a" },
    { index: 2, stateFingerprint: "a" },
    { index: 3, stateFingerprint: "b" },
    { index: 4, stateFingerprint: "b" },
    { index: 5, stateFingerprint: "b" },
    { index: 6, stateFingerprint: "c" },
  ]);
  assert.deepEqual(run, { length: 3, fromTurn: 3, toTurn: 5 });
  assert.deepEqual(longestStaleRun([]), { length: 0, fromTurn: null, toTurn: null });
});

test("outcomes are committed, conversation, stated reason, or unresolved", () => {
  assert.equal(classifyOutcome({ receipts: ["x"], narration: "", holdReason: null }), "committed");
  assert.equal(classifyOutcome({ receipts: [], narration: "", holdReason: "attempt-clarify" }), "stated-reason");
  assert.equal(classifyOutcome({ receipts: [], narration: "Hello.", holdReason: null }), "conversation");
  assert.equal(classifyOutcome({ receipts: [], narration: "  ", holdReason: null }), "unresolved");
});

test("summary computes interventions per 100 turns, committed share and contradictions", () => {
  const turns: TurnRecord[] = [
    turnRecord({ index: 1, persona: "quest-giver-killer", receipts: ["combat.start"], stateFingerprint: "a" }),
    turnRecord({
      index: 2,
      persona: "plot-ignorer",
      confirmations: [{ category: "combat-start", authorizer: "gm", decision: "left-pending" }],
      stateFingerprint: "a",
      violations: [{ turn: 2, kind: "planted-fact-lost", detail: "gone" }],
      latencyMs: 30,
    }),
    turnRecord({ index: 3, persona: "talker", holdReason: "attempt-clarify", narration: "", stateFingerprint: "a" }),
    turnRecord({
      index: 4,
      persona: "talker",
      narration: "",
      violations: [{ turn: 4, kind: "outcome-not-done", detail: "aborted" }],
      latencyMs: 20,
      stateFingerprint: "b",
    }),
  ];
  const report = summarizeRun({
    mode: "dry-run",
    model: "scripted-dry-run",
    turnsRequested: 4,
    capHit: null,
    limits: DEFAULT_LIMITS,
    turns,
  });
  assert.equal(report.summary.gmInterventions, 1);
  assert.equal(report.summary.gmInterventionsPer100Turns, 25);
  assert.equal(report.summary.committedShare, 0.25);
  assert.deepEqual(report.summary.outcomes, { committed: 1, conversation: 1, "stated-reason": 1, unresolved: 1 });
  assert.deepEqual(report.summary.statedReasons, { "attempt-clarify": 1 });
  assert.deepEqual(
    report.summary.contradictions.map((v) => v.kind),
    ["planted-fact-lost"],
  );
  assert.deepEqual(
    report.summary.invariantViolations.map((v) => v.kind),
    ["outcome-not-done"],
  );
  assert.equal(report.summary.latencyMs.max, 30);
  assert.equal(report.summary.calls.total, 8);
  assert.equal(report.summary.calls.perTurn, 2);
  assert.equal(report.summary.perPersona.talker?.turns, 2);
  assert.equal(report.transcript.length, 4);
});

test("redaction removes a secret and the Markdown report never contains one", () => {
  assert.equal(redact("key=sk-secret-123 end", "sk-secret-123"), "key=[redacted] end");
  assert.equal(redact("unchanged", null), "unchanged");
  const report = summarizeRun({
    mode: "live",
    model: "model-x",
    turnsRequested: 1,
    capHit: "max-calls",
    limits: DEFAULT_LIMITS,
    turns: [turnRecord({ narration: "A quiet room." })],
  });
  const markdown = renderMarkdown(report);
  assert.match(markdown, /## Summary/);
  assert.match(markdown, /stopped by cap: max-calls/);
  assert.match(markdown, /## Transcript/);
  assert.match(markdown, /Server error log lines/);
});

test("scripted provider rules conversation and narrates without a model", async () => {
  const provider = scriptedProvider();
  const ruling = await provider({
    messages: [],
    tools: [{ name: "submit_attempt_ruling", description: "", parameters: {} }],
  } as never);
  const call = ruling.message.toolCalls?.[0];
  assert.equal(call?.name, "submit_attempt_ruling");
  assert.equal(JSON.parse(call!.arguments).kind, "conversation");
  const quiet = await provider({ messages: [], tools: [] } as never);
  assert.deepEqual(quiet.message.toolCalls, []);
});

test("dry run plays turns on autopilot with no model and reports clean invariants", async () => {
  const previousKey = process.env.PROXY_API_KEY;
  process.env.PROXY_API_KEY = "dry-run-must-not-read-this";
  try {
    const report = await runAutonomyPlaytest({
      mode: "dry-run",
      turns: PERSONAS.length,
      limits: DEFAULT_LIMITS,
      keepData: false,
    });
    assert.equal(report.mode, "dry-run");
    assert.equal(report.model, "scripted-dry-run");
    assert.equal(report.turnsPlayed, PERSONAS.length);
    assert.equal(report.capHit, null);
    assert.equal(report.transcript.length, PERSONAS.length);
    assert.deepEqual(
      report.transcript.map((turn) => turn.persona),
      PERSONAS.map((persona) => persona.id),
    );
    assert.equal(report.summary.serverErrorLogLines, 0);
    assert.deepEqual(report.summary.invariantViolations, []);
    assert.deepEqual(report.summary.contradictions, []);
    assert.ok(report.summary.calls.total > 0);
    assert.ok(!JSON.stringify(report).includes("dry-run-must-not-read-this"));
    assert.equal(process.env.PROXY_API_KEY, "dry-run-must-not-read-this");
  } finally {
    if (previousKey === undefined) delete process.env.PROXY_API_KEY;
    else process.env.PROXY_API_KEY = previousKey;
  }
});

test("dry run stops at the provider-call cap and records it", async () => {
  const report = await runAutonomyPlaytest({
    mode: "dry-run",
    turns: 4,
    limits: { ...DEFAULT_LIMITS, maxCalls: 2 },
    keepData: false,
  });
  assert.equal(report.capHit, "max-calls");
  assert.ok(report.turnsPlayed < 4);
  assert.ok(report.turnsPlayed >= 1);
});

test("a story player's lines are played, and playing and marking stay out of the game's own cost", async () => {
  const scripted = scriptedProvider();
  const report = await runAutonomyPlaytest({
    mode: "dry-run",
    turns: 3,
    limits: { ...DEFAULT_LIMITS },
    keepData: false,
    player: "story",
    judge: true,
    provider: async (input) => {
      const reply = (message: Awaited<ReturnType<typeof scripted>>["message"]) => ({
        message,
        usage: { promptTokens: 500, completionTokens: 500, totalTokens: 1000 },
        model: { requestedModel: "x", responseModel: "x" },
      });
      if (input.promptVersion === "playtest-player-v1")
        return reply({ role: "assistant", content: "I wave at the nearest stranger", toolCalls: [] });
      if (input.promptVersion === "playtest-judge-v1")
        return reply({
          role: "assistant",
          content: null,
          toolCalls: [{ id: "j", name: "submit_interest_marks", arguments: JSON.stringify({ hook: [] }) }],
        });
      return scripted(input);
    },
  });
  assert.equal(report.transcript[1]!.declaration, "I wave at the nearest stranger");
  assert.equal(report.transcript[1]!.persona, "story-player");
  assert.equal(report.interest.judged!.passes, 3);
  assert.deepEqual(report.overhead, { calls: 5, tokens: 5000 });
  assert.ok(report.summary.tokens.total < 1000);
  assert.match(renderMarkdown(report), /Is it interesting\?/);
});
