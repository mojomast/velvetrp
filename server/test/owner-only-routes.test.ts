/**
 * The routes that act as the owner whoever asks: the tools for making a world, and everything the single-user app had
 * before invites (personas, chats, memories, lore, prompt templates, provider settings and keys, usage, the voice
 * studio). An invited player is refused them, anybody unknown too where remote sign-in is required, and the owner
 * keeps them all. A player keeps only what the play screen needs.
 */
import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { settleAutopilotBackground } from "../src/autonomy/autopilotBackground.js";
import { createSessionCookie } from "../src/http/requestPrincipal.js";
import { rpgV1Routes } from "../src/routes/rpg/v1/features.js";
import { OWNER_ONLY_RPG_ROUTES } from "../src/routes/rpg/v1/ownerOnlyRoutes.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { LongrunGame, OWNER, execute } from "./fixtures/longrunCampaign.js";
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
const STRANGER = "player-of-another-game";
const base = "/api/rpg/v1";
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
const cookieOf = (principal: string) =>
  principal === OWNER ? {} : { cookie: createSessionCookie(principal).split(";")[0]! };

async function table() {
  const game = new LongrunGame();
  await game.start();
  const join = (principal: string, campaign: string | null) => {
    execute("INSERT INTO principals(id,display_name,is_local) VALUES(?,?,0)", principal, principal);
    if (campaign)
      execute("INSERT INTO campaign_memberships VALUES(?,?,'player',?)", campaign, principal, new Date().toISOString());
  };
  join(PLAYER, game.campaignId);
  join(STRANGER, null);
  const ask = (principal: string | null, method: Method, url: string, body?: object) =>
    game.app.inject({
      method,
      url,
      headers: {
        ...(principal === null ? {} : cookieOf(principal)),
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { payload: body } : {}),
    });
  return { game, ask };
}

describe("the tools for making a world", () => {
  it("are all still there, and refuse an invited player and anybody unknown before doing anything", async () => {
    const routes = new Set<string>();
    const app = Fastify({ logger: false });
    app.addHook("onRoute", ({ method, url }) => {
      for (const verb of [method].flat()) if (verb !== "HEAD") routes.add(`${verb} ${url.slice(base.length)}`);
    });
    await app.register(rpgV1Routes, {
      prefix: base,
      campaignRepositoryFactory: () => createRepository(),
      diceCommandIds: { nextId: () => randomUUID() },
    });
    expect([...OWNER_ONLY_RPG_ROUTES].filter((route) => !routes.has(route))).toEqual([]);
    const wrong: string[] = [];
    for (const route of OWNER_ONLY_RPG_ROUTES) {
      const [method, path] = route.split(" ") as [Method, string];
      const url = `${base}${path.replace(/:\w+/gu, "x")}`;
      const payload = method === "GET" ? {} : { payload: {} };
      const player = await app.inject({ method, url, headers: cookieOf(PLAYER), ...payload });
      if (player.statusCode !== 403) wrong.push(`${route} answers a player with ${player.statusCode}`);
      process.env.VELVET_AUTH_MODE = "remote";
      const unknown = await app.inject({ method, url, ...payload });
      delete process.env.VELVET_AUTH_MODE;
      if (unknown.statusCode !== 401) wrong.push(`${route} answers somebody unknown with ${unknown.statusCode}`);
      const owner = await app.inject({ method, url, ...payload });
      if (owner.statusCode === 401 || owner.statusCode === 403) wrong.push(`${route} refuses the owner`);
    }
    await app.close();
    expect(wrong).toEqual([]);
  });

  it("keep the owner's story, with its hidden turns, from a player of the same game", async () => {
    const { game, ask } = await table();
    const story = `${base}/campaigns/${game.campaignId}/story`;
    const owner = await ask(OWNER, "GET", story);
    expect(owner.statusCode, owner.body).toBe(200);
    const player = await ask(PLAYER, "GET", story);
    expect(player.statusCode).toBe(403);
    expect(player.body).not.toContain("gmNotes");
    expect((await ask(PLAYER, "GET", `${base}/campaigns/${game.campaignId}/export`)).statusCode).toBe(403);
    expect(
      (await ask(PLAYER, "PATCH", `${base}/campaigns/${game.campaignId}`, { name: "Mine now", expectedRevision: 1 }))
        .statusCode,
    ).toBe(403);
  }, 240_000);
});

describe("the routes from before invites", () => {
  it("are the owner's, and give a player only their room, their own personas and the voice of their game", async () => {
    const { game, ask } = await table();
    const { campaignId, sessionId } = game;
    const room = `/api/sessions/${sessionId}`;
    const voice = `/api/campaigns/${campaignId}/voice`;

    // The owner keeps everything.
    for (const url of ["/api/provider", "/api/prompt-templates", "/api/usage", "/api/harness", `${room}/context`])
      expect((await ask(OWNER, "GET", url)).statusCode, url).toBe(200);
    const library = (await ask(OWNER, "GET", "/api/characters")).json().characters as unknown[];
    expect(library.length).toBeGreaterThan(0);
    expect((await ask(OWNER, "GET", "/api/sessions")).json().sessions.length).toBeGreaterThan(0);

    // A player may not see or change the owner's settings, keys, prompts, chats or library.
    const refused: [Method, string, object?][] = [
      ["GET", "/api/provider"],
      ["PUT", "/api/provider", { model: "theirs" }],
      ["POST", "/api/provider/preflight", {}],
      ["GET", "/api/provider/system-one"],
      ["PUT", "/api/provider/system-one", {}],
      ["GET", "/api/provider/system-one/decisions"],
      ["GET", "/api/prompt-templates"],
      ["GET", "/api/usage"],
      ["GET", "/api/harness"],
      ["PUT", "/api/harness", {}],
      ["GET", `${room}/context`],
      ["POST", `${room}/room-turn`, { content: "hello" }],
      ["POST", `${room}/stop`],
      ["DELETE", room],
      ["POST", "/api/sessions", { characterIds: [] }],
      ["POST", "/api/lore", { title: "t", content: "c" }],
      ["POST", "/api/characters/import", {}],
      ["PUT", `${voice}/casting`, { speakerId: "narrator", voiceId: "v", expectedRevision: 0 }],
      ["GET", `${voice}/sources/dm/x`],
    ];
    for (const [method, url, body] of refused) {
      const { statusCode } = await ask(PLAYER, method, url, body);
      expect(statusCode, `${method} ${url}`).toBe(403);
    }
    expect((await ask(PLAYER, "GET", "/api/sessions")).json()).toEqual({ sessions: [] });
    expect((await ask(PLAYER, "GET", "/api/characters")).json()).toEqual({ characters: [] });

    // What the play screen needs: their room, the voice of their game, and a persona for a new hero of their own.
    expect((await ask(PLAYER, "GET", room)).statusCode).toBe(200);
    expect((await ask(PLAYER, "GET", `${room}/messages`)).statusCode).toBe(200);
    expect((await ask(PLAYER, "GET", voice)).statusCode).toBe(200);
    const made = await ask(PLAYER, "POST", "/api/characters", {
      name: "Wren",
      age: 30,
      archetype: "Scout",
      boundaries: "No real people.",
      fictionalConfirmed: true,
    });
    expect(made.statusCode, made.body).toBe(201);
    const persona = made.json().id as string;
    const begun = await ask(PLAYER, "POST", `${base}/campaigns/${campaignId}/character-drafts`, {
      personaId: persona,
      durability: "durable",
      allocation: {
        method: "standard-array",
        scores: { strength: 15, dexterity: 14, constitution: 13, intelligence: 12, wisdom: 10, charisma: 8 },
      },
      idempotencyKey: "draft",
    });
    expect(begun.statusCode, begun.body).toBe(201);
    const own = (await ask(PLAYER, "GET", "/api/characters")).json().characters as { id: string }[];
    expect(own.map(({ id }) => id)).toEqual([persona]);

    // Somebody signed in to another game gets none of it.
    expect((await ask(STRANGER, "GET", room)).statusCode).toBe(404);
    expect((await ask(STRANGER, "GET", voice)).statusCode).toBe(404);
    expect((await ask(STRANGER, "GET", "/api/characters")).json()).toEqual({ characters: [] });
    expect((await ask(STRANGER, "POST", "/api/characters", { name: "x" })).statusCode).toBe(403);

    // Where everybody must sign in, nobody unknown gets anything but the health and feature checks.
    process.env.VELVET_AUTH_MODE = "remote";
    expect((await ask(null, "GET", "/api/provider")).statusCode).toBe(401);
    expect((await ask(null, "GET", "/api/characters")).statusCode).toBe(401);
    expect((await ask(null, "GET", room)).statusCode).toBe(401);
    expect((await ask(null, "GET", "/api/health")).statusCode).toBe(200);
  }, 240_000);
});
