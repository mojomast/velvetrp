/** The build assistant: who may ask, what the model sees, what survives the server's checks, and the fallbacks. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import type { CharacterAssistantDependencies } from "../src/characterAssistant/service.js";
import { defaultHarnessSettings, defaultProviderSettings } from "../src/defaults.js";
import { createSessionCookie } from "../src/http/requestPrincipal.js";
import type { ProviderCompletionInput, ProviderCompletionResult } from "../src/provider/index.js";
import { closeRepo, createRepository } from "../src/repo/index.js";
import { getRepositoryDatabase } from "../src/repo/repoContext.js";
import { useTmpDataDir } from "./helpers.js";

process.env.NODE_ENV = "test";
useTmpDataDir();
const SETTINGS = {
  FEATURE_RPG_CAMPAIGN: "true",
  FEATURE_RPG_MECHANICS: "true",
  VELVET_SESSION_SECRET: "a-secret-for-this-test-only",
};
beforeEach(() => {
  Object.assign(process.env, SETTINGS);
});
afterEach(() => {
  for (const name of Object.keys(SETTINGS)) delete process.env[name];
  closeRepo();
});

const PLAYER = "player-zq7-builder";
const WATCHER = "watcher-zq7";
const STRANGER = "stranger-zq7";
const CAMPAIGN_NAME = "Hidden Vault of Qx7";

type Reply = (input: ProviderCompletionInput) => unknown;
/** A stub model that answers `submit_build_advice` with whatever `reply` returns, and remembers each call. */
function stubModel(reply: Reply, provider: Partial<ReturnType<typeof defaultProviderSettings>> = {}) {
  const calls: ProviderCompletionInput[] = [];
  const dependencies: CharacterAssistantDependencies = {
    complete: async (input): Promise<ProviderCompletionResult> => {
      calls.push(input);
      const args = reply(input);
      return {
        message: {
          role: "assistant",
          content: null,
          toolCalls: [
            {
              id: "call-1",
              name: "submit_build_advice",
              arguments: typeof args === "string" ? args : JSON.stringify(args),
            },
          ],
        },
        usage: { promptTokens: 120, completionTokens: 40, totalTokens: 160 },
        model: { requestedModel: "fixture", responseModel: "fixture" },
      };
    },
    getProvider: async () => ({
      ...defaultProviderSettings(),
      baseUrl: "https://fixture.invalid/v1",
      model: "fixture",
      ...provider,
    }),
    getHarness: async () => defaultHarnessSettings(),
    now: () => new Date(),
  };
  return { calls, dependencies };
}

/** The fake provider's own walk: the first string enum under a `race` property of the proposal items. */
function raceEnum(input: ProviderCompletionInput): string[] {
  const item = (input.tools?.[0]?.parameters as any).properties.proposals.items;
  return item.properties.change.properties.selections.properties.race.enum as string[];
}

async function table(dependencies: CharacterAssistantDependencies) {
  const repo = createRepository();
  const campaign = repo.createCampaign("local-owner", { name: CAMPAIGN_NAME });
  repo.installSrdStarterCatalog("local-owner");
  repo.configureSrdStarterCatalog("local-owner", campaign.id, { expectedRevision: 0, idempotencyKey: "configure" });
  const db = getRepositoryDatabase();
  const join = (principal: string, role: "player" | "observer" | null) => {
    db.prepare("INSERT INTO principals(id,display_name,is_local) VALUES(?,?,0)").run(principal, principal);
    if (role)
      db.prepare("INSERT INTO campaign_memberships VALUES(?,?,?,?)").run(
        campaign.id,
        principal,
        role,
        new Date().toISOString(),
      );
  };
  join(PLAYER, "player");
  join(WATCHER, "observer");
  join(STRANGER, null);
  const persona = repo.createCharacter({
    name: "Wren Ashdown",
    age: 30,
    archetype: "Scout",
    boundaries: "",
    fictionalConfirmed: true,
  });
  const app = buildApp({ campaignRepositoryFactory: () => repo, characterAssistantDependencies: dependencies });
  const headers = (principal: string) => ({
    "content-type": "application/json",
    cookie: createSessionCookie(principal).split(";")[0]!,
  });
  const drafts = `/api/rpg/v1/campaigns/${campaign.id}/character-drafts`;
  const begun = await app.inject({
    method: "POST",
    url: drafts,
    headers: headers(PLAYER),
    payload: {
      personaId: persona.id,
      durability: "durable",
      allocation: {
        method: "standard-array",
        scores: { strength: 15, dexterity: 14, constitution: 13, intelligence: 12, wisdom: 10, charisma: 8 },
      },
      idempotencyKey: "begin",
    },
  });
  expect(begun.statusCode, begun.body).toBe(201);
  const draftId = begun.json().draft.id as string;
  let asked = 0;
  const ask = (
    message: string,
    options: { principal?: string; basedOnRevision?: number; idempotencyKey?: string; url?: string } = {},
  ) =>
    app.inject({
      method: "POST",
      url: options.url ?? `${drafts}/${draftId}/assistant-messages`,
      headers: headers(options.principal ?? PLAYER),
      payload: {
        basedOnRevision: options.basedOnRevision ?? 0,
        idempotencyKey: options.idempotencyKey ?? `ask-${++asked}`,
        message,
        history: [
          { role: "player", text: "Hello" },
          { role: "guide", text: "Hi! Ask me anything." },
        ],
      },
    });
  const read = () => app.inject({ method: "GET", url: `${drafts}/${draftId}`, headers: headers(PLAYER) });
  return { app, campaign, draftId, drafts, ask, read, headers };
}

describe("the build assistant", () => {
  it("grounds the model in the public draft only and returns a checked proposal it never applies", async () => {
    const model = stubModel((input) => ({
      answer: "For more staying power, try a dwarf.",
      proposals: [
        {
          title: "Become a dwarf",
          why: "Dwarves are hardy.",
          change: { selections: { race: raceEnum(input).find((value) => /dwarf/i.test(value)) } },
        },
      ],
    }));
    const t = await table(model.dependencies);
    const response = await t.ask("Make me tougher");
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({ basedOnRevision: 0, source: "model", droppedProposals: 0 });
    expect(body.answer).toBe("For more staying power, try a dwarf.");
    expect(body.proposals).toHaveLength(1);
    expect(body.proposals[0].proposalId).toMatch(/^[0-9a-f]{64}$/);
    expect(body.proposals[0].change.selections.race).toMatchObject({
      kind: "race",
      definitionId: "srd-5.1:race:dwarf",
    });
    expect(body.proposals[0].diff).toContainEqual(
      expect.objectContaining({ path: "selections.race", label: "Ancestry", before: null, after: "Dwarf" }),
    );
    // The draft engine's preview supplies the numbers: a dwarf adds two Constitution.
    expect(body.proposals[0].diff).toContainEqual(
      expect.objectContaining({ path: "finalScores.constitution", before: "13", after: "15" }),
    );

    expect(model.calls).toHaveLength(1);
    const [call] = model.calls;
    const prompt = call!.messages.map((message) => message.content ?? "").join("\n");
    for (const hidden of [PLAYER, "controllerPrincipalId", '"role"', CAMPAIGN_NAME, t.campaign.id, t.draftId])
      expect(prompt).not.toContain(hidden);
    expect(prompt).toContain("Wren Ashdown");
    expect(prompt).toContain("Make me tougher");
    expect(call!.toolChoice).toEqual({ name: "submit_build_advice" });
    expect(call!.parallelToolCalls).toBe(false);
    expect(call!.provider.samplers.maxTokens).toBeLessThanOrEqual(700);
    expect(call!.tools).toHaveLength(1);
    expect(call!.tools![0]!.parameters.additionalProperties).toBe(false);
    expect(JSON.stringify(call!.tools)).not.toContain('"strict"');

    // Nothing was applied.
    expect((await t.read()).json()).toMatchObject({ revision: 0, selections: { race: null } });
    await t.app.close();
  }, 60_000);

  it("drops forged ids, out-of-range scores and changes that change nothing", async () => {
    const model = stubModel(() => ({
      answer: "Some ideas.",
      proposals: [
        { title: "Forged", why: "x", change: { selections: { race: "srd-5.1:race:forged" } } },
        {
          title: "Huge",
          why: "x",
          change: {
            allocation: {
              method: "manual",
              scores: { strength: 25, dexterity: 14, constitution: 13, intelligence: 12, wisdom: 10, charisma: 8 },
            },
          },
        },
        {
          title: "Raw reference",
          why: "x",
          change: {
            selections: {
              race: { kind: "race", packId: "srd-5.1", packVersion: "9.9.9", definitionId: "srd-5.1:race:elf" },
            },
          },
        },
        {
          title: "Same",
          why: "x",
          change: {
            allocation: {
              method: "standard-array",
              scores: { strength: 15, dexterity: 14, constitution: 13, intelligence: 12, wisdom: 10, charisma: 8 },
            },
          },
        },
        { title: "Coins", why: "Gold to spend.", change: { selections: { starterGrant: "currency" } } },
      ],
    }));
    const t = await table(model.dependencies);
    const response = await t.ask("Give me options");
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json();
    expect(body.source).toBe("model");
    expect(body.proposals.map((proposal: { title: string }) => proposal.title)).toEqual(["Coins"]);
    expect(body.droppedProposals).toBe(3);
    await t.app.close();
  }, 60_000);

  it("refuses a stale revision, and hides the draft from observers and strangers", async () => {
    const model = stubModel(() => ({ answer: "Hi", proposals: [] }));
    const t = await table(model.dependencies);
    const stale = await t.ask("Hello", { basedOnRevision: 3 });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().code).toBe("CHARACTER_DRAFT_STALE");
    for (const principal of [WATCHER, STRANGER]) {
      const hidden = await t.ask("Hello", { principal });
      expect(hidden.statusCode, principal).toBe(404);
      expect(hidden.json().code).toBe("CHARACTER_DRAFT_NOT_FOUND");
    }
    const elsewhere = await t.ask("Hello", {
      url: `/api/rpg/v1/campaigns/other-campaign/character-drafts/${t.draftId}/assistant-messages`,
    });
    expect(elsewhere.statusCode).toBe(404);
    const query = await t.ask("Hello", { url: `${t.drafts}/${t.draftId}/assistant-messages?x=1` });
    expect(query.statusCode).toBe(400);
    const plain = await t.app.inject({
      method: "POST",
      url: `${t.drafts}/${t.draftId}/assistant-messages`,
      headers: { ...t.headers(PLAYER), "content-type": "text/plain" },
      payload: "hello",
    });
    expect(plain.statusCode).toBe(415);
    expect(model.calls).toHaveLength(0);
    await t.app.close();
  }, 60_000);

  it("limits a player to eight questions a minute with Retry-After", async () => {
    const model = stubModel(() => ({ answer: "Hi", proposals: [] }));
    const t = await table(model.dependencies);
    for (let index = 0; index < 8; index += 1) expect((await t.ask(`Question ${index}`)).statusCode).toBe(200);
    const limited = await t.ask("One more");
    expect(limited.statusCode).toBe(429);
    expect(limited.json().code).toBe("CHARACTER_ASSISTANT_RATE_LIMITED");
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    expect(model.calls).toHaveLength(8);
    await t.app.close();
  }, 60_000);

  it("replays the same question without a second completion and refuses a changed one", async () => {
    let count = 0;
    const model = stubModel(() => ({ answer: `Answer ${++count}`, proposals: [] }));
    const t = await table(model.dependencies);
    const first = await t.ask("What should I be?", { idempotencyKey: "same" });
    const again = await t.ask("What should I be?", { idempotencyKey: "same" });
    expect(first.statusCode).toBe(200);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(first.json());
    expect(model.calls).toHaveLength(1);
    const changed = await t.ask("Something else", { idempotencyKey: "same" });
    expect(changed.statusCode).toBe(409);
    expect(changed.json().code).toBe("CHARACTER_ASSISTANT_REPLAY_CONFLICT");
    expect(model.calls).toHaveLength(1);
    await t.app.close();
  }, 60_000);

  const fallbacks: [string, () => ReturnType<typeof stubModel>][] = [
    ["no provider", () => stubModel(() => ({ answer: "never", proposals: [] }), { baseUrl: "", model: "" })],
    [
      "a failing provider",
      () => {
        const model = stubModel(() => ({ answer: "never", proposals: [] }));
        model.dependencies.complete = async () => {
          throw new Error("provider down");
        };
        return model;
      },
    ],
    ["bad arguments", () => stubModel(() => "{not json")],
  ];
  it.each(fallbacks)(
    "falls back to the guide with %s",
    async (_name, make) => {
      const model = make();
      const t = await table(model.dependencies);
      const response = await t.ask("How do I survive longer?");
      expect(response.statusCode, response.body).toBe(200);
      const body = response.json();
      expect(body.source).toBe("guide");
      expect(body.proposals.length).toBeGreaterThan(0);
      expect(body.proposals[0].change.allocation.scores).toMatchObject({ constitution: 15, strength: 13 });
      expect(body.proposals[0].diff).toContainEqual(
        expect.objectContaining({ path: "allocation.scores.constitution", before: "13", after: "15" }),
      );
      const help = await t.ask("Hello there");
      expect(help.json()).toMatchObject({ source: "guide", proposals: [], droppedProposals: 0 });
      const quick = (await t.ask("Just pick for me")).json();
      expect(quick.source).toBe("guide");
      expect(quick.proposals).toHaveLength(1);
      expect(quick.proposals[0].change.selections.class).toMatchObject({ kind: "class" });
      const explained = (await t.ask("What does a wizard do?")).json();
      expect(explained.answer).toMatch(/^Wizard: /);
      await t.app.close();
    },
    60_000,
  );
});
