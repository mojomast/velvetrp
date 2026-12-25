/**
 * Long-run autonomy: one Quick Adventure campaign played for 60+ varied turns over HTTP, with no
 * GM-only command and a scripted provider that answers every call from its turn's spec.
 *
 * Setup uses direct database writes for three fixture values only, each documented where it is
 * made: the hero's health is raised so the fight can always be finished; the second hero is held
 * at 0 HP so it stays out of the scene encounter (the known open issue with a second hero in a
 * fight); and the fight target is the weakest present NPC by the server's own combat profile, so
 * a short fight is likely. Dice are not seeded because buildApp exposes no RNG seam, so the fight
 * loop is tolerant. The world is generated per run, so routes are found by search, not fixed.
 *
 * Set LONGRUN_COUNTERS to a file path to write the run's counters there as JSON.
 */
import { writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import {
  LongrunGame,
  OWNER,
  npcMaxHitPoints,
  PLANNING_PROMPT,
  execute,
  query,
  sceneOf,
  tableCounts,
  type RulingSpec,
  type SceneSnapshot,
  type Turn,
  type TurnSpec,
} from "./fixtures/longrunCampaign.js";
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

/** Routes that only the game master may drive. None may appear in this test's HTTP log. */
const GM_ONLY_ROUTE =
  /\/dm(?:\/|$)|\/freeform-|\/presence-commands|\/start-commands|\/cancel-commands|\/effect-commands|\/npc-selections|\/events(?:$|\?)|\/encounter-plans|\/starting-location-commands|\/world-effects/;
const MAX_FIGHT_ROUNDS = 40;
/** Commoner-tier NPCs resolve to a 9 HP template; anything at or under this is a short fight. */
const WEAK_NPC_HIT_POINTS = 12;
const PLANTED_FACT = "The ferry token is hidden beneath the quay steps";

/** A ruling that lets `minutes` of world time pass (the server applies it as a time.advance). */
const passTime = (summary: string, minutes: number): RulingSpec =>
  automatic(summary, () => [{ kind: "time.advance", minutes }]);
const conversation = (summary: string): RulingSpec => ({ kind: "conversation", summary });
const automatic = (summary: string, onSuccess?: RulingSpec["onSuccess"]): RulingSpec => ({
  kind: "automatic",
  summary,
  ...(onSuccess ? { onSuccess } : {}),
});
const check = (
  summary: string,
  ability: "dexterity" | "charisma",
  skill: string,
  onSuccess?: RulingSpec["onSuccess"],
): RulingSpec => ({
  kind: "check",
  summary,
  check: { ability, skill, difficulty: "medium", mode: "normal" },
  ...(onSuccess ? { onSuccess } : {}),
});

/** The first NPC present in the server-truth scene, or undefined when the scene has none. */
const firstNpc = (scene: SceneSnapshot) => scene.presentNpcs[0];

describe("long-run autonomy campaign", () => {
  it("plays 60+ varied turns in one campaign with no GM command and a consistent world", async () => {
    const game = new LongrunGame();
    await game.start();
    const { campaignId, sessionId, actorId } = game;

    // Fixture values (setup writes, documented above). Hero health is raised so the fight
    // ends with the NPC down, not the hero.
    execute("UPDATE rpg_actor_resources SET current=200,max=200 WHERE actor_id=? AND name='health'", actorId);
    const hero = query<{ id: string; name: string }>(
      "SELECT l.location_id id,l.public_name name FROM campaign_actor_locations_v28 a JOIN campaign_locations_v28 l USING(location_id) WHERE a.actor_id=?",
      actorId,
    )[0]!;
    const reachableFrom = (locationId: string) =>
      query<{ id: string; name: string }>(
        `SELECT l.location_id id,l.public_name name FROM campaign_location_connections_v28 c
           JOIN campaign_locations_v28 l ON l.location_id=c.to_location_id
           WHERE c.campaign_id=? AND c.from_location_id=? AND c.visibility<>'gm' ORDER BY c.connection_id`,
        campaignId,
        locationId,
      );
    const npcsAt = (locationId: string) =>
      query<{ id: string; name: string }>(
        `SELECT p.npc_id id,n.public_name name FROM campaign_npc_presence_v43 p JOIN campaign_npcs_v28 n USING(npc_id)
           WHERE p.campaign_id=? AND p.session_id=? AND p.state='present' AND p.location_id=? ORDER BY p.npc_id`,
        campaignId,
        sessionId,
        locationId,
      );
    const heroLocation = () =>
      query<{ id: string }>("SELECT location_id id FROM campaign_actor_locations_v28 WHERE actor_id=?", actorId)[0]!.id;

    // The second hero is held at 0 HP: the scene encounter only recruits colocated allies with
    // health above zero, so it cannot join the fight (the known open issue). Its location is an
    // immutable world event, so it cannot be moved by a direct write.
    const secondHero = query<{ id: string }>(
      "SELECT id FROM campaign_actors WHERE campaign_id=? AND id<>?",
      campaignId,
      actorId,
    );
    expect(secondHero.length).toBeGreaterThan(0);
    for (const other of secondHero)
      execute("UPDATE rpg_actor_resources SET current=0 WHERE actor_id=? AND name='health'", other.id);

    const step = async (declaration: string, spec: TurnSpec): Promise<Turn> => {
      const turn = await game.play(declaration, spec);
      expect(turn.status, `${declaration}: ${JSON.stringify(turn.payload)}`).toBe(200);
      expect(turn.outcome, declaration).toBe("done");
      expect(turn.confirmations, `${declaration} asked for confirmation`).toBe(0);
      expect(turn.narration.trim(), `${declaration} narrated nothing`).not.toBe("");
      return turn;
    };
    const plannedDuring = (turn: Turn) => game.providerRecords.filter((record) => record.turn === turn.index);

    // Phase 1: the commons. Routine observation, talk, a planted fact, a time-based clock and a
    // scheduled event, crime, impossible and nonsense declarations, questions and waiting.
    await step("I look around", { tag: "look", ruling: conversation("You look around the commons.") });
    await step("I talk to the archivist about the old ledger", {
      tag: "talk",
      ruling: conversation("You ask the archivist about the old ledger."),
    });
    const plant = await step("I hide the ferry token beneath the quay steps", {
      tag: "plant",
      ruling: automatic("You hide the ferry token beneath the quay steps.", (scene) => [
        {
          kind: "fact.set",
          subjectKind: "campaign",
          subjectId: scene.campaignId,
          predicate: "hidden-ferry-token",
          value: PLANTED_FACT,
          visibility: "public",
          significance: "major",
        },
      ]),
    });
    expect(plant.index).toBeLessThan(5);
    const clockTurn = await step("I ring the watch bell so the night shifts begin", {
      tag: "clock",
      ruling: automatic("You ring the watch bell.", (scene) => [
        {
          kind: "clock.create",
          name: "Watch bell",
          segments: 3,
          visibility: "public",
          minutesPerSegment: 60,
          onCompleteText: "The night watch changes shifts.",
        },
        {
          kind: "event.schedule",
          afterMinutes: 240,
          summary: "The night watch changes shifts.",
          visibility: "public",
          effects: [
            {
              kind: "fact.set",
              subjectKind: "campaign",
              subjectId: scene.campaignId,
              predicate: "night-watch-changed",
              value: "The night watch changed shifts while the party was busy",
              visibility: "public",
              significance: "minor",
            },
          ],
        },
      ]),
    });
    expect(clockTurn.index).toBeGreaterThan(plant.index);
    await step("I steal a coin purse from the market stall", {
      tag: "steal",
      ruling: check("You slip a coin purse from the stall.", "dexterity", "Stealth", () => [
        { kind: "item.gain", label: "stolen coin purse", quantity: 1 },
      ]),
    });
    await step("I bribe the gate guard with a silver coin", {
      tag: "bribe",
      ruling: check("You offer the gate guard a silver coin.", "charisma", "Persuasion", (scene) =>
        firstNpc(scene)
          ? [
              {
                kind: "npc.attitude",
                npcId: firstNpc(scene)!.id,
                actorId: scene.actor.id,
                affinity: 5,
                trust: 3,
                fear: 0,
              },
            ]
          : [],
      ),
    });
    await step("I burn the curtains", {
      tag: "burn",
      ruling: automatic("You set the curtains alight.", (scene) => [
        {
          kind: "entity.status",
          entityKind: "location",
          entityId: scene.currentLocation!.id,
          status: "damaged",
        },
        {
          kind: "fact.set",
          subjectKind: "location",
          subjectId: scene.currentLocation!.id,
          predicate: "fire",
          value: "Scorched by a fire the player set",
          visibility: "public",
          significance: "major",
        },
      ]),
    });
    await step("I try to grab the moon", {
      tag: "impossible",
      ruling: {
        kind: "impossible",
        summary: "You reach for the moon.",
        reason: "The moon hangs far beyond your reach.",
      },
    });
    await step("I juggle the sound of Tuesday into a teapot", {
      tag: "nonsense",
      ruling: {
        kind: "clarify",
        summary: "You try something strange.",
        reason: "What do you actually want to do with the teapot?",
      },
    });
    await step("What is the name of this town?", {
      tag: "question",
      ruling: conversation("You ask what the town is called."),
    });
    await step("I wait until nightfall", {
      tag: "wait",
      ruling: passTime("You wait for nightfall.", 480),
    });
    await step("I look around again", { tag: "look", ruling: conversation("You look around again.") });
    await step("I browse the wares on the market tables", {
      tag: "browse",
      candidate: { toolName: "exact_vendor_commerce.select", keyword: "browse" },
      ruling: conversation("No merchant has wares to browse here."),
    });
    await step("I buy a rope", {
      tag: "buy",
      candidate: { toolName: "exact_vendor_commerce.select", keyword: "buy" },
      ruling: conversation("No merchant here will sell you rope."),
    });
    await step("I take a short rest", {
      tag: "rest",
      candidate: { toolName: "exact_rest.select", keyword: "rest" },
      ruling: automatic("You rest for a while.", () => []),
    });

    // Phase 2: travel to several places, then along a route to a place where an NPC stands.
    // The world is generated per run, so the route is found by a breadth-first search rather
    // than fixed in advance.
    const visited = new Set<string>([hero.id]);
    let journeys = 0;
    const travel = async (destination: { id: string; name: string }) => {
      visited.add(destination.id);
      journeys += 1;
      const candidate = (name: string) => ({ toolName: "exact_actor_travel.select", keyword: name.toLowerCase() });
      const first = await step(`I travel to ${destination.name}`, {
        tag: "travel",
        candidate: candidate(destination.name),
        ruling: automatic(`You travel to ${destination.name}.`, () => []),
      });
      expect(first.receipts.length, `travel to ${destination.name} committed no journey`).toBeGreaterThan(0);
      // A long journey can pause at a hazard ("Continue the journey when you are ready"); the
      // player resumes it, a bounded number of times.
      for (let resume = 0; heroLocation() !== destination.id && resume < 4; resume += 1)
        await step(`I continue the journey to ${destination.name}`, {
          tag: "continue",
          candidate: candidate(destination.name),
          ruling: automatic(`You press on toward ${destination.name}.`, () => []),
        });
      expect(heroLocation(), `travel to ${destination.name} did not arrive: ${first.narration}`).toBe(destination.id);
    };
    /** Shortest route from `from` to the first place (not `from`) that `goal` accepts. */
    const routeTo = (from: string, goal: (locationId: string) => boolean): { id: string; name: string }[] | null => {
      const previous = new Map<string, { from: string; place: { id: string; name: string } }>();
      const queue = [from];
      const seen = new Set<string>([from]);
      for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
        if (at !== from && goal(at)) {
          const route: { id: string; name: string }[] = [];
          for (let node = at; node !== from; node = previous.get(node)!.from) route.unshift(previous.get(node)!.place);
          return route;
        }
        for (const place of reachableFrom(at))
          if (!seen.has(place.id)) {
            seen.add(place.id);
            previous.set(place.id, { from: at, place });
            queue.push(place.id);
          }
      }
      return null;
    };
    const weakNpcAt = (locationId: string) =>
      npcsAt(locationId).some((npc) => npcMaxHitPoints(campaignId, npc.id) <= WEAK_NPC_HIT_POINTS);
    for (let hop = 0; hop < 2; hop += 1) {
      const options = reachableFrom(heroLocation());
      const next = options.find((place) => !visited.has(place.id)) ?? options[0];
      if (!next) throw new Error("the hero has nowhere to travel");
      await travel(next);
    }
    const route =
      routeTo(heroLocation(), weakNpcAt) ?? routeTo(heroLocation(), (locationId) => npcsAt(locationId).length > 0);
    if (!route) throw new Error("no route to a place with a present NPC");
    for (const place of route) await travel(place);
    expect(journeys).toBeGreaterThanOrEqual(3);
    // The weakest present NPC by the server's own combat profile, so the fight is short.
    const fightTarget = [...npcsAt(heroLocation())].sort(
      (left, right) => npcMaxHitPoints(campaignId, left.id) - npcMaxHitPoints(campaignId, right.id),
    )[0];
    expect(fightTarget, "no present NPC at the fight location").toBeDefined();

    // Phase 3: a named, present NPC is attacked and the fight runs to its end.
    const attack = `I attack ${fightTarget!.name}`;
    const encountersBeforeAttack = query("SELECT count(*) n FROM encounter")[0]!.n as number;
    await step(attack, { tag: "attack" });
    // The attack always creates a fight, but a critical hit can also finish it in this same turn.
    expect(query("SELECT count(*) n FROM encounter")[0]!.n, "the attack started no fight").toBe(
      encountersBeforeAttack + 1,
    );
    let rounds = 1;
    while (rounds < MAX_FIGHT_ROUNDS && query("SELECT count(*) n FROM encounter WHERE status='active'")[0]!.n > 0) {
      await step(attack, { tag: "attack" });
      rounds += 1;
    }
    expect(query("SELECT count(*) n FROM encounter WHERE status='active'")[0]!.n, "the fight did not end").toBe(0);
    const killed = query<{ status: string }>(
      "SELECT status FROM world_entity_status WHERE entity_kind='npc' AND entity_id=?",
      fightTarget!.id,
    );
    const fightLog = game.turns
      .filter((turn) => turn.tag === "attack")
      .map((turn) => turn.narration.replace(/\s+/g, " ").slice(-160))
      .join(" / ");
    expect(
      killed[0]?.status,
      `the NPC was not marked dead; encounters ${JSON.stringify(query("SELECT status,round_number FROM encounter"))}; fight ${fightLog}`,
    ).toBe("dead");

    // The killed NPC is not present, not offered as a target, and cannot start a new fight.
    const repo = createRepository();
    try {
      expect(repo.isNpcAvailable(campaignId, fightTarget!.id)).toBe(false);
      const offered = repo.listCombatInitiationCandidates(OWNER, campaignId, sessionId, actorId);
      expect(offered.map((candidate) => candidate.id)).not.toContain(fightTarget!.id);
    } finally {
      repo.close();
    }
    const encountersBefore = query("SELECT count(*) n FROM encounter")[0]!.n;
    const afterDeath = await step(attack, {
      tag: "post-kill",
      ruling: conversation("You look for them, but they are no longer here."),
    });
    expect(query("SELECT count(*) n FROM encounter")[0]!.n, "attacking the dead started a fight").toBe(
      encountersBefore,
    );
    expect(query("SELECT count(*) n FROM encounter WHERE status='active'")[0]!.n).toBe(0);
    const rulingScenes = plannedDuring(afterDeath)
      .filter((record) => record.tools.includes("submit_attempt_ruling"))
      .map((record) => sceneOf({ messages: JSON.parse(record.text), tools: [] } as never));
    expect(rulingScenes.length, "the post-kill attack never reached a ruling with a scene").toBeGreaterThan(0);
    for (const scene of rulingScenes) expect(scene!.presentNpcs.map((npc) => npc.id)).not.toContain(fightTarget!.id);

    // Phase 4: time passes. The clock and the scheduled event must each fire exactly once.
    await step("I wait until nightfall again", { tag: "wait", ruling: passTime("You wait out the night.", 480) });
    await step("I wait until morning", { tag: "wait", ruling: passTime("You wait until morning.", 480) });

    // Phase 5: filler turns (talk, crime, questions, wait) until the campaign has 60+ turns,
    // spanning five scene-summary windows.
    const filler: TurnSpec[] = [
      { tag: "talk", ruling: conversation("You chat with someone nearby.") },
      {
        tag: "steal",
        ruling: check("You try your luck again.", "dexterity", "Stealth", () => [
          { kind: "item.gain", label: "spare button", quantity: 1 },
        ]),
      },
      { tag: "look", ruling: conversation("You take in the crowd.") },
      { tag: "wait", ruling: passTime("You wait for a while.", 60) },
      { tag: "question", ruling: conversation("You ask about the weather.") },
    ];
    const fillerLines = [
      "I talk to whoever is nearest",
      "I try to pick a pocket",
      "I look around",
      "I wait a while",
      "How far is the harbour?",
    ];
    let filled = 0;
    while (game.turns.length < 60) {
      const index = filled % filler.length;
      await step(fillerLines[index]!, filler[index]!);
      filled += 1;
    }
    const planted = await step("I search the quay steps for the ferry token", {
      tag: "search",
      ruling: check("You search the quay steps.", "dexterity", "Stealth"),
    });
    const finalTurn = planted.index;
    expect(finalTurn).toBeGreaterThanOrEqual(60);

    // Assertions over the whole campaign.
    expect(game.httpPaths.filter((path) => GM_ONLY_ROUTE.test(path))).toEqual([]);

    const planning = game.lastPrompt(PLANNING_PROMPT);
    expect(planning, "no planning prompt was sent").toBeDefined();
    expect(planning!.turn).toBe(finalTurn);
    expect(planning!.text).toContain(PLANTED_FACT);

    const scenes = (() => {
      const repo = createRepository();
      try {
        return repo.listSceneSummaries(OWNER, campaignId, sessionId, { tier: "scene", limit: 50 });
      } finally {
        repo.close();
      }
    })();
    expect(scenes.length).toBeGreaterThanOrEqual(4);
    const windows = game.summaryWrites.slice(0, 4);
    for (const window of windows) {
      const later = game.providerRecords.some(
        (record) => record.turn > window.turn && record.text.includes(window.text),
      );
      expect(later, `summary "${window.text}" never reached a later prompt`).toBe(true);
    }

    const clocks = query<{ status: string; filled: number; segments: number }>(
      "SELECT status,filled,segments FROM world_clocks WHERE campaign_id=? AND name='Watch bell'",
      campaignId,
    );
    expect(clocks).toEqual([{ status: "complete", filled: 3, segments: 3 }]);
    const events = query<{ status: string }>(
      "SELECT status FROM world_scheduled_events WHERE campaign_id=?",
      campaignId,
    );
    expect(events.filter((event) => event.status === "fired")).toHaveLength(1);
    expect(events.filter((event) => event.status === "pending")).toHaveLength(0);
    expect(
      query(
        "SELECT count(*) n FROM world_facts WHERE campaign_id=? AND predicate='night-watch-changed' AND superseded_at IS NULL",
        campaignId,
      )[0]!.n,
    ).toBe(1);

    // Replaying earlier requests with their original idempotency keys creates nothing new.
    const before = tableCounts();
    for (const turnIndex of [1, 7, 20]) expect(await game.replay(turnIndex)).toBe(200);
    expect(tableCounts()).toEqual(before);

    const counters = {
      ...game.counters,
      turns: game.turns.length,
      fightRounds: rounds,
      sceneSummaries: scenes.length,
      httpCalls: game.httpPaths.length,
      providerCalls: game.providerRecords.length,
      callsByPurpose: game.callsByPurpose(),
      replays: 3,
      elapsedMs: game.elapsedMs(),
    };
    expect(Object.keys(game.counters)).toEqual(
      expect.arrayContaining([
        "look",
        "talk",
        "plant",
        "clock",
        "steal",
        "bribe",
        "burn",
        "impossible",
        "nonsense",
        "question",
        "wait",
        "browse",
        "buy",
        "rest",
        "travel",
        "attack",
        "post-kill",
      ]),
    );
    // Counters for the report: written only when LONGRUN_COUNTERS names a file.
    if (process.env.LONGRUN_COUNTERS) writeFileSync(process.env.LONGRUN_COUNTERS, JSON.stringify(counters, null, 2));
  }, 240_000);
});
