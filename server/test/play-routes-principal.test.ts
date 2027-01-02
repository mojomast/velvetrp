/**
 * Whom each route behind the play screen answers. Every one acts as the person asking: the player of the hero in
 * question, another player at the same table, a signed-in stranger, or the owner.
 */
import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { createSessionCookie } from "../src/http/requestPrincipal.js";
import { sceneImagesHttpRoutes } from "../src/routes/rpg/v1/sceneImages.js";
import { rpgV1Routes } from "../src/routes/rpg/v1/features.js";
import { OWNER_ONLY_RPG_ROUTES } from "../src/routes/rpg/v1/ownerOnlyRoutes.js";
import { closeRepo, createRepository, SRD_5_1_STARTER_CATALOG } from "../src/repo/index.js";
import { LongrunGame, OWNER, execute, query } from "./fixtures/longrunCampaign.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();
const FLAGS = ["CAMPAIGN", "MECHANICS", "COMBAT", "STUDIO"].map((name) => `FEATURE_RPG_${name}`);
beforeEach(() => {
  for (const flag of FLAGS) process.env[flag] = "true";
  process.env.VELVET_SESSION_SECRET = "a-secret-for-this-test-only";
});
afterEach(async () => {
  await settleAutopilotBackground();
  for (const flag of [...FLAGS, "VELVET_SESSION_SECRET", "VELVET_AUTH_MODE"]) delete process.env[flag];
  closeRepo();
});

const PLAYER = "player-orra";
const OTHER = "player-kit";
const STRANGER = "player-of-another-game";
const base = "/api/rpg/v1";
/** Too high for any campaign: a command that gets as far as the revision was allowed, and still changes nothing. */
const late = () => ({ expectedRevision: 999_999, idempotencyKey: randomUUID() });
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

async function table() {
  const game = new LongrunGame();
  await game.start();
  const { campaignId, sessionId, actorId } = game;
  const one = <T = { id: string }>(sql: string, ...values: unknown[]) => query<T>(sql, ...values)[0]!;
  const hero = one<{ id: string; characterId: string; position: number; name: string }>(
    `SELECT actor.id id,hero.id characterId,seat.position position,persona.name name FROM session_characters seat
    JOIN campaign_characters hero ON hero.character_id=seat.character_id AND hero.campaign_id=?
    JOIN characters persona ON persona.id=hero.character_id
    JOIN campaign_actors actor ON actor.campaign_character_id=hero.id WHERE actor.id<>? ORDER BY seat.position LIMIT 1`,
    campaignId,
    actorId,
  );
  const join = (principal: string, campaign: string | null) => {
    execute("INSERT INTO principals(id,display_name,is_local) VALUES(?,?,0)", principal, principal);
    if (campaign)
      execute("INSERT INTO campaign_memberships VALUES(?,?,'player',?)", campaign, principal, new Date().toISOString());
  };
  join(PLAYER, campaignId);
  join(OTHER, campaignId);
  join(STRANGER, null);
  execute("UPDATE campaign_actor_private_state SET controller_principal_id=? WHERE actor_id=?", PLAYER, hero.id);
  const ask = (principal: string, method: Method, url: string, body?: object) =>
    game.app.inject({
      method,
      url: `${base}${url}`,
      headers: {
        ...(principal === OWNER ? {} : { cookie: createSessionCookie(principal).split(";")[0]! }),
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { payload: body } : {}),
    });
  return { game, campaignId, sessionId, actorId, hero, one, ask };
}

/** Answers for the hero's own player, for another player of the same game, for a stranger and for the owner. */
type Answers = [own: boolean, other: boolean, stranger: boolean, owner: boolean];
const MEMBERS: Answers = [true, true, false, true];
const HERO: Answers = [true, false, false, true];
const RUNS_THE_GAME: Answers = [false, false, false, true];
type Row = [Answers, Method, string, object?];

/** Refused means no more than "there is no such thing". Anything short of that must not be a failure either. */
async function check(g: Awaited<ReturnType<typeof table>>, rows: readonly Row[]) {
  const wrong: string[] = [];
  for (const [answers, method, url, body] of rows) {
    const asked = [
      ["stranger", STRANGER, answers[2]],
      ["another player", OTHER, answers[1]],
      ["the hero's player", PLAYER, answers[0]],
      ["the owner", OWNER, answers[3]],
    ] as const;
    for (const [who, principal, allowed] of asked) {
      const { statusCode, body: said } = await g.ask(principal, method, url, body);
      const refused = statusCode === 404 || statusCode === 403;
      if (statusCode >= 500 || statusCode === 400 || refused === allowed)
        wrong.push(`${method} ${url} answers ${who} with ${statusCode} ${said.slice(0, 160)}`);
    }
  }
  expect(wrong).toEqual([]);
}

describe("the routes behind the play screen", () => {
  it("answer each of four people as themselves about the game, its world and one hero", async () => {
    const g = await table();
    const { campaignId, sessionId, hero, one } = g;
    const campaign = `/campaigns/${campaignId}`;
    const room = `${campaign}/rooms/${sessionId}`;
    const actor = `/actors/${hero.id}`;
    const inCampaign = `${campaign}${actor}`;
    const character = `${campaign}/characters/${hero.characterId}`;
    const map = `${room}/tactical-maps/exploration`;
    const images = `${campaign}/scene-images`;
    const first = (table: string, column: string) =>
      one(`SELECT ${column} id FROM ${table} WHERE campaign_id=? LIMIT 1`, campaignId).id;
    const npc = first("campaign_npcs_v28", "npc_id");
    const quest = first("quests", "id");
    const faction = first("campaign_factions_v28", "faction_id");
    const pack = one<{ id: string; version: string }>(
      "SELECT pack_id id,pack_version version FROM campaign_content_packs WHERE campaign_id=? LIMIT 1",
      campaignId,
    );
    const step = {
      actorId: hero.id,
      destination: { x: 1, y: 1 },
      expectedMapRevision: 9999,
      expectedTokenRevision: 9999,
    };
    const power = { packId: "p", packVersion: "1", definitionId: "d", kind: "ability" };
    await check(g, [
      // What the game is, and who is in it.
      [[true, true, false, true], "GET", campaign],
      [MEMBERS, "GET", `${campaign}/rooms`],
      [MEMBERS, "GET", `${campaign}/characters`],
      [MEMBERS, "GET", `${character}/workspace`],
      [MEMBERS, "GET", `${room}/play-bootstrap`],
      [MEMBERS, "GET", `${room}/world-state`],
      [MEMBERS, "GET", `${room}/story-so-far`],
      [MEMBERS, "GET", `${room}/dm`],
      [MEMBERS, "GET", `${campaign}/dm`],
      [MEMBERS, "GET", `${campaign}/dice-rolls`],
      [MEMBERS, "GET", `${campaign}/autonomy`],
      [MEMBERS, "GET", `${campaign}/content`],
      [MEMBERS, "GET", `${campaign}/content-packs/${pack.id}/versions/${pack.version}`],
      [MEMBERS, "GET", `${campaign}/administration`],
      [MEMBERS, "GET", `${campaign}/administration-integrations`],
      [MEMBERS, "GET", `${campaign}/timelines`],
      [MEMBERS, "GET", `${campaign}/checkpoints`],
      [MEMBERS, "GET", `${campaign}/recaps`],
      [MEMBERS, "GET", `${campaign}/encounters`],
      [MEMBERS, "GET", `${campaign}/factions`],
      [MEMBERS, "GET", `${campaign}/npcs`],
      [MEMBERS, "GET", `${campaign}/quests`],
      [MEMBERS, "GET", `${campaign}/world?sessionId=${sessionId}`],
      [MEMBERS, "GET", `${room}/present-cast`],
      [MEMBERS, "GET", `${room}/ready-check`],
      [MEMBERS, "GET", `${room}/seats`],
      [MEMBERS, "GET", `${images}/gallery?sessionId=${sessionId}`],
      // Anyone at the table may stop the game for safety, or ask for the next scene.
      [MEMBERS, "POST", `${campaign}/safety-action-commands`, { action: "pause", confirmed: true, ...late() }],
      [
        MEMBERS,
        "POST",
        `${room}/dm/beat-commands`,
        { intent: "continue", expectedModeRevision: 9999, idempotencyKey: "k" },
      ],
      [MEMBERS, "POST", `/quests/${quest}/commands`, { kind: "abandon", ...late() }],
      // One hero.
      [[true, false, false, false], "POST", `${room}${actor}/typing`],
      [HERO, "GET", `${room}${actor}/table-view`],
      [HERO, "GET", `${room}${actor}/play-sheet`],
      [HERO, "GET", `${actor}/gameplay-sheet`],
      [HERO, "GET", `${actor}/effects`],
      [HERO, "GET", `${actor}/powers`],
      [HERO, "GET", `${inCampaign}/resources`],
      [HERO, "GET", `${inCampaign}/inventory`],
      [HERO, "GET", `${inCampaign}/wallet`],
      [HERO, "GET", `${inCampaign}/attunements`],
      [HERO, "GET", `${character}/sheet`],
      [HERO, "GET", `${character}/progression`],
      [HERO, "GET", `${map}/actors/${hero.id}`],
      [HERO, "POST", `${map}/previews`, step],
      [HERO, "POST", `${map}/move-commands`, { ...step, previewId: "p", idempotencyKey: "k" }],
      [HERO, "POST", `${character}/progression/preview`, { selections: [] }],
      [HERO, "POST", `${character}/xp-commands`, { amount: 1, reason: "r", ...late() }],
      [
        HERO,
        "POST",
        `${character}/progression/apply`,
        { previewRevision: 1, previewToken: "a".repeat(64), selections: [], idempotencyKey: "k" },
      ],
      [HERO, "POST", `${room}/ready-check/commands`, { action: "ready", actorId: hero.id, ...late() }],
      [
        HERO,
        "POST",
        `${actor}/check-commands`,
        { kind: "ability", skillOrAttribute: "strength", difficultyRef: "easy", ...late() },
      ],
      [HERO, "POST", `${actor}/power-commands`, { powerRef: power, targetIds: [], choices: [], ...late() }],
      [
        HERO,
        "POST",
        `${actor}/travel-commands`,
        {
          connectionId: first("campaign_location_connections_v28", "connection_id"),
          partyActorIds: [hero.id],
          ...late(),
        },
      ],
      [HERO, "POST", `${inCampaign}/inventory-commands`, { kind: "unequip", slot: "hand", ...late() }],
      [HERO, "POST", `${inCampaign}/economy-commands`, { type: "purchase_from_shop", quoteId: "q", ...late() }],
      [
        HERO,
        "POST",
        `${inCampaign}/resource-commands`,
        { kind: "change", resourceName: "health", amount: -1, ...late() },
      ],
      [HERO, "POST", `${inCampaign}/rest-commands`, { type: "take_long_rest", ...late() }],
      [HERO, "POST", `${inCampaign}/attunements`, { command: "drop", key: "k" }],
      [HERO, "POST", `${room}${actor}/freeform-faction-commands`, { text: "a guild" }],
      [HERO, "POST", `${room}${actor}/freeform-quest-commands`, { text: "a job" }],
      [HERO, "POST", `${room}${actor}/freeform-rumor-commands`, { text: "a rumour" }],
      [HERO, "POST", `${room}${actor}/freeform-shop-commands`, { merchantNpcId: npc }],
      // Whoever runs the game.
      [RUNS_THE_GAME, "POST", `${room}/ready-check/commands`, { action: "enable", ...late() }],
      [RUNS_THE_GAME, "PUT", `${campaign}/autonomy`, { level: "full", maxBeatsPerTurn: 1, expectedRevision: 9999 }],
      [RUNS_THE_GAME, "GET", `${room}/dm/preparation-readiness`],
      [RUNS_THE_GAME, "GET", `${campaign}/generated-planning`],
      [RUNS_THE_GAME, "POST", `${campaign}/dm/mode-commands`, { mode: "human", ...late() }],
      [
        RUNS_THE_GAME,
        "POST",
        `${campaign}/dm/scene-binding-commands`,
        {
          nodeId: "n",
          evidence: { kind: "encounter", targetId: "t" },
          expectedStoryRevision: 9999,
          idempotencyKey: "k",
        },
      ],
      [RUNS_THE_GAME, "PATCH", `${campaign}/administration`, { status: "paused", ...late() }],
      [RUNS_THE_GAME, "DELETE", `${campaign}/administration`, { confirmationName: "x", ...late() }],
      [
        RUNS_THE_GAME,
        "POST",
        `${campaign}/checkpoints`,
        { timelineId: "t", timelineRevision: 1, label: "l", ...late() },
      ],
      [RUNS_THE_GAME, "POST", `${campaign}/timeline-forks`, { checkpointId: "t", ...late() }],
      [RUNS_THE_GAME, "POST", `${campaign}/checkpoint-restores`, { checkpointId: "t", ...late() }],
      [
        RUNS_THE_GAME,
        "POST",
        `${campaign}/recaps`,
        {
          timelineId: "t",
          throughRevision: 1,
          selectedSessionIds: [],
          visibility: "members",
          text: "x",
          ...late(),
        },
      ],
      [RUNS_THE_GAME, "POST", `${campaign}/vendor-association-commands`, { npcId: npc, shopId: "s", ...late() }],
      [
        RUNS_THE_GAME,
        "POST",
        `${campaign}/buy-policy-commands`,
        { stockId: "x", payoutUnitMinor: 1, shopId: "s", ...late() },
      ],
      [
        RUNS_THE_GAME,
        "POST",
        `${campaign}/ruleset-selection-commands`,
        { rulesetId: "r", version: "1", digest: "a".repeat(64), migrationConfirmed: true, ...late() },
      ],
      [
        RUNS_THE_GAME,
        "POST",
        `${campaign}/session-zero-safety-commands`,
        {
          hardLimits: [],
          veils: [],
          pvpPolicy: "allowed",
          romancePolicy: "allowed",
          lethalityPolicy: "rules-as-written",
          ...late(),
        },
      ],
      [
        RUNS_THE_GAME,
        "PUT",
        `${campaign}/content`,
        { rulesProfileId: "r", contentPacks: [{ packId: "p", packVersion: "1" }], ...late() },
      ],
      [RUNS_THE_GAME, "GET", `/content-packs/${pack.id}/versions/${pack.version}`],
      [RUNS_THE_GAME, "GET", `${campaign}/encounter-setup-candidates`],
      [
        RUNS_THE_GAME,
        "POST",
        `${campaign}/encounters`,
        {
          sessionId,
          name: "n",
          combatants: [{ kind: "actor", actorId: hero.id, team: "allies" }],
          idempotencyKey: "k",
        },
      ],
      [
        RUNS_THE_GAME,
        "POST",
        `${campaign}/factions`,
        {
          name: "n",
          publicState: { description: "" },
          privateState: { gmNotes: "", visibility: "public" },
          ...late(),
        },
      ],
      [
        RUNS_THE_GAME,
        "POST",
        `/factions/${faction}/reputation-commands`,
        { subjectActorId: hero.id, delta: 1, reason: "r", ...late() },
      ],
      [
        RUNS_THE_GAME,
        "POST",
        `/factions/${faction}/relation-commands`,
        { toFactionId: "f", disposition: "neutral", ...late() },
      ],
      [
        RUNS_THE_GAME,
        "POST",
        `/factions/${faction}/actor-membership-commands`,
        { actorId: hero.id, role: "member", ...late() },
      ],
      [
        RUNS_THE_GAME,
        "POST",
        `/factions/${faction}/npc-membership-commands`,
        { npcId: npc, role: "member", ...late() },
      ],
      [
        RUNS_THE_GAME,
        "POST",
        `${campaign}/npcs`,
        {
          personaId: "p",
          publicState: { name: "n" },
          privateState: { goals: "", gmNotes: "", merchantState: null },
          ...late(),
        },
      ],
      [RUNS_THE_GAME, "POST", `${room}/npcs/${npc}/presence-commands`, { mutation: { kind: "remove" }, ...late() }],
      [
        RUNS_THE_GAME,
        "POST",
        `/npcs/${npc}/relationship-commands`,
        { subjectActorId: hero.id, affinityDelta: 1, trustDelta: 0, fearDelta: 0, reason: "r", ...late() },
      ],
      [
        RUNS_THE_GAME,
        "POST",
        `${actor}/placement-commands`,
        { campaignId, locationId: first("campaign_locations_v28", "location_id"), ...late() },
      ],
      [RUNS_THE_GAME, "POST", `${actor}/camp-commands`, { campaignId, ...late() }],
      [RUNS_THE_GAME, "POST", `${room}/participant-commands`, { campaignCharacterId: hero.characterId, ...late() }],
      [RUNS_THE_GAME, "GET", `${images}/settings`],
      [RUNS_THE_GAME, "PUT", `${images}/settings`, { settings: { enabled: true }, ...late() }],
    ]);
    // A list has nothing to refuse: everybody gets their own.
    const games = async (principal: string) =>
      (await g.ask(principal, "GET", "/campaigns")).json().campaigns.map(({ id }: { id: string }) => id);
    expect(await games(STRANGER)).toEqual([]);
    expect(await games(PLAYER)).toEqual([campaignId]);
    expect((await g.ask(PLAYER, "GET", "/content-packs")).json().items ?? []).toEqual([]);
  }, 240_000);

  it("answer each of them as themselves about a shop, a fight, a new hero and what a turn did", async () => {
    const g = await table();
    const { game, campaignId, sessionId, actorId, hero, one, ask } = g;
    const campaign = `/campaigns/${campaignId}`;
    await game.play("I slip the ring into my sleeve", {
      tag: "ring",
      ruling: {
        kind: "automatic",
        summary: "You take it.",
        onSuccess: () => [{ kind: "item.gain", label: "silver ring", quantity: 1 }],
      },
    });
    const act = one("SELECT command_id id FROM turn_attempt_executions WHERE campaign_id=?", campaignId).id;

    // Not everybody here can keep a shop, and who comes first in the table is chance: ask until somebody can.
    const present = query<{ id: string }>(
      "SELECT npc_id id FROM campaign_npc_presence_v43 WHERE campaign_id=? AND state='present' ORDER BY npc_id",
      campaignId,
    );
    const answers = [];
    for (const { id } of present)
      answers.push({
        merchantNpcId: id,
        response: await ask(PLAYER, "POST", `${campaign}/rooms/${sessionId}/actors/${hero.id}/freeform-shop-commands`, {
          merchantNpcId: id,
        }),
      });
    const { merchantNpcId, response: opened } = answers.find(
      ({ response }) => response.json().classification?.candidates !== undefined,
    )!;
    const { shopId } = opened.json().classification.candidates[0];

    const repo = createRepository();
    const persona = repo.createCharacter({
      name: "Wren",
      age: 30,
      archetype: "Scout",
      boundaries: "",
      fictionalConfirmed: true,
    });
    const begun = await ask(PLAYER, "POST", `${campaign}/character-drafts`, {
      personaId: persona.id,
      durability: "durable",
      allocation: {
        method: "standard-array",
        scores: { strength: 15, dexterity: 14, constitution: 13, intelligence: 12, wisdom: 10, charisma: 8 },
      },
      idempotencyKey: "draft",
    });
    expect(begun.statusCode, begun.body).toBe(201);
    const draft = `${campaign}/character-drafts/${begun.json().draft.id}`;
    // Whoever starts a hero is the one who will play it, whatever the request says.
    expect(
      one("SELECT controller_principal_id id FROM character_drafts_v19 WHERE id=?", begun.json().draft.id).id,
    ).toBe(PLAYER);

    repo.applyWorldEffects(OWNER, {
      campaignId,
      sessionId,
      actorId,
      origin: "gm",
      sourceId: "test",
      idempotencyKey: "fight",
      effects: [{ kind: "encounter.start", npcId: merchantNpcId }],
    });
    const encounter = `/encounters/${one("SELECT encounter_id id FROM combatant LIMIT 1").id}`;
    await check(g, [
      [MEMBERS, "GET", `${campaign}/commands/${act}/receipt`],
      [MEMBERS, "GET", `${campaign}/npcs/${merchantNpcId}/shop`],
      [MEMBERS, "GET", `${campaign}/shops/${shopId}`],
      [HERO, "GET", draft],
      [HERO, "PATCH", draft, { selections: { starterGrant: "kit" }, ...late() }],
      [HERO, "POST", `${draft}/reroll`, late()],
      [HERO, "POST", `${draft}/finalize`, late()],
      [RUNS_THE_GAME, "POST", `${encounter}/start-commands`, late()],
      [RUNS_THE_GAME, "POST", `${encounter}/cancel-commands`, late()],
    ]);
    // Nobody but a member may begin a hero here.
    const refused = await ask(STRANGER, "POST", `${campaign}/character-drafts`, {
      personaId: persona.id,
      durability: "durable",
      allocation: {
        method: "standard-array",
        scores: { strength: 15, dexterity: 14, constitution: 13, intelligence: 12, wisdom: 10, charisma: 8 },
      },
      idempotencyKey: "draft",
    });
    expect(refused.statusCode).toBe(404);
  }, 240_000);
});

describe("routes whose subject is rare", () => {
  it("hand the repository whoever is asking, which then decides", async () => {
    const asked: string[] = [];
    // Refuses everything, after noting who asked for what.
    const repository = new Proxy(
      {},
      {
        get: (_target, name) =>
          name === "then" || typeof name === "symbol"
            ? undefined
            : (...args: unknown[]) => {
                if (name === "close") return;
                asked.push(`${String(name)}:${String(args[0])}`);
                throw new Error("refused");
              },
      },
    );
    const app = buildApp({ campaignRepositoryFactory: () => repository as never });
    const spell = { packId: "p", packVersion: "1", definitionId: "d", kind: "spell" };
    const usable = { packId: "p", packVersion: "1", definitionId: "d", kind: "item" };
    const room = "/campaigns/c/rooms/s";
    const rows: [string, Method, string, object?][] = [
      ["getCampaignCharacterCreationOptions", "GET", "/campaigns/c/characters/creation-options"],
      ["getCampaignStartupRead", "POST", `${room}/startup-commands`, {}],
      ["getDmRun", "GET", `${room}/dm/runs/r`],
      ["getDmProposal", "GET", `${room}/dm/runs/r/proposal`],
      ["decideDmBeat", "POST", `${room}/dm/runs/r/decision-commands`, { decision: "approved", ...late() }],
      ["getDmRun", "POST", `${room}/dm/runs/r/resume-commands`, {}],
      ["listCampaignTimelineHistory", "GET", "/campaigns/c/events?timelineId=t&afterRevision=0&limit=10"],
      [
        "requestVendorSaleQuote",
        "POST",
        "/campaigns/c/actors/a/vendor-sale-quotes",
        { entryId: "e", quantity: 1, idempotencyKey: "k" },
      ],
      [
        "castSpell",
        "POST",
        "/actors/a/spell-commands",
        {
          powerRef: spell,
          targetIds: [],
          choices: [],
          slotLevel: 1,
          components: { verbal: true, somatic: true, material: true },
          ...late(),
        },
      ],
      ["mutateActorEffect", "POST", "/actors/a/effect-commands", { kind: "remove", effectId: "e", ...late() }],
      ["getUseConsumableLegalActions", "GET", "/combats/f/consumable-actions"],
      ["getUseConsumableCommandResultByKey", "GET", "/combats/f/consumable-actions/results/k"],
      [
        "getUseConsumableCommandResultByKey",
        "POST",
        "/combats/f/consumable-actions/commands",
        {
          legalActionId: "l",
          inventoryEntryId: "e",
          item: usable,
          quantity: 1,
          targetCombatantId: "t",
          targetActorBacked: true,
          expectedCombatRevision: 1,
          expectedActingM15Revision: 1,
          expectedTargetM15Revision: 1,
          idempotencyKey: "k",
        },
      ],
      ["getCombatPowerLegalActions", "GET", "/combats/f/power-actions"],
      ["getCombatPowerResultByKey", "GET", "/combats/f/power-actions/results/k"],
      [
        "getCombatPowerResultByKey",
        "POST",
        "/combats/f/power-actions/commands",
        {
          legalActionId: "l",
          expectedCombatRevision: 1,
          expectedSourceM15Revision: 1,
          expectedSourceM16Revision: 1,
          expectedTargetM15Revision: null,
          expectedTargetM16Revision: null,
          idempotencyKey: "k",
        },
      ],
      [
        "resolveFactionReaction",
        "POST",
        "/factions/f/reaction-commands",
        { subjectActorId: "a", delta: 1, reason: "r", sourceCommandId: "c", ...late() },
      ],
      [
        "createCampaignQuest",
        "POST",
        "/campaigns/c/quests",
        {
          quest: {
            questId: "q",
            storylineId: "s",
            title: "t",
            description: null,
            visibility: "public",
            objectives: [
              {
                objectiveId: "o",
                description: "d",
                targetProgress: 1,
                dependencyObjectiveIds: [],
                visibility: "public",
              },
            ],
            rewards: [],
            journalText: "j",
          },
          ...late(),
        },
      ],
      ["publishContentCatalog", "POST", "/content-packs", SRD_5_1_STARTER_CATALOG],
      [
        "generateTacticalMapForSession",
        "POST",
        `${room}/tactical-maps`,
        {
          mode: "exploration",
          encounterId: null,
          kind: "cave",
          seed: "s",
          width: 20,
          height: 20,
          tokens: [],
          idempotencyKey: "k",
        },
      ],
      ["inspectCampaignContext", "GET", `${room}/context-inspection/adventure-planning/d`],
      [
        "resolveCampaignContextInspectionDispatchReferences",
        "GET",
        `${room}/context-inspection/references/adventure-turn/t`,
      ],
    ];
    const wrong: string[] = [];
    try {
      for (const [method, verb, url, body] of rows)
        for (const principal of [PLAYER, STRANGER, OWNER]) {
          asked.length = 0;
          const { body: said } = await app.inject({
            method: verb,
            url: `${base}${url}`,
            headers: principal === OWNER ? {} : { cookie: createSessionCookie(principal).split(";")[0]! },
            ...(body ? { payload: body } : {}),
          });
          if (!asked.includes(`${method}:${principal}`) || asked.some((call) => !call.endsWith(`:${principal}`)))
            wrong.push(`${verb} ${url} as ${principal} asked ${asked.join() || said.slice(0, 200)}`);
        }
      expect(wrong).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it("and the picture service likewise", async () => {
    const asked: string[] = [];
    const service = new Proxy(
      {},
      {
        get:
          (_target, name) =>
          (...args: unknown[]) => {
            asked.push(`${String(name)}:${String(args[0])}`);
            throw new Error("refused");
          },
      },
    );
    const app = Fastify({ logger: false });
    await app.register(sceneImagesHttpRoutes, {
      serviceAccessor: () => service as never,
      installationEnabled: () => true,
      resolveScene: () => null,
    });
    const images = "/campaigns/c/scene-images";
    const rows: [Method, string, object?][] = [
      ["POST", `${images}/generate`, { sessionId: "s", sceneKey: "k", idempotencyKey: "k" }],
      ["POST", `${images}/select`, { sessionId: "s", sceneKey: "k", assetId: "a", ...late() }],
      ["GET", `${images}/jobs/j`],
      ["GET", `${images}/assets/a`],
      ["GET", `${images}/assets/a?sessionId=s`],
    ];
    for (const [method, url, payload] of rows)
      for (const principal of [PLAYER, STRANGER, OWNER]) {
        asked.length = 0;
        const headers = principal === OWNER ? {} : { cookie: createSessionCookie(principal).split(";")[0]! };
        await app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
        expect(asked, `${method} ${url}`).toEqual([expect.stringMatching(new RegExp(`:${principal}$`, "u"))]);
      }
    await app.close();
  });
});

/** These read the request before they ask who sent it. */
const ASKS_LATER = [
  "DELETE /campaigns/:campaignId/rooms/:sessionId",
  "GET /adventure-turns/reconcile-initial",
  "GET /adventure-turns/transcript",
  "GET /combats/:combatId/log",
  "POST /adventure-turns/:turnId/confirm",
  "POST /adventure-turns/stream",
  "POST /combats/:combatId/action-commands",
  "POST /combats/:combatId/end-commands",
  "POST /combats/:combatId/enemy-turn-commands",
  "POST /combats/:combatId/handoff-commands",
  "POST /combats/:combatId/rewards/:rewardBundleId/claim-commands",
  "POST /combats/:combatId/skip-turn-commands",
  "POST /invites/redeem",
];
/** Tools for making a world, which the play screen does not use. They answer only the owner; do not add to them. */
const ACTS_FOR_THE_OWNER = [
  "GET /campaign-content-drafts/:draftId",
  "GET /campaigns/:campaignId/export",
  "GET /campaigns/:campaignId/generated-foundation",
  "GET /campaigns/:campaignId/npcs/:npcId/companion-administration",
  "GET /campaigns/:campaignId/published-materials",
  "GET /campaigns/:campaignId/rooms/:sessionId/activation-readiness",
  "GET /campaigns/:campaignId/starting-location",
  "GET /campaigns/:campaignId/story",
  "GET /generation-drafts/:draftId",
  "PATCH /campaigns/:campaignId",
  "POST /campaign-content-drafts",
  "POST /campaign-content-drafts/:draftId/apply",
  "POST /campaign-content-drafts/reconcile",
  "POST /campaign-imports",
  "POST /campaign-imports/:importId/apply",
  "POST /campaigns",
  "POST /campaigns/:campaignId/characters",
  "POST /campaigns/:campaignId/encounter-plans",
  "POST /campaigns/:campaignId/encounter-reward-previews",
  "POST /campaigns/:campaignId/material-publications",
  "POST /campaigns/:campaignId/npc-selections",
  "POST /campaigns/:campaignId/npcs/:npcId/companion-administration/commands",
  "POST /campaigns/:campaignId/region-packs",
  "POST /campaigns/:campaignId/rooms/:sessionId/activation-commands",
  "POST /campaigns/:campaignId/rooms/:sessionId/actors/:actorId/freeform-encounter-commands",
  "POST /campaigns/:campaignId/rooms/:sessionId/actors/:actorId/freeform-lore-commands",
  "POST /campaigns/:campaignId/rooms/:sessionId/actors/:actorId/freeform-npc-commands",
  "POST /campaigns/:campaignId/rooms/:sessionId/actors/:actorId/freeform-travel-commands",
  "POST /campaigns/:campaignId/starting-location-commands",
  "POST /campaigns/:campaignId/storylines",
  "POST /generation-drafts",
  "POST /generation-drafts/:draftId/apply",
  "POST /quick-adventures",
  "POST /storylines/:storylineId/commands",
  "PUT /campaigns/:campaignId/mechanics-starter-setup",
  "PUT /campaigns/:campaignId/rooms",
  "PUT /campaigns/:campaignId/starter-setup",
];

describe("a server that asks everybody to sign in", () => {
  it("answers nobody unknown, not even on the routes that act for the owner", async () => {
    process.env.VELVET_AUTH_MODE = "remote";
    const routes: [string, string][] = [];
    const app = Fastify({ logger: false });
    app.addHook("onRoute", ({ method, url }) => {
      for (const verb of [method].flat()) if (verb !== "HEAD") routes.push([verb, url]);
    });
    await app.register(rpgV1Routes, {
      prefix: base,
      campaignRepositoryFactory: () => createRepository(),
      diceCommandIds: { nextId: () => randomUUID() },
    });
    const answered: string[] = [];
    for (const [method, url] of routes) {
      const { statusCode } = await app.inject({
        method: method as Method,
        url: url.replace(/:\w+/gu, "x"),
        ...(method === "GET" ? {} : { payload: {} }),
      });
      if (statusCode !== 401) answered.push(`${method} ${url.slice(base.length)}`);
    }
    await app.close();
    // The tools for making a world are the owner's alone, so they too answer nobody unknown.
    expect(answered.sort()).toEqual([...ASKS_LATER, "GET /features"].sort());
    expect([...OWNER_ONLY_RPG_ROUTES].sort()).toEqual([...ACTS_FOR_THE_OWNER].sort());
  });
});
