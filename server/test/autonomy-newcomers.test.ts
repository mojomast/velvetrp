/** People and places the story brings in exist from then on: where they stand, by name, and on the way back. */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WorldEffect } from "@velvet/contracts";
import { parseAttemptRuling } from "../src/autonomy/attemptResolver.js";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { recordNarrationDetails } from "../src/autonomy/reconcileNarration.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { newcomerName, parseFreeformNpcAddress } from "../src/repo/freeform/freeformNpcRepo.js";
import { parseFreeformTravelDestination } from "../src/repo/freeform/freeformTravelRepo.js";
import { worldChangeSince } from "../src/repo/autopilotReadRepo.js";
import { getRepositoryDatabase } from "../src/repo/repoContext.js";
import { refSlug } from "../src/repo/worldState/worldEffects.js";
import { LongrunGame, OWNER, call, query, type RulingSpec } from "./fixtures/longrunCampaign.js";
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

const meet = (name: string, about = "A broad man in a sawdust-caked apron"): WorldEffect => ({
  kind: "npc.introduce",
  name,
  about,
});
const open = (name: string, near: boolean | null = true): WorldEffect => ({
  kind: "place.introduce",
  name,
  about: "Stacked beams and sawdust behind a half-open gate",
  near,
});
const about = (subjectKind: "npc" | "location", subjectId: string, predicate: string): WorldEffect => ({
  kind: "fact.set",
  subjectKind,
  subjectId,
  predicate,
  value: `Something true about ${subjectId}`,
  visibility: "public",
  significance: "minor",
});

async function start() {
  const game = new LongrunGame();
  await game.start();
  await game.play("I look about", { tag: "x", ruling: { kind: "automatic", summary: "Done." } });
  const act = (text: string, effects: WorldEffect[], ruling: Partial<RulingSpec> = {}) =>
    game.play(text, { tag: "x", ruling: { kind: "automatic", summary: "Done.", onSuccess: () => effects, ...ruling } });
  const last = () =>
    JSON.parse(
      query<{ json: string }>(
        "SELECT result_json json FROM turn_attempt_executions WHERE state='committed' ORDER BY rowid DESC LIMIT 1",
      )[0]!.json,
    ) as {
      applied: { effect: WorldEffect; summary: string | null }[];
      rejected: { effect: WorldEffect; reason: string }[];
    };
  const told = () => last().applied.flatMap((entry) => (entry.summary ? [entry.summary] : []));
  const context = () =>
    createRepository().getAttemptContext(
      OWNER,
      query<{ id: string }>("SELECT id FROM adventure_turns ORDER BY rowid DESC LIMIT 1")[0]!.id,
    )!;
  const here = () => context().presentNpcs.map((npc) => npc.name);
  const minutes = () =>
    query<{ m: number }>("SELECT COALESCE(max(elapsed_minutes),0) m FROM world_expeditions_v60")[0]!.m;
  return { game, act, last, told, context, here, minutes };
}

describe("people", () => {
  it("makes somebody real, usable by name at once and by id afterwards", async () => {
    const f = await start();
    await f.act("I stroll up to the foreman", [
      about("npc", "Halloway", "signs-the-tally"),
      { kind: "npc.attitude", npcId: "Halloway", actorId: "x", affinity: 5, trust: 5, fear: 0 },
      meet("Halloway"),
    ]);
    expect(f.last().rejected).toEqual([]);
    expect(f.told()[0]).toBe("Halloway is here: A broad man in a sawdust-caked apron");
    expect(f.here()).toContain("Halloway");
    const { id } = f.context().presentNpcs.find((npc) => npc.name === "Halloway")!;
    expect(
      query("SELECT 1 FROM world_facts WHERE subject_kind='npc' AND subject_id=? AND predicate='signs-the-tally'", id),
    ).toHaveLength(1);
    // The same person again, by any spelling, is not a second one.
    await f.act("I greet him again", [meet("the Halloway")]);
    expect(f.last().rejected[0]!.reason).toMatch(/already here/);
    expect(f.here().filter((name) => name === "Halloway")).toHaveLength(1);
    await f.game.app.close();
  }, 60_000);

  it("lets a newcomer join and set off, and meets people where a journey ends", async () => {
    const f = await start();
    await f.act("I take the guide along to the old mill", [
      { kind: "party.travel", destination: "Old Mill", near: true },
      { kind: "npc.join", npcId: "mill guide" },
      meet("mill guide", "Knows every path"),
      meet("miller", "Has not slept"),
    ]);
    expect(f.last().rejected).toEqual([]);
    expect(f.context().currentLocation!.name).toBe("Old Mill");
    expect(f.here()).toEqual(expect.arrayContaining(["mill guide", "miller"]));
    expect(f.context().followers.map((npc) => npc.name)).toEqual(["mill guide"]);
    await f.game.app.close();
  }, 60_000);

  it("fetches people the story made, but never summons a prepared one, a hero or a pronoun", async () => {
    const f = await start();
    const home = f.context().currentLocation!.name;
    await f.act("I greet the foreman", [meet("yard foreman")]);
    await f.act("I leave", [{ kind: "party.travel", destination: "Old Mill", near: true }]);
    expect(f.here()).not.toContain("yard foreman");
    await f.act("He has followed me", [meet("Yard Foreman")]);
    expect(f.told()).toEqual(["yard foreman is here"]);
    const prepared = query<{ name: string }>(
      `SELECT npc.public_name name FROM campaign_npcs_v28 npc WHERE npc.public_name<>'yard foreman'
      AND EXISTS(SELECT 1 FROM campaign_npc_presence_v43 at WHERE at.npc_id=npc.npc_id AND at.state='present') LIMIT 1`,
    )[0]!.name;
    const hero = f.context().actor.name;
    await f.act("I look for them", [meet(prepared), meet(hero), meet("someone")]);
    expect(f.last().applied).toEqual([]);
    expect(f.last().rejected.map((entry) => entry.reason)).toEqual([
      expect.stringMatching(/somewhere else|cannot appear/),
      expect.stringMatching(/hero/),
      expect.stringMatching(/not somebody/),
    ]);
    // The player and the narrator hear it too, or the story would go on as if they were there.
    expect(JSON.stringify(f.last().rejected[0])).toContain(`${prepared} is`);
    expect(home).not.toBe("Old Mill");
    await f.game.app.close();
  }, 90_000);
});

describe("crowds", () => {
  it("are never one person, whether the ruling, an effect or the player names them", async () => {
    const f = await start();
    const before = f.here();
    await f.act("I shoulder past them", [meet("onlookers", "A dozen idlers"), meet("apron")], {
      scene: {
        endsAt: null,
        people: [
          { name: "crew", about: "Six tired hands" },
          { name: "Orla", about: "Their boss" },
        ],
      },
    });
    expect(f.last().rejected.map((entry) => entry.reason)).toEqual([
      expect.stringMatching(/not somebody/),
      expect.stringMatching(/not somebody/),
    ]);
    expect(f.here().sort()).toEqual([...before, "Orla"].sort());
    await f.act("I greet the guards", []);
    expect(f.here().sort()).toEqual([...before, "Orla"].sort());
    await f.game.app.close();
  }, 60_000);
});

describe("places", () => {
  it("puts a place on the map without going there, minutes away, with a way back", async () => {
    const f = await start();
    const home = f.context().currentLocation!.name;
    await f.act("I ask where the brace came from", [open("Timber Yard"), about("location", "Timber Yard", "gate")]);
    expect(f.last().rejected).toEqual([]);
    expect(f.told()[0]).toMatch(/^Timber Yard is close by: /);
    expect(f.context().currentLocation!.name).toBe(home);
    expect(f.context().reachableLocations.map((place) => place.name)).toContain("Timber Yard");
    const before = f.minutes();
    await f.act("I walk over to the yard", [{ kind: "party.travel", destination: "Timber Yard" }]);
    expect(f.context().currentLocation!.name).toBe("Timber Yard");
    expect(f.minutes() - before).toBe(10);
    await f.act("I go back", [{ kind: "party.travel", destination: home }]);
    expect(f.minutes() - before).toBe(20);
    await f.act("Again the yard", [open("the timber yard")]);
    expect(f.last().rejected[0]!.reason).toMatch(/already on the map/);
    await f.act("I set off for the far hills", [{ kind: "party.travel", destination: "Far Hills" }]);
    expect(f.minutes() - before).toBe(80);
    await f.game.app.close();
  }, 90_000);
});

describe("the ruling's scene", () => {
  const foreman = { name: "yard foreman", about: "Runs the timber yard" };

  it("moves the party to where the act ends and puts the people in it, with facts on them", async () => {
    const f = await start();
    const before = f.minutes();
    await f.act(
      "I climb through the yard gate and corner the foreman",
      [about("npc", "yard foreman", "cornered"), { kind: "time.advance", minutes: 5 }],
      { scene: { endsAt: { name: "timber yard", near: true }, people: [foreman] } },
    );
    expect(f.last().rejected).toEqual([]);
    expect(f.context().currentLocation!.name).toBe("timber yard");
    expect(f.here()).toContain("yard foreman");
    expect(f.minutes() - before).toBe(10);
    // Named again, both are simply there.
    await f.act("I lean on the fence", [], {
      scene: { endsAt: { name: "The Timber Yard", near: true }, people: [foreman] },
    });
    expect(f.last().rejected).toEqual([]);
    expect(f.last().applied).toEqual([]);
    await f.game.app.close();
  }, 60_000);

  it("never pushes out what the ruling itself changes", async () => {
    const f = await start();
    const facts = Array.from({ length: 6 }, (_, index) => about("npc", "yard foreman", `detail-${"abcdef"[index]}`));
    await f.act("I search the yard with the foreman and his clerk", facts, {
      clue: { clueId: null, text: "The brace was logged in before the crew was hired" },
      scene: {
        endsAt: { name: "timber yard", near: true },
        people: [foreman, { name: "clerk", about: "Keeps count" }],
      },
    });
    expect(f.last().rejected).toEqual([]);
    expect(f.last().applied.filter(({ effect }) => effect.kind === "fact.set")).toHaveLength(7);
    await f.game.app.close();
  }, 60_000);

  it("meets people but gets nowhere when the act fails", async () => {
    const f = await start();
    const home = f.context().currentLocation!.name;
    await f.act("I force my way past the foreman", [], {
      kind: "check",
      check: { ability: "strength", skill: "athletics", difficulty: "nearly-impossible", mode: "normal" },
      scene: { endsAt: { name: "timber yard", near: true }, people: [foreman] },
    });
    expect(f.context().currentLocation!.name).toBe(home);
    expect(f.here()).toContain("yard foreman");
    await f.game.app.close();
  }, 60_000);

  it("reads a careless scene without losing the ruling", () => {
    const read = (scene: unknown) =>
      parseAttemptRuling(
        call("submit_attempt_ruling", {
          kind: "automatic",
          summary: "You go.",
          reason: "",
          check: null,
          effectsOnSuccess: [],
          effectsOnFailure: [],
          scene,
        }),
      )!.scene;
    expect(read({ endsAt: "old mill", people: [foreman, { name: "x" }, 7] })).toEqual({
      endsAt: { name: "old mill", near: true },
      people: [foreman],
    });
    for (const junk of [null, "mill", {}, { endsAt: null, people: "nobody" }]) expect(read(junk)).toBeNull();
  });
});

describe("getting about", () => {
  it("walks to a known place over the roads between, and to where a person is", async () => {
    const f = await start();
    const home = f.context().currentLocation!.name;
    await f.act("I greet the clerk", [meet("tally clerk")]);
    await f.act("I go to the lane", [{ kind: "party.travel", destination: "gallery lane", near: true }]);
    await f.act("I go on to the arch", [{ kind: "party.travel", destination: "old arch", near: true }]);
    const before = f.minutes();
    await f.act("I walk all the way back", [{ kind: "party.travel", destination: home }]);
    expect(f.last().rejected).toEqual([]);
    expect(f.context().currentLocation!.name).toBe(home);
    expect(f.minutes() - before).toBe(20);
    await f.act("I go to the arch again", [{ kind: "party.travel", destination: "old arch" }]);
    await f.act("I go to the clerk", [{ kind: "party.travel", destination: "the tally clerk, by the bell" }]);
    expect(f.context().currentLocation!.name).toBe(home);
    expect(f.here()).toContain("tally clerk");
    expect(query("SELECT 1 FROM campaign_locations_v28 WHERE public_name LIKE '%tally clerk%'")).toEqual([]);
    await f.act("I go down the road", [{ kind: "party.travel", destination: "Tally Clerk Road" }]);
    expect(f.context().currentLocation!.name).toBe("Tally Clerk Road");
    await f.game.app.close();
  }, 90_000);

  it("leaves the next act out of a place's name", () => {
    const named = (text: string) => {
      const parsed = parseFreeformTravelDestination(text);
      return parsed.ok ? parsed.name : null;
    };
    expect(named("I mean to walk to that bench and put this warm token in his hand")).toBe("bench");
    expect(named("I head to the old mill, then ask the miller about it")).toBe("old mill");
    expect(named("I go to the Sword and Shield")).toBe("Sword and Shield");
  });

  it("does not call the game master in for every clue", async () => {
    const f = await start();
    const session = f.game.sessionId;
    const since = new Date(Date.now() + 1).toISOString();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await f.act("I search the desk", [], { clue: { clueId: null, text: "The ledger was signed twice in one hand" } });
    expect(f.told()).toEqual(["Clue found: The ledger was signed twice in one hand"]);
    expect(worldChangeSince(getRepositoryDatabase(), f.game.campaignId, session, since)).toBeNull();
    await f.game.app.close();
  }, 60_000);
});

it("keeps a fact about something unknown as a detail of the place, and never points at a hidden one", async () => {
  const f = await start();
  const { id } = f.context().currentLocation!;
  await f.act("I force the owner's door", [about("location", "owners door", "bolted")]);
  expect(f.last().rejected).toEqual([]);
  expect(f.last().applied[0]!.effect).toMatchObject({
    subjectKind: "location",
    subjectId: id,
    predicate: "owners-door-bolted",
  });
  // A place the players must not learn of is refused in the same words as one that does not exist.
  const secret = query<{ name: string }>(
    "SELECT public_name name FROM campaign_locations_v28 WHERE visibility='gm' LIMIT 1",
  )[0];
  if (secret) {
    await f.act("I force the next door", [about("location", refSlug(secret.name), "bolted"), open(secret.name)]);
    expect(f.last().applied).toEqual([]);
  }
  await f.game.app.close();
}, 60_000);

it("makes real whom and what the narration brings in, one of each, and only what it really names", async () => {
  const f = await start();
  await f.act("I look about", []);
  const turnId = query<{ id: string }>("SELECT id FROM adventure_turns ORDER BY rowid DESC LIMIT 1")[0]!.id;
  const turn = createRepository().getAdventureTurn(OWNER, turnId) as never;
  const { id } = f.context().currentLocation!;
  const detail = (predicate: string, value = "Watches the gate") => ({
    subjectKind: "location",
    subjectId: id,
    predicate,
    value,
  });
  recordNarrationDetails(
    createRepository(),
    turn,
    [
      detail("person-yard-foreman"),
      detail("place-timber-yard", "Beams and sawdust"),
      detail("person-odo", "Never named in the prose"),
      detail("heard-of-halloway", "Signs the tally"),
    ],
    "The Yard Foreman looks up from his board by the Timber Yard. Halloway signs it, he says.",
  );
  expect(f.here()).toContain("Yard Foreman");
  expect(f.here()).not.toContain("Halloway");
  expect(f.context().reachableLocations.map((place) => place.name)).toContain("Timber Yard");
  expect(
    query<{ p: string }>("SELECT predicate p FROM world_facts WHERE subject_id=? ORDER BY predicate", id).map(
      (row) => row.p,
    ),
  ).toEqual(expect.arrayContaining(["heard-of-halloway", "person-odo"]));
  // The next turn goes on as usual with the new person in it.
  await f.act("I nod to the yard foreman", [about("npc", "yard foreman", "nodded-to")]);
  expect(f.last().rejected).toEqual([]);
  await f.game.app.close();
}, 60_000);

it("takes newcomers out of the scene with a rewind, and can bring them back", async () => {
  const f = await start();
  const campaign = `/api/rpg/v1/campaigns/${f.game.campaignId}`;
  const saved = await f.game.http("POST", `${campaign}/checkpoints`, {
    ...query<{ timelineId: string; timelineRevision: number }>(
      `SELECT timeline.id timelineId,timeline.revision timelineRevision FROM campaigns campaign
      JOIN campaign_timelines timeline ON timeline.id=campaign.active_timeline_id WHERE campaign.id=?`,
      f.game.campaignId,
    )[0]!,
    label: "Here",
    expectedRevision: f.game.revision(),
    idempotencyKey: randomUUID(),
  });
  expect(saved.statusCode, saved.body).toBeLessThan(300);
  await f.act("I greet the foreman", [meet("yard foreman"), open("Timber Yard")]);
  await f.act("I walk over", [{ kind: "party.travel", destination: "Timber Yard" }]);
  const restored = await f.game.http("POST", `${campaign}/checkpoint-restores`, {
    checkpointId: saved.json().checkpoint.id,
    expectedRevision: f.game.revision(),
    idempotencyKey: randomUUID(),
  });
  expect(restored.statusCode, restored.body).toBe(201);
  expect(f.here()).not.toContain("yard foreman");
  await f.act("I greet the foreman anew", [meet("yard foreman")]);
  expect(f.last().rejected).toEqual([]);
  expect(f.here()).toContain("yard foreman");
  await f.act("I walk over again", [{ kind: "party.travel", destination: "Timber Yard" }]);
  expect(f.context().currentLocation!.name).toBe("Timber Yard");
  await f.game.app.close();
}, 90_000);

it("reads names forgivingly and never takes a question for a person", () => {
  for (const same of ["the Yard Foreman", "yard-foreman", "npc-yard-foreman", "Yard  Foreman"])
    expect(refSlug(same)).toBe("yard-foreman");
  expect(newcomerName(" the “yard foreman”. ")).toBe("yard foreman");
  for (const nobody of ["me", "someone", "the crowd", "...", ""]) expect(newcomerName(nobody)).toBeNull();
  for (const several of [
    "apron",
    "crew",
    "The Others",
    "onlookers",
    "guards",
    "Town Guards",
    "guards at the gate",
    "carters instead",
  ])
    expect(newcomerName(several), several).toBeNull();
  for (const several of ["a group of sailors", "two old watchmen", "night watch", "dock-hands", "the rest"])
    expect(newcomerName(several), several).toBeNull();
  for (const one of ["Halloway", "Silas", "John Masters", "Miss Rivers", "Carmen", "crew boss", "guard captain"])
    expect(newcomerName(one), one).toBe(one);
  for (const one of ["captain of the guards", "man in the apron", "hostess", "one of the guards", "Mask"])
    expect(newcomerName(one), one).toBe(one);
  expect(parseFreeformNpcAddress("I ask who keeps the cask count").ok).toBe(false);
});
