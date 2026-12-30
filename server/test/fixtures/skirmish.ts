import DatabaseDriver, { type Database } from "better-sqlite3";
import path from "node:path";
import { afterEach, expect } from "vitest";
import { CHARACTER_BUILDER_STANDARD_ARRAY, SRD_5_1_CHARACTER_BUILDER_ATTRIBUTE_IDS } from "@velvet/contracts";
import { closeRepo, createRepository, SRD_5_1_STARTER_CATALOG } from "../../src/repo/index.js";
import { planMonsterTurn } from "../../src/repo/encounter/monsterTurnPlanner.js";

/** Named here so the fixture's return type can be written down in a declaration file. */
export interface SkirmishDatabase extends Database {}

export const OWNER = "local-owner";
export const AT = "2038-06-01T00:00:00.000Z";
const open: DatabaseDriver.Database[] = [];
/** Shared by every fixture so repeated campaigns in one data directory never reuse an id. */
let sequence = 0;
/** Call once per test file: releases every database a skirmish opened. */
export const releaseSkirmishes = () =>
  afterEach(() => {
    for (const db of open.splice(0)) db.close();
    closeRepo();
  });

/** Two heroes against the named enemy templates. Every die rolls its minimum unless `dice.high`. */
export function skirmish(
  enemies: string[],
  level: "assisted" | "autopilot" = "autopilot",
  /** A clock that moves, for rules that compare moments. */
  options: { ticking?: boolean; /** Stat blocks on the heroes' side. */ allied?: string[] } = {},
) {
  let ticks = 0;
  const dice = { high: false };
  let thrown = 0;
  const deps = {
    clock: { now: () => new Date(Date.parse(AT) + (options.ticking ? ++ticks : 0)) },
    ids: { nextId: () => `tactics-${++sequence}` },
    rng: {
      integer: (min: number, max: number) => {
        if (min === 1 && max === 21) thrown += 1;
        return dice.high ? max - 1 : min;
      },
    },
  };
  const repo = createRepository(deps);
  const campaign = repo.createCampaign(OWNER, { name: "Enemy tactics" });
  repo.installSrdStarterCatalog(OWNER);
  repo.configureSrdStarterCatalog(OWNER, campaign.id, { expectedRevision: 0, idempotencyKey: "pins" });
  if (level !== "assisted")
    repo.setCampaignAutonomy(OWNER, campaign.id, { level, maxBeatsPerTurn: 0, expectedRevision: 0 });
  const definitions = SRD_5_1_STARTER_CATALOG.definitions;
  const personas = ["Ada", "Brenna"].map((name) =>
    repo.createCharacter({ name, age: 30, archetype: "Fighter", boundaries: "", fictionalConfirmed: true }),
  );
  const actors = personas.map((persona, index) => {
    const draft = repo.createCharacterDraft(OWNER, campaign.id, {
      personaId: persona.id,
      controllerPrincipalId: OWNER,
      durability: "durable",
      allocation: {
        method: "standard-array",
        scores: Object.fromEntries(
          SRD_5_1_CHARACTER_BUILDER_ATTRIBUTE_IDS.map((id, i) => [id, CHARACTER_BUILDER_STANDARD_ARRAY[i]]),
        ) as never,
      },
      idempotencyKey: `draft-${index}`,
    });
    const selected = repo.updateCharacterDraft(OWNER, draft.draft.id, {
      expectedRevision: 0,
      idempotencyKey: `select-${index}`,
      selections: {
        race: definitions.find((entry) => entry.reference.kind === "race")!.reference,
        background: definitions.find((entry) => entry.reference.kind === "background")!.reference,
        class: definitions.find((entry) => entry.reference.definitionId === "srd-5.1:class:fighter")!.reference,
        starterGrant: "kit",
      },
    } as never);
    return repo.finalizeCharacterDraft(OWNER, draft.draft.id, {
      expectedRevision: selected.draft.revision,
      idempotencyKey: `final-${index}`,
    }).receipt.actorId;
  });
  const room = `room-${++sequence}`;
  const db: SkirmishDatabase = new DatabaseDriver(path.join(process.env.VELVET_DATA_DIR!, "velvet.sqlite"));
  open.push(db);
  db.prepare(
    "INSERT INTO sessions(id,character_id,title,state,preset_id,created_at) VALUES(?,?,'Room','active','default',?)",
  ).run(room, personas[0]!.id, AT);
  db.prepare("INSERT INTO session_characters VALUES(?,?,0)").run(room, personas[0]!.id);
  db.prepare("INSERT INTO campaign_sessions VALUES(?,?,?)").run(room, campaign.id, AT);
  const prepared = repo.createEncounter(OWNER, campaign.id, {
    sessionId: room,
    name: "Skirmish",
    combatants: [
      ...actors.map((actorId) => ({ kind: "actor" as const, actorId, team: "allies" as const })),
      ...[
        ...enemies.map((slug) => [slug, "enemies"] as const),
        ...(options.allied ?? []).map((slug) => [slug, "allies"] as const),
      ].map(([slug, team]) => ({
        kind: "enemy" as const,
        template: definitions.find((entry) => entry.reference.definitionId === `srd-5.1:enemy-template:${slug}`)!
          .reference as never,
        team,
      })),
    ],
    idempotencyKey: "prepare",
  });
  const combat = repo.startEncounter(OWNER, prepared.encounter.encounterId, {
    expectedRevision: 1,
    idempotencyKey: "start",
  }).combat;
  const combatId = combat.combatId;
  const rows = () =>
    db.prepare("SELECT * FROM combatant WHERE encounter_id=? ORDER BY combatant_id").all(combatId) as any[];
  const hero = (index: number) => rows().find((row) => row.actor_id === actors[index])!;
  const foes = () => rows().filter((row) => row.combatant_kind === "enemy" && row.team === "enemies");
  // Scenarios are staged by writing hit points directly, which production forbids without a combat event.
  const set = (combatantId: string, hitPoints: number, status = "active") => {
    const guard = db.prepare("SELECT sql FROM sqlite_master WHERE name='combatant_state_guard_v27'").get() as {
      sql: string;
    };
    db.exec("DROP TRIGGER combatant_state_guard_v27");
    db.prepare("UPDATE combatant SET hit_points=?,status=? WHERE combatant_id=?").run(hitPoints, status, combatantId);
    db.exec(guard.sql);
    db.prepare(
      "UPDATE rpg_actor_resources SET current=? WHERE name='health' AND actor_id=(SELECT actor_id FROM combatant WHERE combatant_id=?)",
    ).run(hitPoints, combatantId);
  };
  const state = () => repo.getCombatState(OWNER, combatId)!;
  let step = 0;
  /** Heroes pass and other enemies act until the chosen enemy is up. */
  const reach = (combatantId: string) => {
    for (let guard = 0; guard < 20 && state().currentCombatant !== combatantId; guard += 1) {
      const current = state();
      const acting = rows().find((row) => row.combatant_id === current.currentCombatant)!;
      const command = { expectedRevision: current.revision, idempotencyKey: `step-${++step}` };
      if (acting.combatant_kind === "enemy") repo.executeCombatEnemyTurn(OWNER, combatId, command);
      else
        repo.resolveCombatAction(OWNER, combatId, {
          ...command,
          legalActionId: current.legalActions.some((action) => action.legalActionId === "death-save")
            ? "death-save"
            : "end-turn",
          targetIds: [],
          choices: [] as [],
        });
    }
    expect(state().currentCombatant).toBe(combatantId);
  };
  const act = () =>
    repo.executeCombatEnemyTurn(OWNER, combatId, {
      expectedRevision: state().revision,
      idempotencyKey: `act-${++step}`,
    }).resolution as any;
  const plan = (combatantId: string) =>
    planMonsterTurn(
      db,
      combatId,
      rows().find((row) => row.combatant_id === combatantId)!,
      1,
    );
  const status = () =>
    (db.prepare("SELECT status FROM encounter WHERE encounter_id=?").get(combatId) as { status: string }).status;
  const facts = () => db.prepare("SELECT value_text value FROM world_facts WHERE predicate='surrendered'").all();
  return {
    room,
    repo,
    db,
    campaign,
    combatId,
    actors,
    dice,
    deps,
    /** How many d20s the server has thrown so far. */
    d20s: () => thrown,
    rows,
    hero,
    foes,
    set,
    state,
    reach,
    act,
    plan,
    status,
    facts,
  };
}
