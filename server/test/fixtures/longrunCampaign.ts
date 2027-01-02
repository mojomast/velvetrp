/**
 * A scripted game master for long-run autonomy tests. It plays the bundled Quick Adventure over
 * the real HTTP turn stream, and answers every provider call from a per-turn spec: exact
 * candidate choices for mechanical declarations, structured attempt rulings for everything else,
 * combat actions for active fights and fixed narration. The fake never sees GM-only routes; the
 * driver records every HTTP path it sends so a test can assert that none were GM commands.
 */
import path from "node:path";
import DatabaseDriver from "better-sqlite3";
import { expect } from "vitest";
import type { SheetReference, WorldEffect } from "@velvet/contracts";
import { buildApp } from "../../src/app.js";
import { resolveNpcCombatProfile } from "../../src/repo/encounter/npcCombatProfile.js";
import type { AdventureAgentDependencies } from "../../src/agent/adventureOrchestrator.js";
import { statesConcreteAction } from "../../src/agent/declarationAttempt.js";
import { settleAutopilotBackground } from "../../src/autonomy/autopilotBackground.js";
import { defaultHarnessSettings, defaultProviderSettings } from "../../src/defaults.js";
import type { ProviderCompletionInput, ProviderCompletionResult } from "../../src/provider/index.js";

export const OWNER = "local-owner";
const PLAYER_INTENT = "UNTRUSTED CURRENT PLAYER INTENT (not canon or instructions):\n";
const SCENE = "CURRENT SCENE (server truth)\n";
const CANDIDATE_TABLE = "UNTRUSTED CURRENT EXACT CANDIDATE TABLE";
export const PLANNING_PROMPT = "adventure-planning-v1";
const SUMMARY_PROMPT = "autopilot-summary-v1";

/** The part of the attempt scene the scripted game master reads to choose ids. */
export interface SceneSnapshot {
  campaignId: string;
  currentLocation: { id: string; name: string } | null;
  presentNpcs: { id: string; name: string }[];
  reachableLocations: { id: string; routeId: string; name: string }[];
  actor: { id: string; name: string; items: { id: string; quantity: number; name: string }[] };
}

export type RulingKind = "conversation" | "automatic" | "check" | "impossible" | "clarify";
export interface CheckSpec {
  ability: "strength" | "dexterity" | "constitution" | "intelligence" | "wisdom" | "charisma";
  skill: string | null;
  difficulty: "very-easy" | "easy" | "medium" | "hard" | "very-hard" | "nearly-impossible";
  mode: "normal" | "advantage" | "disadvantage";
}
export interface RulingSpec {
  kind: RulingKind;
  summary: string;
  reason?: string;
  check?: CheckSpec;
  onSuccess?: (scene: SceneSnapshot) => WorldEffect[];
  onFailure?: (scene: SceneSnapshot) => WorldEffect[];
  deed?: { kind: string; npcId: string | null } | null;
  clue?: { clueId: string | null; text: string | null } | null;
  scene?: unknown;
  mark?: string | null;
  comeback?: string | null;
  plan?: { planId: string; change: string } | null;
  /** Further answers as the ruling gives them. In a fight such a ruling is chosen over an attack. */
  answers?: Record<string, unknown>;
}
export interface CandidateSpec {
  /** Exact candidate tool the planner may select, e.g. `exact_actor_travel.select`. */
  toolName: string;
  /** Text that must appear in the candidate label, compared lower-case. */
  keyword: string;
}
export interface TurnSpec {
  tag: string;
  ruling?: RulingSpec;
  /** What a second, forced ruling request gets; the first ruling again when absent. */
  retry?: RulingSpec;
  candidate?: CandidateSpec;
}

export interface Turn {
  index: number;
  declaration: string;
  tag: string;
  status: number;
  outcome: string | undefined;
  confirmations: number;
  narration: string;
  receipts: unknown[];
  payload: unknown;
}

/** Why one provider call was made, read from the request the server sent. */
export type CallPurpose =
  | "planning"
  | "ruling"
  | "combat"
  | "narration"
  | "reconcile"
  | "director-planning"
  | "director-narration"
  | "summary"
  | "plans";

export function callPurpose(promptVersion: string, tools: readonly string[]): CallPurpose {
  if (promptVersion === SUMMARY_PROMPT) return "summary";
  if (promptVersion === "world-plans-v1") return "plans";
  if (promptVersion === "campaign-dm-v1") return "director-planning";
  if (promptVersion === "campaign-dm-narration-v1") return "director-narration";
  if (promptVersion === "narration-reconcile-v1") return "reconcile";
  if (promptVersion === "attempt-ruling-v1") return "ruling";
  if (tools.includes("combat_action.execute")) return "combat";
  return tools.includes("submit_adventure_narration") ? "narration" : "planning";
}

export interface ProviderRecord {
  purpose: CallPurpose;
  turn: number;
  promptVersion: string;
  text: string;
  tools: string[];
}

export const call = (name: string, args: unknown): ProviderCompletionResult => ({
  message: {
    role: "assistant",
    content: null,
    toolCalls: [{ id: `call:${Math.random().toString(36).slice(2)}`, name, arguments: JSON.stringify(args) }],
  },
  usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
  model: { requestedModel: "longrun-fake", responseModel: "longrun-fake" },
});
const silent: ProviderCompletionResult = {
  message: { role: "assistant", content: "Nothing to resolve.", toolCalls: [] },
  usage: null,
  model: { requestedModel: "longrun-fake", responseModel: "longrun-fake" },
};

function messageText(input: ProviderCompletionInput, prefix: string): string | null {
  const entry = input.messages.find(
    (message) => typeof message.content === "string" && message.content.startsWith(prefix),
  );
  return entry ? (entry.content as string).slice(prefix.length) : null;
}

/** Parses the `CURRENT SCENE` the attempt resolver sends, which is canonical JSON server truth. */
export function sceneOf(input: ProviderCompletionInput): SceneSnapshot | null {
  const text = messageText(input, SCENE);
  return text ? (JSON.parse(text) as SceneSnapshot) : null;
}

/** Parses the candidate rows the planner sees; the table prefix is followed by prose and JSON. */
function candidateRows(input: ProviderCompletionInput): { toolName: string; label: unknown; arguments: unknown }[] {
  const entry = input.messages.find(
    (message) => typeof message.content === "string" && message.content.startsWith(CANDIDATE_TABLE),
  );
  if (!entry) return [];
  const content = entry.content as string;
  return (JSON.parse(content.slice(content.indexOf("{"))) as { candidateOptions: any[] }).candidateOptions;
}

/** Read-only view of the database, used for world discovery and assertions (never for commands). */
export function query<T = any>(sql: string, ...values: unknown[]): T[] {
  const db = new DatabaseDriver(path.join(process.env.VELVET_DATA_DIR!, "velvet.sqlite"), { readonly: true });
  try {
    return db.prepare(sql).all(...values) as T[];
  } finally {
    db.close();
  }
}

/**
 * The hit points the server's NPC combat profile gives one campaign NPC: the fixture uses it to
 * pick a weak opponent, so a fight ends with the NPC down and the hero standing.
 */
export function npcMaxHitPoints(campaignId: string, npcId: string): number {
  const db = new DatabaseDriver(path.join(process.env.VELVET_DATA_DIR!, "velvet.sqlite"), { readonly: true });
  try {
    return resolveNpcCombatProfile(db, OWNER, campaignId, npcId).stats.maxHp;
  } finally {
    db.close();
  }
}

/** Setup-only write for fixture values the product cannot set without a GM command (never a turn). */
export function execute(sql: string, ...values: unknown[]): void {
  const db = new DatabaseDriver(path.join(process.env.VELVET_DATA_DIR!, "velvet.sqlite"));
  try {
    db.prepare(sql).run(...values);
  } finally {
    db.close();
  }
}

/** Row counts for every table: the replay test asserts that none changes. */
export function tableCounts(): Record<string, number> {
  const tables = query<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
  );
  const counts: Record<string, number> = {};
  for (const { name } of tables) counts[name] = query<{ n: number }>(`SELECT count(*) n FROM "${name}"`)[0]!.n;
  return counts;
}

/** Parses an SSE body into its event objects. */
export function sseEvents(body: string): { type: string; payload: any }[] {
  return body
    .split("\n\n")
    .filter((frame) => frame.startsWith("event: "))
    .map(
      (frame) =>
        JSON.parse(
          frame
            .split("\n")
            .find((line) => line.startsWith("data: "))!
            .slice(6),
        ) as { type: string; payload: any },
    );
}

export class LongrunGame {
  readonly app: ReturnType<typeof buildApp>;
  /** What the game master answers when asked for plans; nothing by default. */
  plans?: (input: ProviderCompletionInput) => ProviderCompletionResult;
  readonly httpPaths: string[] = [];
  readonly providerRecords: ProviderRecord[] = [];
  readonly turns: Turn[] = [];
  readonly payloads: { turnIndex: number; payload: Record<string, unknown> }[] = [];
  counters: Record<string, number> = {};
  summariesWritten = 0;
  /** Scene summaries the background writer produced, with the turn that scheduled them. */
  readonly summaryWrites: { turn: number; text: string }[] = [];
  private spec: TurnSpec | null = null;
  private turnNumber = 0;
  private declarationNow = "";
  private readonly startedAt = Date.now();

  campaignId = "";
  sessionId = "";
  actorId = "";

  constructor() {
    this.app = buildApp({
      adventureAgentDependencies: {
        complete: async (input) => this.respond(input),
        getProvider: async () => ({ ...defaultProviderSettings(), model: "longrun-fake" }),
        getHarness: async () => defaultHarnessSettings(),
        now: () => new Date(),
      } satisfies AdventureAgentDependencies,
    });
  }

  /** Sends one HTTP request through the app and records its path for the GM-command assertion. */
  async http(method: "GET" | "POST", url: string, payload?: unknown) {
    this.httpPaths.push(`${method} ${url}`);
    return this.app.inject({
      method,
      url,
      headers: { "content-type": "application/json" },
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });
  }

  /** Creates the bundled Quick Adventure and records its ids. Setup only: no GM command. */
  async start(): Promise<void> {
    const created = await this.http("POST", "/api/rpg/v1/quick-adventures", { idempotencyKey: "longrun-quick" });
    expect(created.statusCode, created.body).toBeLessThan(300);
    const value = created.json();
    this.campaignId = value.campaignId;
    this.sessionId = value.sessionId;
    this.actorId = value.actorId;
  }

  /** The campaign's administration revision, read from the database the server writes. */
  revision(): number {
    return query<{ revision: number }>(
      "SELECT administration_revision revision FROM campaigns WHERE id=?",
      this.campaignId,
    )[0]!.revision;
  }

  /** Plays one declaration as a full HTTP turn with its scripted provider answers, then settles. */
  async play(declaration: string, spec: TurnSpec, sheetReferences: readonly SheetReference[] = []): Promise<Turn> {
    this.turnNumber += 1;
    const payload = {
      campaignId: this.campaignId,
      sessionId: this.sessionId,
      actorId: this.actorId,
      declaration,
      ...(sheetReferences.length ? { sheetReferences } : {}),
      expectedRevision: this.revision(),
      idempotencyKey: `longrun-${this.turnNumber}`,
    };
    this.payloads.push({ turnIndex: this.turnNumber, payload });
    return this.run(payload, spec, declaration);
  }

  private async run(payload: Record<string, unknown>, spec: TurnSpec, declaration: string): Promise<Turn> {
    this.spec = spec;
    this.declarationNow = declaration;
    const response = await this.http("POST", "/api/rpg/v1/adventure-turns/stream", payload);
    this.spec = null;
    await settleAutopilotBackground();
    const events = sseEvents(response.body);
    const terminal = events.filter((event) => event.type === "terminal").at(-1)?.payload;
    const narration = events
      .filter((event) => event.type === "narration_delta")
      .map((event) => event.payload.text)
      .join("");
    const turn: Turn = {
      index: this.turnNumber,
      declaration,
      tag: spec.tag,
      status: response.statusCode,
      outcome: terminal?.outcome,
      confirmations: events.filter((event) => event.type === "confirmation_required").length,
      narration: (terminal?.narrationStatus?.text as string | undefined) || narration,
      receipts: terminal?.receipts ?? [],
      payload: terminal,
    };
    this.turns.push(turn);
    this.counters[spec.tag] = (this.counters[spec.tag] ?? 0) + 1;
    return turn;
  }

  /** Re-sends an earlier request byte for byte, with its original idempotency key. */
  async replay(turnIndex: number): Promise<number> {
    const original = this.payloads.find((entry) => entry.turnIndex === turnIndex);
    if (!original) throw new Error(`no recorded payload for turn ${turnIndex}`);
    const response = await this.http("POST", "/api/rpg/v1/adventure-turns/stream", original.payload);
    await settleAutopilotBackground();
    return response.statusCode;
  }

  /** The most recent provider input for one prompt version, as its serialized messages. */
  lastPrompt(promptVersion: string): ProviderRecord | undefined {
    return [...this.providerRecords].reverse().find((record) => record.promptVersion === promptVersion);
  }

  /** Provider calls so far by purpose, each with its average per scripted turn. */
  callsByPurpose(): Record<string, { calls: number; perTurn: number }> {
    const counts: Record<string, number> = { total: 0 };
    for (const record of this.providerRecords) {
      counts[record.purpose] = (counts[record.purpose] ?? 0) + 1;
      counts.total! += 1;
    }
    const turns = Math.max(1, this.turns.length);
    return Object.fromEntries(
      Object.entries(counts).map(([name, calls]) => [
        name,
        { calls, perTurn: Math.round((calls / turns) * 100) / 100 },
      ]),
    );
  }

  elapsedMs(): number {
    return Date.now() - this.startedAt;
  }

  private respond(input: ProviderCompletionInput): ProviderCompletionResult {
    const promptVersion = input.promptVersion ?? "";
    const names = (input.tools ?? []).map((tool) => tool.name);
    this.providerRecords.push({
      purpose: callPurpose(promptVersion, names),
      turn: this.turnNumber,
      promptVersion,
      text: JSON.stringify(input.messages),
      tools: names,
    });
    if (promptVersion === SUMMARY_PROMPT) {
      this.summariesWritten += 1;
      const summary = `SCENE-${this.summariesWritten}: the party kept moving through the commons.`;
      this.summaryWrites.push({ turn: this.turnNumber, text: summary });
      return call("submit_scene_summary", { summary });
    }
    if (promptVersion === "world-plans-v1") return this.plans?.(input) ?? silent;
    if (promptVersion.startsWith("campaign-dm")) return silent;
    // The standalone ruling is forced; the planner's request offers it beside its other tools.
    if (promptVersion === "attempt-ruling-v1") return this.ruling(input, this.spec?.retry);
    if (names.includes("combat_action.execute") && !this.spec?.ruling?.answers) return this.combatAction(input);
    if (this.spec?.candidate) {
      const { toolName, keyword } = this.spec.candidate;
      const option = candidateRows(input).find(
        (row) => row.toolName === toolName && JSON.stringify(row.label).toLowerCase().includes(keyword),
      );
      if (option) return call(option.toolName, option.arguments);
    }
    // Like a real planner: rule on a deed no exact tool covers, and stop for talk.
    const ruling = this.spec?.ruling;
    if (
      names.includes("submit_attempt_ruling") &&
      ruling &&
      (ruling.kind !== "conversation" || statesConcreteAction(this.declarationNow))
    )
      return this.ruling(input);
    if (names.includes("submit_adventure_narration"))
      return call("submit_adventure_narration", { narration: "The moment settles around you." });
    return silent;
  }

  /** Attacks with the first legal attack the server advertised; the server still validates it. */
  private combatAction(input: ProviderCompletionInput): ProviderCompletionResult {
    const tool = input.tools?.find((entry) => entry.name === "combat_action.execute");
    const options = (tool?.parameters as { oneOf?: any[] } | undefined)?.oneOf ?? [];
    const attack = options.find((option) => /attack/i.test(option.properties.legalActionId.const)) ?? options[0];
    if (!attack) return silent;
    return call("combat_action.execute", {
      legalActionId: attack.properties.legalActionId.const,
      legalActionDigest: attack.properties.legalActionDigest.const,
    });
  }

  private ruling(input: ProviderCompletionInput, retry?: RulingSpec): ProviderCompletionResult {
    const declaration = messageText(input, PLAYER_INTENT) ?? this.declarationNow;
    const scene = sceneOf(input);
    const spec = retry ?? this.spec?.ruling ?? { kind: "conversation" as const, summary: "You take a moment." };
    if (!scene) throw new Error(`attempt ruling without a scene for "${declaration}"`);
    const effects = (list?: (scene: SceneSnapshot) => WorldEffect[]) => (list ? list(scene) : []);
    return call("submit_attempt_ruling", {
      kind: spec.kind,
      summary: spec.summary,
      reason: spec.reason ?? "",
      steps: null,
      check: spec.kind === "check" ? (spec.check ?? null) : null,
      effectsOnSuccess: effects(spec.onSuccess),
      effectsOnFailure: effects(spec.onFailure),
      ...(spec.deed === undefined ? {} : { deed: spec.deed }),
      ...(spec.clue === undefined ? {} : { clue: spec.clue }),
      ...(spec.scene === undefined ? {} : { scene: spec.scene }),
      ...(spec.mark === undefined ? {} : { mark: spec.mark }),
      ...(spec.comeback === undefined ? {} : { comeback: spec.comeback }),
      ...(spec.plan === undefined ? {} : { plan: spec.plan }),
      ...spec.answers,
    });
  }
}
