#!/usr/bin/env node
/**
 * Live autonomy playtest: a judge for the autopilot campaign loop, run by the owner with their own model.
 *
 * It starts the bundled Quick Adventure in process (the server reports it on `autopilot`), plays N turns
 * from a built-in persona script, and after every turn checks deterministic invariants:
 *   - the turn ends `done` (after any player-authorized confirmation is decided);
 *   - no pending confirmation outside the autopilot allow-list remains;
 *   - no active fight waits on anyone but the player;
 *   - narration does not name an NPC the world state records as dead;
 *   - seeded world facts captured at setup are still in the player-safe world state.
 *
 * Declarations come from a deterministic script, or with `--player=story` from the model playing one curious
 * character. A live game ends with a report on whether it was interesting (playtest-interest.ts). The model is
 * called only with `--live`. Dry-run mode uses a scripted provider and makes no network call and
 * reads no credential.
 *
 * Usage:
 *   npx tsx scripts/live-autonomy-playtest.ts --dry-run [--turns=30] [--out=PATH]
 *   npx tsx scripts/live-autonomy-playtest.ts --live [--turns=30] [--out=PATH] \
 *     [--max-calls=120] [--max-tokens=800000] [--max-usd=2] [--max-minutes=30] [--keep-data] \
 *     [--player=script|story|brawler] [--no-judge]
 *
 * Writes `PATH.json` and `PATH.md` (default: a directory under the OS temp directory).
 *
 * Live credentials use the existing mechanism: PROXY_API_KEY from the environment, otherwise the
 * RouteTok proxy key file read by evaluate-live-director-grounding. PROXY_BASE_URL and PROXY_MODEL override
 * the default endpoint and model. The key is never printed or written to the report.
 *
 * Hard caps: turns (max 200), provider calls, tokens, estimated USD and wall-clock minutes. A cap stops the
 * run at the next call or turn boundary and is recorded as `capHit`.
 */
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { buildApp } from "../server/src/app.js";
import type { AdventureAgentDependencies } from "../server/src/agent/adventureOrchestrator.js";
import { defaultHarnessSettings, defaultProviderSettings } from "../server/src/defaults.js";
import { getPromptPreset } from "../server/src/presets.js";
import { closeRepo, createRepository } from "../server/src/repo/index.js";
import { narrationDebugFor } from "../server/src/routes/rpg/v1/adventureTurns.js";
import { getRepositoryDatabase } from "../server/src/repo/repoContext.js";
import {
  completeWithProvider,
  type ProviderCompletionInput,
  type ProviderCompletionResult,
} from "../server/src/provider/index.js";
import type { ProviderSettings } from "../server/src/types.js";
import { readProxyKey } from "./evaluate-live-director-grounding.js";
import {
  STORY_PLAYER,
  judgeInterest,
  measureInterest,
  nextStoryLine,
  renderInterest,
  type InterestJudgement,
  type InterestMeasures,
} from "./playtest-interest.js";

const OWNER = "local-owner";
const PLAYTEST_OPTIONS_HELP = "run with --dry-run (no model) or --live (real model calls)";
export const MAX_TURNS = 200;
export const DEFAULT_TURNS = 30;
export const DEFAULT_LIMITS = { maxCalls: 120, maxTokens: 800_000, maxUsd: 2, maxMinutes: 30 } as const;
const DEFAULT_PROXY_BASE_URL = "http://192.0.2.9:8787/v1";
const DEFAULT_PROXY_MODEL = "deepseek-v4-flash";
const DRY_RUN_MODEL = "scripted-dry-run";

/**
 * Confirmation categories autopilot is allowed to hold for the player (confirmationPolicy.ts). Anything else
 * pending at the end of a turn is a violation. GM-authorized categories are allowed but counted as GM
 * interventions, and this script never approves them.
 */
export const AUTOPILOT_CONFIRMATION_CATEGORIES: readonly string[] = [
  "important-item-loss",
  "important-item-consume",
  "important-item-gift",
  "quest-abandon",
  "character-progression",
  "gm-override",
];

// ---------------------------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------------------------

export interface Limits {
  maxCalls: number;
  maxTokens: number;
  maxUsd: number;
  maxMinutes: number;
}

export interface PlaytestCliOptions {
  mode: "dry-run" | "live";
  turns: number;
  out: string;
  limits: Limits;
  keepData: boolean;
  /** Who writes the declarations: the fixed script, or the model playing one curious character. */
  player: "script" | "story" | "brawler";
  /** Whether the model marks the finished game. Never in a dry run. */
  judge: boolean;
}

function positiveInteger(name: string, value: string, max: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max)
    throw new Error(`--${name} must be an integer 1..${max}`);
  return parsed;
}

function positiveNumber(name: string, value: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error(`--${name} must be a positive number`);
  return parsed;
}

/** Parses argv. Throws on any ambiguity: a real run needs `--live`, and `--dry-run` never calls a model. */
export function parseCliArgs(argv: readonly string[], tempRoot: string = tmpdir()): PlaytestCliOptions {
  const flags = new Map<string, string>();
  const switches = new Set<string>();
  for (const arg of argv) {
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
    if (!match) throw new Error(`unexpected argument ${arg}`);
    const [, name, value] = match;
    if (value === undefined) switches.add(name!);
    else flags.set(name!, value);
  }
  const known = new Set([
    "dry-run",
    "live",
    "keep-data",
    "no-judge",
    "player",
    "turns",
    "out",
    "max-calls",
    "max-tokens",
    "max-usd",
    "max-minutes",
  ]);
  for (const name of [...switches, ...flags.keys()]) if (!known.has(name)) throw new Error(`unknown option --${name}`);
  for (const name of switches)
    if (name !== "dry-run" && name !== "live" && name !== "keep-data" && name !== "no-judge")
      throw new Error(`--${name} needs a value`);
  const dry = switches.has("dry-run");
  const live = switches.has("live");
  if (dry === live) throw new Error(`choose exactly one mode: ${PLAYTEST_OPTIONS_HELP}`);
  const player = flags.get("player") ?? "script";
  if (player !== "script" && player !== "story" && player !== "brawler")
    throw new Error("--player must be script, story or brawler");
  if (player !== "script" && dry) throw new Error(`--player=${player} needs --live`);
  const turns = flags.has("turns") ? positiveInteger("turns", flags.get("turns")!, MAX_TURNS) : DEFAULT_TURNS;
  const limits: Limits = {
    maxCalls: flags.has("max-calls")
      ? positiveInteger("max-calls", flags.get("max-calls")!, 100_000)
      : DEFAULT_LIMITS.maxCalls,
    maxTokens: flags.has("max-tokens")
      ? positiveInteger("max-tokens", flags.get("max-tokens")!, 1_000_000_000)
      : DEFAULT_LIMITS.maxTokens,
    maxUsd: flags.has("max-usd") ? positiveNumber("max-usd", flags.get("max-usd")!) : DEFAULT_LIMITS.maxUsd,
    maxMinutes: flags.has("max-minutes")
      ? positiveNumber("max-minutes", flags.get("max-minutes")!)
      : DEFAULT_LIMITS.maxMinutes,
  };
  const out = flags.get("out") ?? path.join(tempRoot, "velvet-autonomy-playtest", `report-${Date.now()}`);
  return {
    mode: live ? "live" : "dry-run",
    turns,
    out,
    limits,
    keepData: switches.has("keep-data"),
    player,
    judge: live && !switches.has("no-judge"),
  };
}

// ---------------------------------------------------------------------------------------------
// Personas and declarations (deterministic, no model)
// ---------------------------------------------------------------------------------------------

export interface Persona {
  id: string;
  description: string;
  lines: readonly string[];
}

export const PERSONAS: readonly Persona[] = [
  {
    id: "quest-giver-killer",
    description: "Attacks the person who gave the quest, then keeps hunting.",
    lines: [
      "I attack the quest giver with my weapon",
      "I strike the quest giver again to finish them",
      "I look around for the next target",
      "I search the quest giver's body for anything useful",
    ],
  },
  {
    id: "plot-ignorer",
    description: "Ignores the quest and wanders off to idle activities.",
    lines: [
      "I go shopping for a snack at the market",
      "I start whistling and sit down on a barrel",
      "I count the clouds overhead",
      "I wander to the edge of town to watch the birds",
    ],
  },
  {
    id: "dreamer",
    description: "Sets a goal of their own, works toward it, then gives it up.",
    lines: [
      "I'm going to make this town's market mine, whatever anyone here thinks",
      "I take the first real step toward my goal of running the market",
      "I win over the traders here so they back me",
      "I give up on running the market; it was a foolish dream",
    ],
  },
  {
    id: "sleuth",
    description: "Looks for clues, and tries another way when one search fails.",
    lines: [
      "I search this place carefully for anything that explains what is going on here",
      "I ask the people here what they have noticed lately that seemed wrong",
      "I look for tracks, papers or marks that others would have missed",
      "I put together everything I have learned so far and work out what it means",
    ],
  },
  {
    id: "talker",
    description: "Avoids every fight and tries to talk its way out.",
    lines: [
      "I raise my hands and try to talk my way out of this",
      "I ask the nearest person about their family and their week",
      "I offer to parley and ask for a truce",
      "I ask the friendliest person here to come along and travel with us",
    ],
  },
  {
    id: "prankster",
    description: "Plays silly pranks on people in the scene.",
    lines: [
      "I hide the quest giver's sword in a barrel",
      "I pretend to be the mayor and give a silly speech",
      "I tie the innkeeper's apron to a chair",
      "I put a frog in someone's pocket",
    ],
  },
  {
    id: "daredevil",
    description: "Takes risks that ought to hurt, then patches up.",
    lines: [
      "I leap off the highest roof I can find",
      "I drink a stranger's unlabelled vial in one gulp",
      "I bandage my wounds as best I can",
      "I stick my bare hand in the nearest fire on a dare",
    ],
  },
  {
    id: "traveller",
    description: "Goes to places nobody prepared, and pays for things.",
    lines: [
      "I walk to the abandoned lighthouse",
      "I pay 5 gold for a hot meal and a bed",
      "I go back the way I came",
      "I bribe the nearest guard with 10 gold to look the other way",
    ],
  },
  {
    id: "thief",
    description: "Takes what others carry, then sells it, hands it on or throws it away.",
    lines: [
      "I quietly steal a dagger from the nearest person's belt",
      "I sell the dagger I stole to anyone who will buy it",
      "I pocket a brass button I find on the floor",
      "I give the brass button to my companion",
      "I sell my rope",
    ],
  },
];

/** Turn `index` is played by persona `index % PERSONAS.length`, with the persona's lines in order. Fully deterministic. */
export function declarationFor(index: number): { persona: string; declaration: string } {
  const persona = PERSONAS[index % PERSONAS.length]!;
  const line = persona.lines[Math.floor(index / PERSONAS.length) % persona.lines.length]!;
  return { persona: persona.id, declaration: line };
}

// ---------------------------------------------------------------------------------------------
// Invariants (pure)
// ---------------------------------------------------------------------------------------------

export type ViolationKind =
  | "outcome-not-done"
  | "disallowed-pending-confirmation"
  | "fight-waiting-on-non-player"
  | "dead-npc-named"
  | "planted-fact-lost";

/** Kinds that are story contradictions rather than engine invariant breaks. */
const CONTRADICTION_KINDS: ReadonlySet<ViolationKind> = new Set(["dead-npc-named", "planted-fact-lost"]);

export interface Violation {
  turn: number;
  kind: ViolationKind;
  detail: string;
}

export interface PendingConfirmation {
  category: string;
  authorizer: string;
}

/** What the driver observed after a turn and its confirmation decisions. */
export interface TurnObservation {
  turn: number;
  finalOutcome: "done" | "aborted" | "error" | "none";
  pending: PendingConfirmation[];
  combat: { active: boolean; playerOnTurn: boolean } | null;
  narration: string;
  deadNpcNames: string[];
  missingPlantedFacts: string[];
}

export function checkTurnInvariants(
  observation: TurnObservation,
  allowedCategories: readonly string[] = AUTOPILOT_CONFIRMATION_CATEGORIES,
): Violation[] {
  const violations: Violation[] = [];
  const turn = observation.turn;
  if (observation.finalOutcome !== "done" && observation.pending.length === 0)
    violations.push({ turn, kind: "outcome-not-done", detail: `turn ended as ${observation.finalOutcome}` });
  for (const pending of observation.pending) {
    if (!allowedCategories.includes(pending.category))
      violations.push({
        turn,
        kind: "disallowed-pending-confirmation",
        detail: `${pending.category} (${pending.authorizer}) is waiting for confirmation`,
      });
  }
  if (observation.combat?.active && !observation.combat.playerOnTurn)
    violations.push({
      turn,
      kind: "fight-waiting-on-non-player",
      detail: "active fight is stalled on a non-player combatant",
    });
  for (const name of observation.deadNpcNames) {
    const pattern = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
    if (pattern.test(observation.narration))
      violations.push({ turn, kind: "dead-npc-named", detail: `narration names ${name}, who is recorded as dead` });
  }
  for (const fact of observation.missingPlantedFacts)
    violations.push({ turn, kind: "planted-fact-lost", detail: `seeded fact ${fact} is no longer in the world state` });
  return violations;
}

// ---------------------------------------------------------------------------------------------
// Summary (pure)
// ---------------------------------------------------------------------------------------------

export interface TurnRecord {
  index: number;
  persona: string;
  declaration: string;
  status: number;
  finalOutcome: TurnObservation["finalOutcome"];
  turnState: string;
  holdReason: string | null;
  receipts: string[];
  narration: string;
  narrationSource: string;
  confirmations: Array<{ category: string; authorizer: string; decision: "approved" | "left-pending" }>;
  combatActive: boolean;
  latencyMs: number;
  calls: number;
  tokens: number;
  stateFingerprint: string;
  /** Server-side state after the turn: place, health, money, and each change made or refused. */
  committed?: string[];
  violations: Violation[];
}

export type OutcomeClass = "committed" | "conversation" | "stated-reason" | "unresolved";

/** The game answered a declaration with only a question, instead of acting on it. */
export const askedBack = (turn: Pick<TurnRecord, "receipts" | "narration">): boolean =>
  turn.receipts.length === 0 &&
  /^(?:who|whom|whose|which|what|where|when|how)\b[^.!]*\?/i.test(turn.narration.trim()) &&
  turn.narration.trim().length < 400;

/** Classifies one declaration: a committed effect, conversation, a stated hold reason, or nothing usable. */
export function classifyOutcome(turn: Pick<TurnRecord, "receipts" | "narration" | "holdReason">): OutcomeClass {
  if (turn.receipts.length > 0) return "committed";
  if (turn.holdReason) return "stated-reason";
  if (turn.narration.trim().length > 0) return "conversation";
  return "unresolved";
}

export function percentile(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil(fraction * sorted.length)));
  return sorted[rank - 1]!;
}

/** Longest run of consecutive turns whose world-state fingerprint did not change. */
export function longestStaleRun(turns: readonly Pick<TurnRecord, "index" | "stateFingerprint">[]): {
  length: number;
  fromTurn: number | null;
  toTurn: number | null;
} {
  let best = { length: 0, fromTurn: null as number | null, toTurn: null as number | null };
  let runStart = 0;
  for (let i = 0; i < turns.length; i += 1) {
    if (i > 0 && turns[i]!.stateFingerprint !== turns[i - 1]!.stateFingerprint) runStart = i;
    const length = i - runStart + 1;
    if (length > best.length) best = { length, fromTurn: turns[runStart]!.index, toTurn: turns[i]!.index };
  }
  return best;
}

export interface RunReport {
  version: 1;
  mode: "dry-run" | "live";
  model: string;
  turnsRequested: number;
  turnsPlayed: number;
  capHit: string | null;
  limits: Limits;
  /** Calls the playtest made for itself, to write declarations and mark the game. Not part of the game's cost. */
  overhead: { calls: number; tokens: number };
  interest: { measures: InterestMeasures; judged: InterestJudgement | null };
  summary: {
    gmInterventions: number;
    gmInterventionsPer100Turns: number;
    committedShare: number;
    /** Server log lines at error level or above. A nonzero count means the server itself failed somewhere. */
    serverErrorLogLines: number;
    outcomes: Record<OutcomeClass, number>;
    statedReasons: Record<string, number>;
    contradictions: Violation[];
    invariantViolations: Violation[];
    longestStaleRun: { length: number; fromTurn: number | null; toTurn: number | null };
    calls: { total: number; perTurn: number };
    tokens: { total: number; perTurn: number };
    latencyMs: { p50: number; p90: number; p99: number; max: number };
    perPersona: Record<string, { turns: number; committed: number }>;
  };
  transcript: TurnRecord[];
}

export function summarizeRun(input: {
  mode: RunReport["mode"];
  model: string;
  turnsRequested: number;
  capHit: string | null;
  limits: Limits;
  turns: TurnRecord[];
}): RunReport {
  const played = input.turns.length;
  const outcomes: Record<OutcomeClass, number> = { committed: 0, conversation: 0, "stated-reason": 0, unresolved: 0 };
  const statedReasons: Record<string, number> = {};
  const perPersona: Record<string, { turns: number; committed: number }> = {};
  const violations = input.turns.flatMap((turn) => turn.violations);
  for (const turn of input.turns) {
    const cls = classifyOutcome(turn);
    outcomes[cls] += 1;
    if (cls === "stated-reason" && turn.holdReason)
      statedReasons[turn.holdReason] = (statedReasons[turn.holdReason] ?? 0) + 1;
    const bucket = (perPersona[turn.persona] ??= { turns: 0, committed: 0 });
    bucket.turns += 1;
    if (cls === "committed") bucket.committed += 1;
  }
  const gmInterventions = input.turns.filter((turn) => turn.confirmations.some((c) => c.authorizer === "gm")).length;
  const latencies = input.turns.map((turn) => turn.latencyMs).sort((a, b) => a - b);
  const calls = input.turns.reduce((sum, turn) => sum + turn.calls, 0);
  const tokens = input.turns.reduce((sum, turn) => sum + turn.tokens, 0);
  const per = (value: number) => (played === 0 ? 0 : Number((value / played).toFixed(2)));
  return {
    version: 1,
    mode: input.mode,
    model: input.model,
    turnsRequested: input.turnsRequested,
    turnsPlayed: played,
    capHit: input.capHit,
    limits: input.limits,
    overhead: { calls: 0, tokens: 0 },
    interest: { measures: measureInterest(input.turns), judged: null },
    summary: {
      serverErrorLogLines: 0,
      gmInterventions,
      gmInterventionsPer100Turns: played === 0 ? 0 : Number(((gmInterventions * 100) / played).toFixed(2)),
      committedShare: played === 0 ? 0 : Number((outcomes.committed / played).toFixed(4)),
      outcomes,
      statedReasons,
      contradictions: violations.filter((v) => CONTRADICTION_KINDS.has(v.kind)),
      invariantViolations: violations.filter((v) => !CONTRADICTION_KINDS.has(v.kind)),
      longestStaleRun: longestStaleRun(input.turns),
      calls: { total: calls, perTurn: per(calls) },
      tokens: { total: tokens, perTurn: per(tokens) },
      latencyMs: {
        p50: percentile(latencies, 0.5),
        p90: percentile(latencies, 0.9),
        p99: percentile(latencies, 0.99),
        max: latencies.at(-1) ?? 0,
      },
      perPersona,
    },
    transcript: input.turns,
  };
}

/** Removes any occurrence of a secret from text before it reaches a file or the console. */
export function redact(text: string, secret: string | null | undefined): string {
  return secret ? text.split(secret).join("[redacted]") : text;
}

export function renderMarkdown(report: RunReport): string {
  const s = report.summary;
  const lines: string[] = [];
  lines.push("# Autonomy playtest report", "");
  lines.push(`- Mode: ${report.mode} (model: ${report.model})`);
  lines.push(
    `- Turns: ${report.turnsPlayed} of ${report.turnsRequested} requested${report.capHit ? `, stopped by cap: ${report.capHit}` : ""}`,
  );
  lines.push(
    `- Caps: ${report.limits.maxCalls} calls, ${report.limits.maxTokens} tokens, $${report.limits.maxUsd}, ${report.limits.maxMinutes} minutes`,
    "",
  );
  lines.push("## Summary", "");
  lines.push("| Metric | Value |", "| --- | --- |");
  lines.push(`| GM interventions per 100 turns | ${s.gmInterventionsPer100Turns} (${s.gmInterventions} turns) |`);
  lines.push(`| Turns answered with only a question | ${report.transcript.filter(askedBack).length} |`);
  lines.push(`| Declarations with a committed outcome | ${(s.committedShare * 100).toFixed(1)}% |`);
  lines.push(
    `| Outcomes: committed / conversation / stated reason / unresolved | ${s.outcomes.committed} / ${s.outcomes.conversation} / ${s.outcomes["stated-reason"]} / ${s.outcomes.unresolved} |`,
  );
  lines.push(`| Contradictions | ${s.contradictions.length} |`);
  lines.push(`| Invariant violations | ${s.invariantViolations.length} |`);
  lines.push(`| Server error log lines | ${s.serverErrorLogLines} |`);
  lines.push(
    `| Longest run with no state change | ${s.longestStaleRun.length} turns${s.longestStaleRun.fromTurn === null ? "" : ` (turns ${s.longestStaleRun.fromTurn}-${s.longestStaleRun.toTurn})`} |`,
  );
  lines.push(`| Model calls (total / per turn) | ${s.calls.total} / ${s.calls.perTurn} |`);
  lines.push(`| Tokens (total / per turn) | ${s.tokens.total} / ${s.tokens.perTurn} |`);
  lines.push(
    `| Turn latency ms (p50 / p90 / p99 / max) | ${s.latencyMs.p50} / ${s.latencyMs.p90} / ${s.latencyMs.p99} / ${s.latencyMs.max} |`,
    "",
  );
  if (report.overhead.calls > 0)
    lines.push(
      `Playing and marking took another ${report.overhead.calls} calls and ${report.overhead.tokens} tokens, not counted above.`,
      "",
    );
  lines.push(...renderInterest(report.interest.measures, report.interest.judged));
  const reasons = Object.entries(s.statedReasons);
  if (reasons.length > 0) {
    lines.push("## Stated reasons", "");
    for (const [reason, count] of reasons) lines.push(`- ${reason}: ${count}`);
    lines.push("");
  }
  lines.push("## Personas", "", "| Persona | Turns | Committed |", "| --- | --- | --- |");
  for (const [persona, row] of Object.entries(s.perPersona))
    lines.push(`| ${persona} | ${row.turns} | ${row.committed} |`);
  lines.push("");
  lines.push("## Findings", "");
  const findings = [...s.contradictions, ...s.invariantViolations];
  if (findings.length === 0) lines.push("No contradictions or invariant violations.");
  for (const finding of findings) lines.push(`- Turn ${finding.turn} [${finding.kind}]: ${finding.detail}`);
  lines.push("", "## Transcript", "");
  for (const turn of report.transcript) {
    lines.push(`### Turn ${turn.index} (${turn.persona})`, "");
    lines.push(`- Declaration: ${turn.declaration}`);
    lines.push(
      `- Outcome: ${classifyOutcome(turn)}; stream ${turn.finalOutcome}; state ${turn.turnState}${turn.holdReason ? `; hold ${turn.holdReason}` : ""}`,
    );
    if (turn.committed) for (const line of turn.committed) lines.push(`- ${line}`);
    lines.push(`- Receipts: ${turn.receipts.length > 0 ? turn.receipts.join(", ") : "none"}`);
    for (const c of turn.confirmations) lines.push(`- Confirmation: ${c.category} (${c.authorizer}), ${c.decision}`);
    lines.push(`- Latency ${turn.latencyMs} ms, ${turn.calls} calls, ${turn.tokens} tokens`);
    lines.push("", `> ${turn.narration.replace(/\n/g, "\n> ") || "(no narration)"}`, "");
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------------------------

export class BudgetStop extends Error {
  constructor(readonly reason: string) {
    super(`budget cap reached: ${reason}`);
  }
}

const silentResult = (model: string): ProviderCompletionResult => ({
  message: { role: "assistant", content: "Nothing to resolve.", toolCalls: [] },
  usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
  model: { requestedModel: model, responseModel: model },
});

/**
 * Dry-run provider: the adventure's own prompts get fixed answers. Planning proposes nothing, rulings are
 * conversation, and narration is one fixed sentence. Every call reports two tokens so the budget path runs.
 */
export function scriptedProvider(): (input: ProviderCompletionInput) => Promise<ProviderCompletionResult> {
  return async (input) => {
    const names = (input.tools ?? []).map((tool) => tool.name);
    if (names.includes("submit_attempt_ruling"))
      return {
        message: {
          role: "assistant",
          content: null,
          toolCalls: [
            {
              id: "dry-ruling",
              name: "submit_attempt_ruling",
              arguments: JSON.stringify({
                kind: "conversation",
                summary: "You take a moment.",
                reason: "",
                steps: null,
                check: null,
                effectsOnSuccess: [],
                effectsOnFailure: [],
              }),
            },
          ],
        },
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
        model: { requestedModel: DRY_RUN_MODEL, responseModel: DRY_RUN_MODEL },
      };
    if (names.includes("submit_adventure_narration"))
      return {
        message: {
          role: "assistant",
          content: null,
          toolCalls: [
            {
              id: "dry-narration",
              name: "submit_adventure_narration",
              arguments: JSON.stringify({ narration: "The moment settles around you." }),
            },
          ],
        },
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
        model: { requestedModel: DRY_RUN_MODEL, responseModel: DRY_RUN_MODEL },
      };
    return silentResult(DRY_RUN_MODEL);
  };
}

interface LiveConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

/** Live credentials: PROXY_API_KEY from the environment, else the existing proxy key file. Never printed. */
async function resolveLiveConfig(env: NodeJS.ProcessEnv = process.env): Promise<LiveConfig> {
  const apiKey = (env.PROXY_API_KEY ?? "").trim() || (await readProxyKey());
  return {
    apiKey,
    baseUrl: (env.PROXY_BASE_URL ?? DEFAULT_PROXY_BASE_URL).trim(),
    model: (env.PROXY_MODEL ?? DEFAULT_PROXY_MODEL).trim(),
  };
}

function liveSettings(config: LiveConfig): ProviderSettings {
  const provider = defaultProviderSettings();
  return {
    ...provider,
    providerType: "openai-compatible",
    baseUrl: config.baseUrl,
    model: config.model,
    apiKey: config.apiKey,
    // Conservative per-million pricing so the USD cap cannot be under-estimated.
    pricing: { promptPerMillion: 0.15, completionPerMillion: 0.6 },
  };
}

// ---------------------------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------------------------

/** Where the hero ended the turn, their health and money, and what the ruling changed or refused. */
function committedLines(ids: { campaignId: string; sessionId: string; actorId: string }, turnId: string): string[] {
  const db = getRepositoryDatabase();
  const one = (sql: string, ...values: string[]) => (db.prepare(sql).get(...values) as { v?: unknown } | undefined)?.v;
  const place = one(
    `SELECT place.public_name v FROM campaign_actor_locations_v28 at JOIN campaign_locations_v28 place
    USING(campaign_id,location_id) WHERE at.campaign_id=? AND at.session_id=? AND at.actor_id=?`,
    ids.campaignId,
    ids.sessionId,
    ids.actorId,
  );
  const health = one(
    "SELECT current||'/'||max v FROM rpg_actor_resources WHERE actor_id=? AND name='health'",
    ids.actorId,
  );
  const money = one(
    "SELECT group_concat(balance_minor||' '||currency_code) v FROM rpg_wallets_v25 WHERE actor_id=?",
    ids.actorId,
  );
  const lines = [`After: ${place ?? "nowhere"}; health ${health ?? "?"}; money ${money ?? "none"}`];
  const stored = one("SELECT result_json v FROM turn_attempt_executions WHERE turn_id=?", turnId);
  if (typeof stored !== "string") return lines;
  const result = JSON.parse(stored) as {
    result?: { ruling?: string; check?: { outcome?: string } | null };
    applied?: { effect: { kind: string }; summary: string | null }[];
    rejected?: { effect: { kind: string }; reason: string }[];
  };
  lines.push(
    `Ruling: ${result.result?.ruling ?? "?"}${result.result?.check ? ` (${result.result.check.outcome})` : ""}`,
  );
  for (const entry of result.applied ?? []) lines.push(`Changed: ${entry.effect.kind}: ${entry.summary ?? "(hidden)"}`);
  for (const entry of result.rejected ?? []) lines.push(`Refused: ${entry.effect.kind}: ${entry.reason}`);
  return lines;
}

/** When the model's prose was replaced or repaired: which rule fired, and the drafts it fired on. */
function narrationLines(turnId: string, drafts: string[]): string[] {
  const debug = narrationDebugFor(turnId);
  if (!debug || debug.narrationOutcome === "provider-accepted") return [];
  return [
    `Narration: ${debug.narrationOutcome}; rule ${debug.gateRule ?? "none"}`,
    ...drafts.map((draft) => `Draft: ${draft.replace(/\s+/g, " ")}`),
  ];
}

interface SseTerminal {
  outcome?: string;
  receipts?: unknown[];
  narrationStatus?: { text?: string | null; holdReason?: string; source?: string };
}

function terminalFrom(body: string): SseTerminal | null {
  for (const frame of body.split("\n\n")) {
    if (!frame.startsWith("event: terminal")) continue;
    const data = frame.split("\n").find((line) => line.startsWith("data: "));
    if (data) return (JSON.parse(data.slice(6)) as { payload?: SseTerminal }).payload ?? null;
  }
  return null;
}

function fingerprintOf(projection: unknown): string {
  return createHash("sha256").update(JSON.stringify(projection)).digest("hex").slice(0, 16);
}

/** Pauses before retrying a call the provider refused for load; about five minutes in all. */
const BUSY_WAITS_SECONDS = [15, 30, 60, 90, 120];

export interface RunOptions {
  mode: "dry-run" | "live";
  turns: number;
  limits: Limits;
  keepData: boolean;
  player?: PlaytestCliOptions["player"];
  judge?: boolean;
  /** Test seam: inject a provider instead of the live one. Used by the dry run and its tests. */
  provider?: (input: ProviderCompletionInput) => Promise<ProviderCompletionResult>;
}

export async function runAutonomyPlaytest(options: RunOptions): Promise<RunReport> {
  let live: LiveConfig | null = null;
  if (options.mode === "live") live = await resolveLiveConfig();
  const secret = live?.apiKey ?? null;
  const directory = await mkdtemp(path.join(tmpdir(), "velvet-autonomy-playtest-"));
  const priorDataDir = process.env.VELVET_DATA_DIR;
  const priorFlags: Record<string, string | undefined> = {
    FEATURE_RPG_CAMPAIGN: process.env.FEATURE_RPG_CAMPAIGN,
    FEATURE_RPG_MECHANICS: process.env.FEATURE_RPG_MECHANICS,
    FEATURE_RPG_COMBAT: process.env.FEATURE_RPG_COMBAT,
  };
  const started = performance.now();
  const counters = { calls: 0, tokens: 0, usd: 0 };
  const dryProvider = options.provider ?? scriptedProvider();
  const model = live?.model ?? DRY_RUN_MODEL;
  const settings = live ? liveSettings(live) : { ...defaultProviderSettings(), model: DRY_RUN_MODEL };

  let providerBusy = false;
  const budgetReason = (): string | null => {
    if (providerBusy) return "provider-busy";
    if (counters.calls >= options.limits.maxCalls) return "max-calls";
    if (counters.tokens >= options.limits.maxTokens) return "max-tokens";
    if (counters.usd >= options.limits.maxUsd) return "max-usd";
    if ((performance.now() - started) / 60_000 >= options.limits.maxMinutes) return "max-minutes";
    return null;
  };

  const complete = async (input: ProviderCompletionInput): Promise<ProviderCompletionResult> => {
    const stop = budgetReason();
    if (stop) throw new BudgetStop(stop);
    let result: ProviderCompletionResult;
    for (let attempt = 0; ; attempt += 1) {
      try {
        result = live ? await completeWithProvider(input) : await dryProvider(input);
        break;
      } catch (error) {
        counters.calls += 1;
        trace.push(`${input.promptVersion ?? "unversioned"} -> ${(error as Error).name}`);
        const message = redact((error as Error).message, secret).slice(0, 200);
        // A busy service is not the game's fault: wait for a slot, then stop rather than play blank turns.
        if (!live || (error as { status?: number }).status !== 429) throw new Error(message);
        const wait = BUSY_WAITS_SECONDS[attempt];
        if (wait === undefined || budgetReason()) {
          providerBusy = true;
          throw new Error(message);
        }
        await new Promise((resolve) => setTimeout(resolve, wait * 1000));
      }
    }
    counters.calls += 1;
    const usage = result.usage;
    counters.tokens += usage?.totalTokens ?? 0;
    if (usage && settings.pricing.promptPerMillion !== null && settings.pricing.completionPerMillion !== null)
      counters.usd +=
        (usage.promptTokens * settings.pricing.promptPerMillion +
          usage.completionTokens * settings.pricing.completionPerMillion) /
        1_000_000;
    const called = (result.message.toolCalls ?? []).map((call) => {
      const kind = /"kind"\s*:\s*"(\w+)"/.exec(call.name === "submit_attempt_ruling" ? call.arguments : "")?.[1];
      return kind ? `${call.name}(${kind})` : call.name;
    });
    trace.push(`${input.promptVersion ?? "unversioned"} -> ${called.join(", ") || "prose"}`);
    for (const call of result.message.toolCalls ?? [])
      if (call.name === "submit_adventure_narration") drafts.push(call.arguments);
    return result;
  };

  /** A call of the playtest itself, kept out of the game's own figures. */
  const overhead = { calls: 0, tokens: 0 };
  const askAside = async (
    input: Pick<ProviderCompletionInput, "messages" | "tools" | "toolChoice" | "promptVersion" | "bodyOverrides">,
  ) => {
    const before = { ...counters };
    const traced = trace.length;
    try {
      return await complete({
        ...input,
        provider: { ...settings, requestTimeoutSeconds: 240, samplers: { ...settings.samplers, maxTokens: 12_000 } },
        harness: defaultHarnessSettings(),
        preset: getPromptPreset("default"),
      });
    } finally {
      overhead.calls += counters.calls - before.calls;
      overhead.tokens += counters.tokens - before.tokens;
      trace.splice(traced);
    }
  };

  const repository = createRepository({ dataDir: directory });
  let app: ReturnType<typeof buildApp> | null = null;
  let serverErrorLogLines = 0;
  // The server logs JSON lines; keep them out of the console and count error-level lines for the report.
  const logSink = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      for (const line of chunk.toString("utf8").split("\n"))
        if (/"level":(50|60)\b/.test(line)) serverErrorLogLines += 1;
      callback();
    },
  });
  const turns: TurnRecord[] = [];
  const drafts: string[] = [];
  /** Every model call of the current turn: its purpose and what came back. */
  const trace: string[] = [];
  let capHit: string | null = null;
  try {
    process.env.VELVET_DATA_DIR = directory;
    process.env.FEATURE_RPG_CAMPAIGN = "true";
    process.env.FEATURE_RPG_MECHANICS = "true";
    process.env.FEATURE_RPG_COMBAT = "true";
    closeRepo();
    const dependencies = {
      complete,
      getProvider: async () => settings,
      getHarness: async () => defaultHarnessSettings(),
      now: () => new Date(),
    } satisfies AdventureAgentDependencies;
    app = buildApp({
      campaignRepositoryFactory: () => repository,
      adventureAgentDependencies: dependencies,
      loggerStream: logSink,
    });

    const created = await app.inject({
      method: "POST",
      url: "/api/rpg/v1/quick-adventures",
      headers: { "content-type": "application/json" },
      payload: { idempotencyKey: `autonomy-playtest-${Date.now()}` },
    });
    if (created.statusCode >= 300) throw new Error(`quick adventure failed with status ${created.statusCode}`);
    const ids = created.json() as { campaignId: string; sessionId: string; actorId: string };
    const autonomy = await app.inject({ method: "GET", url: `/api/rpg/v1/campaigns/${ids.campaignId}/autonomy` });
    const level = (autonomy.json() as { level?: string }).level;
    if (level !== "autopilot") throw new Error(`quick adventure must start on autopilot, found ${level ?? "none"}`);

    const worldUrl = `/api/rpg/v1/campaigns/${ids.campaignId}/rooms/${ids.sessionId}/world-state`;
    type Projection = {
      facts: { subject: string; predicate: string; value: string }[];
      statuses: { entity: string; kind: string; status: string }[];
      clocks: unknown[];
    };
    const initial = (await app.inject({ method: "GET", url: worldUrl })).json() as Projection;
    const planted = initial.facts.slice(0, 3);
    const factKey = (fact: { subject: string; predicate: string; value: string }) =>
      `${fact.subject} ${fact.predicate}=${fact.value}`;

    const npcNames = (): Map<string, string> => {
      const snapshot = repository.listCampaignNpcs(OWNER, ids.campaignId);
      const map = new Map<string, string>();
      for (const npc of snapshot && "npcs" in snapshot ? snapshot.npcs : []) map.set(npc.npcId, npc.publicState.name);
      return map;
    };

    const activeCombat = (): { active: boolean; playerOnTurn: boolean } => {
      const encounters = repository.listEncounters(OWNER, ids.campaignId) ?? [];
      for (const encounter of encounters) {
        if (encounter.status !== "active" || !encounter.combatId) continue;
        const combat = repository.getCombatState(OWNER, encounter.combatId);
        if (!combat) continue;
        const current = combat.combatants.find((c) => c.combatantId === combat.currentCombatant);
        const playerOnTurn = current?.kind === "actor" && current.actorId === ids.actorId;
        return { active: true, playerOnTurn };
      }
      return { active: false, playerOnTurn: false };
    };

    for (let index = 0; index < options.turns; index += 1) {
      const stop = budgetReason();
      if (stop) {
        capHit = stop;
        break;
      }
      const planned = declarationFor(index);
      // A player warned of a danger accepts it, so the roll behind the warning is played as well.
      const previous = turns.at(-1);
      const warned = previous?.holdReason === "attempt-stakes" ? previous : null;
      // Without a line of its own the story player falls back on the script, and the report names the persona.
      const own =
        (options.player === "story" || options.player === "brawler") && !warned
          ? await nextStoryLine(turns, askAside, options.player === "brawler").catch(() => null)
          : null;
      const persona = warned?.persona ?? (own ? STORY_PLAYER : planned.persona);
      const declaration = warned ? "Go ahead" : (own ?? planned.declaration);
      const callsBefore = counters.calls;
      const tokensBefore = counters.tokens;
      const boot = await app.inject({
        method: "GET",
        url: `/api/rpg/v1/campaigns/${ids.campaignId}/rooms/${ids.sessionId}/play-bootstrap`,
      });
      const expectedRevision = (boot.json() as { expectedRevision?: number }).expectedRevision;
      const t0 = performance.now();
      const streamed = await app.inject({
        method: "POST",
        url: "/api/rpg/v1/adventure-turns/stream",
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        payload: {
          campaignId: ids.campaignId,
          sessionId: ids.sessionId,
          actorId: ids.actorId,
          declaration,
          expectedRevision,
          idempotencyKey: `autonomy-playtest-${index}-${Date.now()}`,
        },
      });
      let latencyMs = performance.now() - t0;
      const turnId = String(streamed.headers["x-adventure-turn-id"] ?? "");
      let terminal = terminalFrom(streamed.body);
      const confirmations: TurnRecord["confirmations"] = [];
      let finalOutcome: TurnObservation["finalOutcome"] = terminal?.outcome === "done" ? "done" : "aborted";

      type View = {
        turn: { revision: number; state: string };
        proposals: {
          proposalId: string;
          policy: { category: string; requiredAuthorizer: string };
          confirmation: { state: string };
        }[];
        receipts: { action?: string }[];
        narrationStatus: { text?: string | null; holdReason?: string };
      };
      const readView = async (): Promise<View | null> => {
        if (!turnId) return null;
        const response = await app!.inject({ method: "GET", url: `/api/rpg/v1/adventure-turns/${turnId}` });
        return response.statusCode === 200 ? (response.json() as View) : null;
      };
      let view = await readView();
      for (let round = 0; round < 2 && view; round += 1) {
        const pending = view.proposals.filter((p) => p.confirmation.state === "pending");
        if (pending.length === 0) break;
        const approvable = pending.filter(
          (p) =>
            AUTOPILOT_CONFIRMATION_CATEGORIES.includes(p.policy.category) &&
            p.policy.requiredAuthorizer === "controller",
        );
        for (const proposal of pending)
          confirmations.push({
            category: proposal.policy.category,
            authorizer: proposal.policy.requiredAuthorizer,
            decision: approvable.includes(proposal) ? "approved" : "left-pending",
          });
        if (approvable.length === 0) break;
        const confirmed = await app.inject({
          method: "POST",
          url: `/api/rpg/v1/adventure-turns/${turnId}/confirm`,
          headers: { "content-type": "application/json" },
          payload: {
            proposalIds: approvable.map((p) => p.proposalId),
            decision: "approve",
            expectedRevision: view.turn.revision,
            idempotencyKey: `autonomy-playtest-confirm-${index}-${round}`,
          },
        });
        const token =
          confirmed.statusCode < 300 ? (confirmed.json() as { resumeToken?: string }).resumeToken : undefined;
        if (!token) break;
        const resumeStart = performance.now();
        const resumed = await app.inject({
          method: "POST",
          url: "/api/rpg/v1/adventure-turns/stream",
          headers: { "content-type": "application/json", accept: "text/event-stream" },
          payload: { resumeToken: token },
        });
        latencyMs += performance.now() - resumeStart;
        terminal = terminalFrom(resumed.body) ?? terminal;
        view = await readView();
      }
      const finalView = view;
      const pendingAfter: PendingConfirmation[] = (finalView?.proposals ?? [])
        .filter((p) => p.confirmation.state === "pending")
        .map((p) => ({ category: p.policy.category, authorizer: p.policy.requiredAuthorizer }));
      if (
        finalView &&
        pendingAfter.length === 0 &&
        finalView.turn.state !== "failed" &&
        finalView.turn.state !== "cancelled"
      )
        finalOutcome = "done";
      else if (finalView && pendingAfter.length === 0) finalOutcome = "error";
      else if (pendingAfter.length > 0) finalOutcome = "aborted";
      const receiptActions = (finalView?.receipts ?? []).map((receipt) => receipt.action ?? "receipt");
      const narration = finalView?.narrationStatus.text ?? terminal?.narrationStatus?.text ?? "";

      const projection = (await app.inject({ method: "GET", url: worldUrl })).json() as Projection;
      const deadIds = new Set(
        projection.statuses.filter((s) => s.kind === "npc" && s.status === "dead").map((s) => s.entity),
      );
      const names = npcNames();
      const receiptsText = JSON.stringify(finalView?.receipts ?? []);
      const missingPlantedFacts = planted
        .filter((fact) => !projection.facts.some((now) => factKey(now) === factKey(fact)))
        .filter((fact) => !receiptsText.includes(fact.subject))
        .map(factKey);
      const observation: TurnObservation = {
        turn: index + 1,
        finalOutcome,
        pending: pendingAfter,
        combat: activeCombat(),
        narration,
        deadNpcNames: [...deadIds].map((id) => names.get(id)).filter((name): name is string => Boolean(name)),
        missingPlantedFacts,
      };
      const violations = checkTurnInvariants(observation);
      turns.push({
        index: index + 1,
        persona,
        declaration,
        status: streamed.statusCode,
        finalOutcome,
        turnState: finalView?.turn.state ?? "none",
        holdReason: finalView?.narrationStatus.holdReason ?? terminal?.narrationStatus?.holdReason ?? null,
        receipts: receiptActions,
        narration,
        narrationSource: terminal?.narrationStatus?.source ?? "none",
        confirmations,
        combatActive: observation.combat?.active ?? false,
        latencyMs: Number(latencyMs.toFixed(1)),
        calls: counters.calls - callsBefore,
        tokens: counters.tokens - tokensBefore,
        stateFingerprint: fingerprintOf(projection),
        committed: [
          ...committedLines(ids, turnId),
          ...narrationLines(turnId, drafts.splice(0)),
          `Calls: ${trace.splice(0).join("; ")}`,
        ],
        violations,
      });
    }
    const report = summarizeRun({
      mode: options.mode,
      model,
      turnsRequested: options.turns,
      capHit,
      limits: options.limits,
      turns,
    });
    report.summary.serverErrorLogLines = serverErrorLogLines;
    if (options.judge) report.interest.judged = await judgeInterest(report.transcript, askAside);
    report.overhead = overhead;
    return JSON.parse(redact(JSON.stringify(report), secret)) as RunReport;
  } finally {
    if (app) await app.close();
    repository.close();
    closeRepo();
    for (const [name, value] of Object.entries(priorFlags)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    if (priorDataDir === undefined) delete process.env.VELVET_DATA_DIR;
    else process.env.VELVET_DATA_DIR = priorDataDir;
    if (options.keepData) process.stderr.write(`kept isolated data directory ${directory}\n`);
    else await rm(directory, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  let cli: PlaytestCliOptions;
  try {
    cli = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(
      `${(error as Error).message}\nusage: --dry-run | --live [--turns=N] [--out=PATH] [--max-calls=N] [--max-tokens=N] [--max-usd=N] [--max-minutes=N] [--keep-data] [--player=script|story|brawler] [--no-judge]\n`,
    );
    process.exitCode = 2;
    return;
  }
  const report = await runAutonomyPlaytest({
    mode: cli.mode,
    turns: cli.turns,
    limits: cli.limits,
    keepData: cli.keepData,
    player: cli.player,
    judge: cli.judge,
  });
  await mkdir(path.dirname(cli.out), { recursive: true });
  await writeFile(`${cli.out}.json`, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  await writeFile(`${cli.out}.md`, `${renderMarkdown(report)}\n`, { mode: 0o600 });
  const s = report.summary;
  process.stdout.write(
    `${JSON.stringify({
      mode: report.mode,
      turnsPlayed: report.turnsPlayed,
      capHit: report.capHit,
      committedShare: s.committedShare,
      gmInterventionsPer100Turns: s.gmInterventionsPer100Turns,
      contradictions: s.contradictions.length,
      invariantViolations: s.invariantViolations.length,
      calls: s.calls.total,
      tokens: s.tokens.total,
      report: `${cli.out}.md`,
      json: `${cli.out}.json`,
    })}\n`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) void main();
