/** Joining a room: who may play what, who is seen to be writing, and where a turn was told. */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { createSessionCookie } from "../src/http/requestPrincipal.js";
import { isTyping, mayTellOfTyping, setTyping } from "../src/http/typing.js";
import { closeRepo, createRepository, SRD_5_1_STARTER_CATALOG } from "../src/repo/index.js";
import { LongrunGame, OWNER, execute, query } from "./fixtures/longrunCampaign.js";
import { useTmpDataDir } from "./helpers.js";

useTmpDataDir();
beforeEach(() => {
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) process.env[`FEATURE_RPG_${flag}`] = "true";
  process.env.VELVET_SESSION_SECRET = "a-secret-for-this-test-only";
});
afterEach(async () => {
  await settleAutopilotBackground();
  for (const flag of ["CAMPAIGN", "MECHANICS", "COMBAT"]) delete process.env[`FEATURE_RPG_${flag}`];
  delete process.env.VELVET_SESSION_SECRET;
  vi.useRealTimers();
  closeRepo();
});

async function table() {
  const game = new LongrunGame();
  await game.start();
  const { campaignId, sessionId, actorId } = game;
  const heroes = query<{ id: string; name: string }>(
    `SELECT actor.id id,persona.name name FROM session_characters seat JOIN characters persona ON persona.id=seat.character_id
    JOIN campaign_characters hero ON hero.character_id=seat.character_id AND hero.campaign_id=?
    JOIN campaign_actors actor ON actor.campaign_character_id=hero.id ORDER BY seat.position`,
    campaignId,
  );
  const room = `/campaigns/${campaignId}/rooms/${sessionId}`;
  const ask = (principal: string, method: "GET" | "POST", url: string, body?: object) =>
    game.app.inject({
      method,
      url: `/api/rpg/v1${url}`,
      headers: principal === OWNER ? {} : { cookie: createSessionCookie(principal).split(";")[0]! },
      ...(body ? { payload: body } : {}),
    });
  const join = (principal: string, role: "player" | "observer" | null = "player") => {
    execute("INSERT INTO principals(id,display_name,is_local) VALUES(?,?,0)", principal, principal);
    if (role)
      execute(
        "INSERT INTO campaign_memberships VALUES(?,?,?,?)",
        campaignId,
        principal,
        role,
        new Date().toISOString(),
      );
  };
  const free = heroes.find(({ id }) => id !== actorId)!;
  const controller = (id: string) =>
    query<{ id: string }>(
      "SELECT controller_principal_id id FROM campaign_actor_private_state WHERE actor_id=?",
      id,
    )[0]!.id;
  return { game, campaignId, sessionId, actorId, room, ask, join, free, controller };
}

describe("a seat in the room", () => {
  it("offers a newcomer only the heroes nobody plays, and gives each to one person", async () => {
    const g = await table();
    g.join("sam");
    g.join("kit");
    g.join("watcher", "observer");
    g.join("stranger", null);
    const seats = async (who: string) => (await g.ask(who, "GET", `${g.room}/seats`)).json();
    expect(await seats("sam")).toEqual({
      choosing: true,
      heroes: [{ actorId: g.free.id, name: g.free.name, about: expect.any(String) }],
      room: true,
      fighting: false,
      invites: true,
      // Without remote sign-in, anyone who reaches the server unsigned is the owner: an invite is no real boundary.
      invitesSafe: false,
    });
    for (const who of [OWNER, "watcher"]) expect(await seats(who)).toMatchObject({ choosing: false, heroes: [] });
    expect((await g.ask("stranger", "GET", `${g.room}/seats`)).statusCode).toBe(404);

    const take = (who: string, actorId: string) => g.ask(who, "POST", `${g.room}/seat-commands`, { actorId });
    // The owner's own hero, a hero who does not exist, and anybody who is not a player without a hero.
    expect((await take("sam", g.actorId)).statusCode).toBe(409);
    expect((await take("sam", "nobody")).statusCode).toBe(409);
    for (const who of [OWNER, "watcher", "stranger"])
      expect((await take(who, g.free.id)).statusCode === 200).toBe(who === OWNER);
    expect(g.controller(g.free.id)).toBe(OWNER);

    expect((await take("sam", g.free.id)).json()).toEqual({ actorId: g.free.id });
    expect(g.controller(g.free.id)).toBe("sam");
    // A lost answer may be asked for again; nobody else can have the hero, and nobody a second one.
    expect((await take("sam", g.free.id)).statusCode).toBe(200);
    expect((await take("kit", g.free.id)).statusCode).toBe(409);
    expect((await take("sam", g.actorId)).statusCode).toBe(404);
    expect(g.controller(g.actorId)).toBe(OWNER);
    expect((await g.ask("sam", "GET", `${g.room}/play-bootstrap`)).json().playableActors).toEqual([
      { actorId: g.free.id, name: g.free.name },
    ]);
  }, 120_000);

  it("lets nobody join in the middle of a fight", async () => {
    const g = await table();
    g.join("sam");
    const npcId = query<{ id: string }>("SELECT npc_id id FROM campaign_npcs_v28 WHERE public_name='Rennick Voss'")[0]!
      .id;
    const locationId = query<{ id: string }>(
      "SELECT location_id id FROM campaign_actor_locations_v28 WHERE actor_id=?",
      g.actorId,
    )[0]!.id;
    for (const effect of [
      { kind: "npc.move" as const, npcId, locationId },
      { kind: "encounter.start" as const, npcId },
    ])
      expect(
        createRepository().applyWorldEffects(OWNER, {
          campaignId: g.campaignId,
          sessionId: g.sessionId,
          actorId: g.actorId,
          origin: "gm",
          sourceId: "test",
          idempotencyKey: randomUUID(),
          effects: [effect],
        }).rejected,
      ).toEqual([]);
    expect((await g.ask("sam", "GET", `${g.room}/seats`)).json()).toMatchObject({ choosing: true, fighting: true });
    expect((await g.ask("sam", "POST", `${g.room}/seat-commands`, { actorId: g.free.id })).statusCode).toBe(409);
    expect(g.controller(g.free.id)).toBe(OWNER);
  }, 120_000);

  it("keeps the hero whom the owner has played, whichever it is", async () => {
    const g = await table();
    g.join("sam");
    const first = g.actorId;
    g.game.actorId = g.free.id;
    await g.game.play("I look around", { tag: "look", ruling: { kind: "conversation", summary: "You look." } });
    const { heroes } = (await g.ask("sam", "GET", `${g.room}/seats`)).json();
    expect(heroes.map(({ actorId }: { actorId: string }) => actorId)).toEqual([first]);
    expect((await g.ask("sam", "POST", `${g.room}/seat-commands`, { actorId: g.free.id })).statusCode).toBe(409);
  }, 120_000);

  it("never hands over a hero with private notes, or one that has played in another room", async () => {
    const g = await table();
    g.join("sam");
    const offered = async () =>
      (await g.ask("sam", "GET", `${g.room}/seats`)).json().heroes.map(({ actorId }: { actorId: string }) => actorId);
    const take = (actorId: string) => g.ask("sam", "POST", `${g.room}/seat-commands`, { actorId });
    // The new player would read the notes, so a hero with some is not free.
    execute("UPDATE campaign_actor_private_state SET private_notes=? WHERE actor_id=?", "Secretly the heir", g.free.id);
    expect(await offered()).toEqual([]);
    expect((await take(g.free.id)).statusCode).toBe(409);
    execute("UPDATE campaign_actor_private_state SET private_notes='  ' WHERE actor_id=?", g.free.id);
    expect(await offered()).toEqual([g.free.id]);

    // A turn in some other room of the campaign counts as having played.
    const first = g.actorId;
    g.game.actorId = g.free.id;
    await g.game.play("I look around", { tag: "look", ruling: { kind: "conversation", summary: "You look." } });
    // Turns are never moved in play; this only stands in for a second room.
    const guard = query<{ sql: string }>(
      "SELECT sql FROM sqlite_master WHERE name='adventure_turns_guard_update_v36'",
    )[0]!.sql;
    execute("DROP TRIGGER adventure_turns_guard_update_v36");
    execute("UPDATE adventure_turns SET session_id='another-room' WHERE actor_id=?", g.free.id);
    execute(guard);
    expect(await offered()).toEqual([first]);
    expect((await take(g.free.id)).statusCode).toBe(409);
    expect(g.controller(g.free.id)).toBe(OWNER);
  }, 120_000);

  it("lets a newcomer bring a hero they made, and nobody else's", async () => {
    const g = await table();
    g.join("sam");
    g.join("kit");
    const repo = createRepository();
    const persona = repo.createCharacter({
      name: "Wren",
      age: 30,
      archetype: "Scout",
      boundaries: "",
      fictionalConfirmed: true,
    });
    const drafts = `/campaigns/${g.campaignId}/character-drafts`;
    const begun = (
      await g.ask("sam", "POST", drafts, {
        personaId: persona.id,
        durability: "durable",
        allocation: {
          method: "standard-array",
          scores: { strength: 15, dexterity: 14, constitution: 13, intelligence: 12, wisdom: 10, charisma: 8 },
        },
        idempotencyKey: "begin",
      })
    ).json().draft;
    const of = (kind: string) =>
      SRD_5_1_STARTER_CATALOG.definitions.find(({ reference }) => reference.kind === kind)!.reference;
    const pins = query<{ version: string }>(
      "SELECT pack_version version FROM character_draft_pins_v19 WHERE draft_id=?",
      begun.id,
    )[0]!;
    const pinned = (kind: string) => ({ ...of(kind), packVersion: pins.version });
    const chosen = await game(g, "sam", `${drafts}/${begun.id}`, {
      expectedRevision: 0,
      idempotencyKey: "choose",
      selections: {
        race: pinned("race"),
        background: pinned("background"),
        class: pinned("class"),
        starterGrant: "kit",
      },
    });
    expect(chosen.statusCode, chosen.body).toBe(200);
    const done = await g.ask("sam", "POST", `${drafts}/${begun.id}/finalize`, {
      expectedRevision: chosen.json().draft.revision,
      idempotencyKey: "finish",
    });
    expect(done.statusCode, done.body).toBe(201);
    const campaignCharacterId = done.json().character.id;
    const bring = (who: string) => g.ask(who, "POST", `${g.room}/seat-commands`, { campaignCharacterId });
    expect((await bring("kit")).statusCode).toBe(404);
    const seat = await bring("sam");
    expect(seat.statusCode, seat.body).toBe(200);
    expect((await g.ask("sam", "GET", `${g.room}/play-bootstrap`)).json().playableActors).toEqual([
      { actorId: seat.json().actorId, name: "Wren" },
    ]);
    expect((await g.ask("sam", "GET", `${g.room}/actors/${seat.json().actorId}/table-view`)).statusCode).toBe(200);
    // They have one now.
    expect((await g.ask("sam", "GET", `${g.room}/seats`)).json()).toMatchObject({ choosing: false, heroes: [] });
  }, 120_000);
});

const game = (g: Awaited<ReturnType<typeof table>>, who: string, url: string, payload: object) =>
  g.game.app.inject({
    method: "PATCH",
    url: `/api/rpg/v1${url}`,
    headers: { cookie: createSessionCookie(who).split(";")[0]! },
    payload,
  });

describe("writing", () => {
  it("is told by the hero's own player only, and seen by the others for a few seconds", async () => {
    const g = await table();
    g.join("sam");
    g.join("kit");
    g.join("stranger", null);
    const hero = g.free.id;
    execute("UPDATE campaign_actor_private_state SET controller_principal_id='sam' WHERE actor_id=?", hero);
    const tell = (who: string, actorId = hero) => g.ask(who, "POST", `${g.room}/actors/${actorId}/typing`);
    const seen = async (who: string, actorId: string) =>
      (await g.ask(who, "GET", `${g.room}/actors/${actorId}/table-view`))
        .json()
        .party.filter(({ typing }: { typing?: boolean }) => typing)
        .map(({ actorId }: { actorId: string }) => actorId);
    // Not even whoever runs the game says it for somebody else.
    for (const who of ["kit", "stranger", OWNER]) expect((await tell(who)).statusCode).toBe(404);
    expect(await seen(OWNER, g.actorId)).toEqual([]);
    expect((await tell("sam")).statusCode).toBe(204);
    expect(await seen(OWNER, g.actorId)).toEqual([hero]);
    expect(await seen("sam", hero)).toEqual([]);
    expect(isTyping(g.campaignId, g.sessionId, hero, Date.now() + 6_000)).toBe(false);
    expect((await g.ask("sam", "POST", `${g.room}/actors/${hero}/typing`, { text: "secret" })).statusCode).toBe(400);
    for (let n = 0; n < 45; n += 1) await tell("sam");
    expect((await tell("sam")).statusCode).toBe(429);
    expect((await tell(OWNER, g.actorId)).statusCode).toBe(204);
  }, 120_000);

  it("forgets after its time and starts counting again after a minute", () => {
    setTyping("c", "s", "a", 1_000);
    expect(isTyping("c", "s", "a", 6_999)).toBe(true);
    expect(isTyping("c", "s", "a", 7_000)).toBe(false);
    expect(isTyping("c", "s", "b", 1_000)).toBe(false);
    for (let n = 0; n < 40; n += 1) expect(mayTellOfTyping("p", 1_000)).toBe(true);
    expect(mayTellOfTyping("p", 2_000)).toBe(false);
    expect(mayTellOfTyping("p", 61_000)).toBe(true);
  });
});

describe("a turn's place", () => {
  it("is where the hero was then, and stays so after they have moved on", async () => {
    const g = await table();
    const look = { tag: "look", ruling: { kind: "conversation" as const, summary: "You look." } };
    await g.game.play("I look around", look);
    await g.game.play("I travel to The Steps", {
      tag: "go",
      candidate: { toolName: "exact_actor_travel.select", keyword: "steps" },
    });
    await g.game.play("I look around again", look);
    const { turns } = (
      await g.ask(OWNER, "GET", `/adventure-turns/transcript?campaignId=${g.campaignId}&sessionId=${g.sessionId}`)
    ).json();
    expect(turns.map(({ place }: { place?: string }) => place)).toEqual(["Slake-Head", "The Steps", "The Steps"]);
  }, 120_000);
});

describe("an invite", () => {
  it("is refused, and not used up, while nobody could sign in with it", async () => {
    const g = await table();
    const invite = (body: object = {}) =>
      g.ask(OWNER, "POST", `/campaigns/${g.campaignId}/invites`, {
        role: "player",
        expectedRevision: g.game.revision(),
        idempotencyKey: randomUUID(),
        ...body,
      });
    const before = Date.now();
    const first = await invite();
    expect(first.statusCode, first.body).toBe(200);
    const { token, expiresAt } = first.json();
    // A week, give or take a minute.
    expect(Math.abs(Date.parse(expiresAt) - before - 7 * 24 * 60 * 60 * 1000)).toBeLessThan(60_000);
    const secret = process.env.VELVET_SESSION_SECRET;
    delete process.env.VELVET_SESSION_SECRET;
    expect((await g.ask(OWNER, "GET", `${g.room}/seats`)).json().invites).toBe(false);
    expect((await invite()).json().code).toBe("RPG_INVITES_NOT_SET_UP");
    expect((await g.ask(OWNER, "POST", "/invites/redeem", { token })).json().code).toBe("RPG_INVITES_NOT_SET_UP");
    process.env.VELVET_SESSION_SECRET = secret;
    // Only a server that makes everybody sign in calls its invites safe.
    process.env.VELVET_AUTH_MODE = "remote";
    try {
      const signedIn = { cookie: createSessionCookie(OWNER).split(";")[0]! };
      const seats = await g.game.app.inject({ method: "GET", url: `/api/rpg/v1${g.room}/seats`, headers: signedIn });
      expect(seats.statusCode, seats.body).toBe(200);
      expect(seats.json().invitesSafe).toBe(true);
    } finally {
      delete process.env.VELVET_AUTH_MODE;
    }
    const joined = await g.ask(OWNER, "POST", "/invites/redeem", { token, name: "Sam" });
    expect(joined.statusCode, joined.body).toBe(200);
    expect(
      query<{ name: string }>("SELECT display_name name FROM principals WHERE id=?", joined.json().principalId)[0]!
        .name,
    ).toBe("Sam");
    expect((await g.ask(OWNER, "POST", "/invites/redeem", { token })).statusCode).toBe(400);
  }, 120_000);
});
