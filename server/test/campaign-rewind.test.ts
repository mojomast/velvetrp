/**
 * Campaign rewind: play a Quick Adventure past a checkpoint so that every captured domain changes,
 * rewind, and compare the world with what it was. State is read straight from the database, not
 * through the codecs under test.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { LongrunGame, OWNER, execute, query, tableCounts, type RulingSpec } from "./fixtures/longrunCampaign.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();

beforeEach(() => {
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) process.env[`FEATURE_RPG_${flag}`] = "true";
});
afterEach(async () => {
  await settleAutopilotBackground();
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) delete process.env[`FEATURE_RPG_${flag}`];
  closeRepo();
});

const automatic = (summary: string, onSuccess?: RulingSpec["onSuccess"]): RulingSpec => ({
  kind: "automatic",
  summary,
  ...(onSuccess ? { onSuccess } : {}),
});

/** Every domain a rewind promises to restore, without revisions, timestamps or provenance. */
function world(campaignId: string) {
  const rows = (sql: string) => query(sql, campaignId);
  return {
    actorPlaces: rows(
      "SELECT actor_id,session_id,location_id FROM campaign_actor_locations_v28 WHERE campaign_id=? ORDER BY 1,2",
    ),
    presence: rows(
      "SELECT session_id,npc_id,location_id FROM campaign_npc_presence_v43 WHERE campaign_id=? AND state='present' ORDER BY 1,2",
    ),
    status: rows(
      "SELECT entity_kind,entity_id,status FROM world_entity_status WHERE campaign_id=? AND status NOT IN ('alive','intact','open') ORDER BY 1,2",
    ),
    facts: rows(
      "SELECT subject_kind,subject_id,predicate,value_text,visibility FROM world_facts WHERE campaign_id=? AND superseded_at IS NULL ORDER BY 1,2,3",
    ),
    clocks: rows("SELECT name,filled,status FROM world_clocks WHERE campaign_id=? AND status<>'cancelled' ORDER BY 1"),
    scheduled: rows(
      "SELECT summary,status,due_minutes FROM world_scheduled_events WHERE campaign_id=? AND status<>'cancelled' ORDER BY 1",
    ),
    time: rows(
      "SELECT session_id,elapsed_minutes FROM world_expeditions_v60 WHERE campaign_id=? AND elapsed_minutes>0 ORDER BY 1",
    ),
    npcAttitude: rows(
      "SELECT npc_id,actor_id,affinity,trust,fear FROM campaign_npc_relationships_v32 WHERE campaign_id=? ORDER BY 1,2",
    ),
    routes: rows(
      "SELECT connection_id,route_state FROM campaign_location_connections_v28 WHERE campaign_id=? ORDER BY 1",
    ),
    resources: rows("SELECT actor_id,name,current,max FROM rpg_actor_resources WHERE campaign_id=? ORDER BY 1,2"),
    attributes: rows(
      "SELECT sheet_id,attribute_id,value FROM rpg_character_attributes WHERE campaign_id=? ORDER BY 1,2",
    ),
    inventory: rows(
      "SELECT entry_id,actor_id,quantity,equipped,slot_key FROM rpg_inventory_entries_v25 WHERE campaign_id=? ORDER BY 1",
    ),
    wallets: rows("SELECT actor_id,currency_code,balance_minor FROM rpg_wallets_v25 WHERE campaign_id=? ORDER BY 1,2"),
    stock: rows("SELECT stock_id,available_quantity FROM rpg_shop_stock_v25 WHERE campaign_id=? ORDER BY 1"),
    quests: rows("SELECT id,status FROM quests WHERE campaign_id=? AND status<>'failed' ORDER BY 1"),
    objectives: rows(
      "SELECT quest_id,objective_id,progress FROM quest_objective_progress_v33 WHERE campaign_id=? ORDER BY 1,2",
    ),
    story: rows("SELECT storyline_id,node_id,status FROM story_node_state_v34 WHERE campaign_id=? ORDER BY 1,2"),
    progression: rows(
      "SELECT campaign_character_id,level,total_xp,milestone_count FROM character_progression_v23 WHERE campaign_id=? ORDER BY 1",
    ),
  };
}

const revisionOf = (table: string, campaignId: string, actorId?: string) =>
  query<{ revision: number }>(
    `SELECT revision FROM ${table} WHERE campaign_id=?${actorId ? " AND actor_id=?" : ""}`,
    ...(actorId ? [campaignId, actorId] : [campaignId]),
  )[0]?.revision ?? 0;

const checkpointsUrl = (game: LongrunGame) => `/api/rpg/v1/campaigns/${game.campaignId}/checkpoints`;
const restoreUrl = (game: LongrunGame) => `/api/rpg/v1/campaigns/${game.campaignId}/checkpoint-restores`;

async function checkpoint(game: LongrunGame, label: string): Promise<string> {
  const timeline = query<{ id: string; revision: number }>(
    `SELECT timeline.id,timeline.revision FROM campaigns campaign JOIN campaign_timelines timeline
      ON timeline.id=campaign.active_timeline_id WHERE campaign.id=?`,
    game.campaignId,
  )[0]!;
  const response = await game.http("POST", checkpointsUrl(game), {
    timelineId: timeline.id,
    timelineRevision: timeline.revision,
    label,
    expectedRevision: game.revision(),
    idempotencyKey: `cp-${randomUUID()}`,
  });
  expect(response.statusCode, response.body).toBe(201);
  return response.json().checkpoint.id;
}

/** Setup: brings three NPCs to the hero, because a player's turn can only act on those in the scene. */
function gatherNpcs(game: LongrunGame): void {
  const place = query<{ id: string }>(
    "SELECT location_id id FROM campaign_actor_locations_v28 WHERE actor_id=?",
    game.actorId,
  )[0]!.id;
  const repository = createRepository();
  for (const npc of query<{ id: string }>(
    `SELECT npc_id id FROM campaign_npc_presence_v43 WHERE campaign_id=? AND state='present' AND location_id<>?
    ORDER BY 1 LIMIT 3`,
    game.campaignId,
    place,
  ))
    repository.mutateNpcPresence(OWNER, {
      campaignId: game.campaignId,
      sessionId: game.sessionId,
      npcId: npc.id,
      expectedRevision: revisionOf("npc_presence_session_revisions_v43", game.campaignId),
      idempotencyKey: `gather-${randomUUID()}`,
      mutation: { kind: "move", locationId: place },
    });
}

/** Plays and commands that change every domain the rewind covers. */
async function playForward(game: LongrunGame) {
  const { campaignId, actorId } = game;
  const repository = createRepository();
  // Spend money first: after what follows, a shopkeeper may refuse to deal with the hero.
  const stock = query<any>(
    "SELECT * FROM rpg_shop_stock_v25 WHERE campaign_id=? AND available_quantity>1 AND unit_price_minor>0 ORDER BY unit_price_minor",
    campaignId,
  )[0]!;
  const quote = repository.mutateEconomyForActor(OWNER, campaignId, actorId, {
    kind: "request_purchase_quote",
    shopId: stock.shop_id,
    item: {
      kind: "item",
      packId: stock.item_pack_id,
      packVersion: stock.item_pack_version,
      definitionId: stock.item_definition_id,
    },
    // One may be dropped again below, and the pack still has to end up different.
    quantity: 2,
    expectedRevision: revisionOf("rpg_m15_mutation_revisions_v25", campaignId, actorId),
    idempotencyKey: `quote-${randomUUID()}`,
  });
  repository.mutateEconomyForActor(OWNER, campaignId, actorId, {
    kind: "purchase_from_shop",
    quoteId: (quote as unknown as { quote: { quoteId: string } }).quote.quoteId,
    expectedRevision: revisionOf("rpg_m15_mutation_revisions_v25", campaignId, actorId),
    idempotencyKey: `buy-${randomUUID()}`,
  });
  let victim = "";
  let burned = "";
  await game.play("I strike down the nearest stranger and set fire to the next district.", {
    tag: "kill",
    ruling: automatic("It is done.", (scene) => {
      const [first, second, third] = scene.presentNpcs.map((npc) => npc.id);
      victim = first!;
      burned = scene.reachableLocations[0]!.id;
      return [
        { kind: "entity.status", entityKind: "npc", entityId: victim, status: "dead" },
        { kind: "entity.status", entityKind: "location", entityId: burned, status: "destroyed" },
        {
          kind: "fact.set",
          subjectKind: "location",
          subjectId: burned,
          predicate: "burned-by",
          value: "The hero burned the zanzibar granary",
          visibility: "public",
          significance: "major",
        },
        { kind: "npc.attitude", npcId: second!, actorId, affinity: -15, trust: -10, fear: 12 },
        { kind: "time.advance", minutes: 600 },
        { kind: "npc.move", npcId: third!, locationId: null },
      ];
    }),
  });
  await game.play("I drop something, pick up a trinket and start a countdown.", {
    tag: "items",
    ruling: automatic("Done.", (scene) => [
      { kind: "item.take", itemId: scene.actor.items[0]!.id, quantity: 1 },
      { kind: "item.gain", label: "Scorched trinket", quantity: 2 },
      {
        kind: "clock.create",
        name: "The watch closes in",
        segments: 4,
        visibility: "public",
        minutesPerSegment: null,
        onCompleteText: "The watch arrives.",
      },
      {
        kind: "event.schedule",
        afterMinutes: 5000,
        summary: "A reckoning",
        visibility: "public",
        effects: [],
      },
      { kind: "goal.set", title: "Rule the ashes", steps: ["Find a throne", "Sit on it"] },
    ]),
  });

  // Earn experience, advance a quest and walk away.
  const character = query<{ id: string; revision: number }>(
    `SELECT campaign_character_id id,revision FROM character_progression_v23 WHERE campaign_id=? ORDER BY 1`,
    campaignId,
  )[0]!;
  repository.grantCharacterXp(OWNER, character.id, {
    amount: 5000,
    reason: "a great deed",
    expectedRevision: character.revision,
    idempotencyKey: `xp-${randomUUID()}`,
  });
  const objectives = query<{ id: string; quest: string }>(
    `SELECT objective_id id,quest_id quest FROM quest_objective_progress_v33 WHERE campaign_id=? ORDER BY 2,1`,
    campaignId,
  );
  const command = (quest: string, body: Record<string, unknown>) =>
    game.http("POST", `/api/rpg/v1/quests/${quest}/commands`, {
      ...body,
      expectedRevision: revisionOf("quest_domain_revisions_v33", campaignId),
      idempotencyKey: `quest-${randomUUID()}`,
    });
  // Accept what is offered, then advance the first objective whose dependencies are met.
  let advanced = false;
  for (const objective of objectives) {
    await command(objective.quest, { kind: "accept" });
    const response = await command(objective.quest, { kind: "advance-objective", objectiveId: objective.id });
    if (response.statusCode < 300) {
      advanced = true;
      break;
    }
  }
  expect(advanced).toBe(true);
  const destination = query<{ id: string }>(
    `SELECT location_id id FROM campaign_locations_v28 WHERE campaign_id=? AND location_id NOT IN
    (SELECT location_id FROM campaign_actor_locations_v28 WHERE actor_id=?) AND location_id<>? ORDER BY 1`,
    campaignId,
    actorId,
    burned,
  )[0]!;
  repository.setActorLocation(OWNER, game.sessionId, {
    type: "set_actor_location",
    campaignId,
    actorId,
    locationId: destination.id,
    expectedRevision: revisionOf("world_mutation_revisions_v28", campaignId),
    idempotencyKey: `move-${randomUUID()}`,
  });
  execute("UPDATE rpg_actor_resources SET current=1 WHERE actor_id=? AND name='health'", actorId);
  return { victim, burned };
}

async function expectReadable(game: LongrunGame): Promise<void> {
  const { campaignId, actorId, sessionId } = game;
  const campaign = `/api/rpg/v1/campaigns/${campaignId}`;
  const character = query<{ id: string }>(
    "SELECT campaign_character_id id FROM character_progression_v23 WHERE campaign_id=? ORDER BY 1",
    campaignId,
  )[0]!.id;
  for (const url of [
    `${campaign}/quests`,
    `${campaign}/story`,
    `${campaign}/world`,
    `${campaign}/npcs`,
    `${campaign}/factions`,
    `${campaign}/rooms/${sessionId}/world-state`,
    `${campaign}/actors/${actorId}/inventory`,
    `${campaign}/actors/${actorId}/wallet`,
    `${campaign}/actors/${actorId}/resources`,
    `${campaign}/characters/${character}/progression`,
    `${campaign}/characters/${character}/sheet`,
    `/api/rpg/v1/actors/${actorId}/gameplay-sheet`,
    `/api/rpg/v1/actors/${actorId}/effects`,
    `${campaign}/events?timelineId=${
      query<{ id: string }>("SELECT active_timeline_id id FROM campaigns WHERE id=?", campaignId)[0]!.id
    }&afterRevision=0&limit=100`,
    `${campaign}/timelines`,
    `${campaign}/checkpoints`,
    `${campaign}/export?includeMessages=true`,
  ]) {
    const response = await game.http("GET", url);
    expect(response.statusCode, `${url} ${response.body}`).toBeLessThan(300);
  }
}

describe("campaign rewind", () => {
  it("puts the whole world back, keeps playing, and can rewind again", async () => {
    const game = new LongrunGame();
    await game.start();
    const { campaignId, actorId } = game;
    gatherNpcs(game);
    await game.play("I look around.", { tag: "look", ruling: automatic("You look around.") });
    const saved = await checkpoint(game, "Before the trouble");
    const then = world(campaignId);

    const { victim } = await playForward(game);
    const remembered = createRepository().getCampaignRecall(OWNER, {
      campaignId,
      sessionId: game.sessionId,
      audience: { kind: "player", actorId },
      query: "strike down stranger fire zanzibar granary",
      purpose: "adventure-planning",
    });
    expect(JSON.stringify(remembered!.hits)).toContain("strike down");
    const after = world(campaignId);
    for (const domain of [
      "actorPlaces",
      "presence",
      "status",
      "facts",
      "clocks",
      "scheduled",
      "time",
      "npcAttitude",
      "resources",
      "inventory",
      "wallets",
      "stock",
      "objectives",
      "progression",
    ] as const)
      expect(after[domain], `${domain} did not change while playing`).not.toEqual(then[domain]);

    const revisions = () => ({
      campaign: game.revision(),
      world: revisionOf("world_mutation_revisions_v28", campaignId),
      inventory: revisionOf("rpg_m15_mutation_revisions_v25", campaignId, actorId),
      quest: revisionOf("quest_domain_revisions_v33", campaignId),
    });
    const before = revisions();
    const ledgers = () =>
      query<{ n: number }>(
        `SELECT (SELECT count(*) FROM rpg_currency_ledger_v25)+(SELECT count(*) FROM world_facts)+
        (SELECT count(*) FROM world_effect_commands)+(SELECT count(*) FROM adventure_turns) n`,
      )[0]!.n;
    const ledgerRows = ledgers();

    const request = { checkpointId: saved, expectedRevision: game.revision(), idempotencyKey: "rewind-once" };
    const restored = await game.http("POST", restoreUrl(game), request);
    expect(restored.statusCode, restored.body).toBe(201);
    expect(restored.json().restored.length).toBeGreaterThan(0);
    expect(restored.json().notRestored.join(" ")).toContain("transcript");

    expect(world(campaignId)).toEqual(then);
    // An aim taken on since then is no longer pursued.
    expect(query("SELECT status FROM quests WHERE title='Rule the ashes'")).toEqual([{ status: "failed" }]);
    expect(then.presence.some((row) => row.npc_id === victim)).toBe(true);
    expect(query("SELECT 1 FROM world_facts WHERE value_text LIKE '%zanzibar%' AND superseded_at IS NULL")).toEqual([]);
    for (const [name, value] of Object.entries(revisions()))
      expect(value, `${name} revision`).toBeGreaterThan(before[name as keyof typeof before]);
    expect(ledgers()).toBeGreaterThan(ledgerRows);
    const active = () =>
      query<{ id: string }>("SELECT active_timeline_id id FROM campaigns WHERE id=?", campaignId)[0]!.id;
    expect(active()).toBe(restored.json().timeline.id);

    // Every read of the rewound campaign still passes its own integrity checks.
    await expectReadable(game);

    // Recall and history no longer see the abandoned timeline.
    const repository = createRepository();
    const recalled = repository.getCampaignRecall(OWNER, {
      campaignId,
      sessionId: game.sessionId,
      audience: { kind: "player", actorId },
      query: "strike down stranger fire zanzibar granary",
      purpose: "adventure-planning",
    });
    expect(recalled).not.toBeNull();
    expect(JSON.stringify(recalled!.hits)).not.toMatch(/zanzibar|strike down/);

    // An exact replay writes nothing.
    const counts = tableCounts();
    const replay = await game.http("POST", restoreUrl(game), request);
    expect(replay.statusCode, replay.body).toBe(201);
    expect(replay.json()).toEqual(restored.json());
    expect(tableCounts()).toEqual(counts);

    // Play continues normally, the next prompts know nothing of the abandoned events.
    const openings = () => query("SELECT 1 FROM dm_runs WHERE intent='open'").length;
    const openedBefore = openings();
    const next = await game.play("I greet the stranger.", {
      tag: "greet",
      ruling: automatic("A warm greeting.", (scene) => [
        { kind: "npc.attitude", npcId: scene.presentNpcs[0]!.id, actorId, affinity: 5, trust: 0, fear: 0 },
        { kind: "time.advance", minutes: 30 },
      ]),
    });
    expect(next.status).toBe(200);
    expect(next.outcome).toBe("done");
    expect(openings()).toBe(openedBefore);
    const prompts = game.providerRecords.filter((record) => record.turn === next.index);
    expect(prompts.length).toBeGreaterThan(0);
    expect(prompts.map((record) => record.text).join("")).not.toContain("zanzibar");

    // And the same checkpoint can be restored a second time, after more damage.
    await playForward(game);
    const again = await game.http("POST", restoreUrl(game), {
      checkpointId: saved,
      expectedRevision: game.revision(),
      idempotencyKey: "rewind-twice",
    });
    expect(again.statusCode, again.body).toBe(201);
    expect(world(campaignId)).toEqual(then);
    const last = await game.play("I look around once more.", { tag: "look", ruling: automatic("All is calm.") });
    expect(last.outcome).toBe("done");
  }, 240_000);
});

describe("campaign rewind safeguards", () => {
  it("checkpoints on its own, ends the fight, refuses unsafe requests and rolls back a failed restore", async () => {
    const game = new LongrunGame();
    await game.start();
    const { campaignId, actorId } = game;
    const repository = createRepository();
    const listed = async () =>
      (await game.http("GET", checkpointsUrl(game))).json().checkpoints as { id: string; label: string }[];
    gatherNpcs(game);
    for (let turn = 1; turn <= 10; turn += 1) {
      expect((await listed()).length).toBe(0);
      await game.play(`I wait, ${turn}.`, { tag: "wait", ruling: automatic("Time passes.") });
    }
    expect((await listed()).map((row) => row.label)).toEqual([expect.stringMatching(/^After 10 turns at .+/)]);
    const then = world(campaignId);

    // The second hero belongs to someone else, so autopilot cannot win the fight with it before we look.
    execute("INSERT INTO principals(id,display_name,is_local) VALUES('player-one','Player',0)");
    execute(
      "INSERT INTO campaign_memberships(campaign_id,principal_id,role,created_at) VALUES(?,'player-one','player',?)",
      campaignId,
      new Date().toISOString(),
    );
    execute(
      "UPDATE campaign_actor_private_state SET controller_principal_id='player-one' WHERE campaign_id=? AND actor_id<>?",
      campaignId,
      actorId,
    );
    await game.play("I pick a fight.", {
      tag: "fight",
      ruling: automatic("Steel is drawn.", (scene) => [{ kind: "encounter.start", npcId: scene.presentNpcs[0]!.id }]),
    });
    const open = () => query("SELECT 1 FROM encounter WHERE campaign_id=? AND status='active'", campaignId).length;
    expect(open()).toBe(1);
    const fight = (await listed()).find((row) => row.label.startsWith("Before a fight at "));
    expect(fight).toBeDefined();
    execute("UPDATE rpg_wallets_v25 SET balance_minor=balance_minor+7 WHERE campaign_id=?", campaignId);

    const request = () => ({
      checkpointId: fight!.id,
      expectedRevision: game.revision(),
      idempotencyKey: `rewind-${randomUUID()}`,
    });
    expect(() => repository.restoreCampaignCheckpoint("player-one", campaignId, request())).toThrow();
    expect(() =>
      repository.restoreCampaignCheckpoint(OWNER, campaignId, { ...request(), expectedRevision: 9999 }),
    ).toThrow();

    // A restore that fails on a late domain leaves nothing behind, not even the ended fight.
    execute(`CREATE TRIGGER test_refuse_rewind BEFORE INSERT ON rpg_currency_ledger_v25
      WHEN NEW.reference_type='campaign-rewind' BEGIN SELECT RAISE(ABORT,'injected failure'); END`);
    const counts = tableCounts();
    const before = world(campaignId);
    expect(() => repository.restoreCampaignCheckpoint(OWNER, campaignId, request())).toThrow(/injected failure/);
    expect(tableCounts()).toEqual(counts);
    expect(world(campaignId)).toEqual(before);
    expect(open()).toBe(1);
    execute("DROP TRIGGER test_refuse_rewind");

    // A game master who does not own the campaign may rewind it.
    execute("UPDATE campaign_memberships SET role='gm' WHERE principal_id='player-one'");
    repository.restoreCampaignCheckpoint("player-one", campaignId, request());
    expect(open()).toBe(0);
    expect(world(campaignId)).toEqual(then);
    // The turn that was still in play when the fight checkpoint was taken is abandoned with the fight.
    const told = await game.http(
      "GET",
      `/api/rpg/v1/adventure-turns/transcript?campaignId=${campaignId}&sessionId=${game.sessionId}`,
    );
    expect(told.body).toContain("I wait, 10.");
    expect(told.body).not.toContain("I pick a fight.");
    const calm = await game.play("I breathe out.", { tag: "calm", ruling: automatic("Quiet returns.") });
    expect(calm.outcome).toBe("done");

    // Only the newest twenty automatic checkpoints stay listed and restorable.
    const ids: string[] = [];
    for (let index = 0; index < 25; index += 1)
      ids.push(
        repository.createAutomaticCheckpoint({
          campaignId,
          sessionId: game.sessionId,
          actorId,
          reason: "fight",
          key: `cap-${index}`,
        })!,
      );
    expect(
      repository.createAutomaticCheckpoint({ campaignId, sessionId: game.sessionId, reason: "fight", key: "cap-0" }),
    ).toBeNull();
    expect((await listed()).map((row) => row.id).sort()).toEqual(ids.slice(5).sort());
    expect(() =>
      repository.restoreCampaignCheckpoint(OWNER, campaignId, { ...request(), checkpointId: ids[0]! }),
    ).toThrow(/no longer kept/);
  }, 240_000);
});
