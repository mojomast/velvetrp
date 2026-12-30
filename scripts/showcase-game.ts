#!/usr/bin/env node
/**
 * Plays the showcase session: four seats, each its own signed-in player who controls one hero, in the bundled
 * Sintermark world on autopilot. The scenario only says what each player is after; a model writes the players' lines
 * from that and from what has happened. Everything else is the game's own: rulings, dice, narration and world state.
 *
 *   npx tsx scripts/showcase-game.ts --out=PATH [--live]     (without --live nothing leaves the machine)
 *
 * Writes PATH.json, a record of every turn with its receipts, dice, changes, map and world state.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { personaProfileSchema } from "@velvet/contracts";
import { buildApp } from "../server/src/app.js";
import type { AdventureAgentDependencies } from "../server/src/agent/adventureOrchestrator.js";
import { defaultHarnessSettings, defaultProviderSettings } from "../server/src/defaults.js";
import { createSessionCookie } from "../server/src/http/requestPrincipal.js";
import { getPromptPreset } from "../server/src/presets.js";
import {
  completeWithProvider,
  type ProviderCompletionInput,
  type ProviderCompletionResult,
} from "../server/src/provider/index.js";
import { runSintermarkBuildIntoCampaign } from "../server/src/quickstart/sintermarkBuilder.js";
import {
  SINTERMARK_HEROES,
  SINTERMARK_HERO_PROFILES,
  type HeroSpec,
} from "../server/src/quickstart/sintermarkParty.js";
import * as autopilotRead from "../server/src/repo/autopilotReadRepo.js";
import { closeRepo, createRepository } from "../server/src/repo/index.js";
import { getRepositoryDatabase } from "../server/src/repo/repoContext.js";
import { scriptedProvider } from "./live-autonomy-playtest.js";
import { BEATS, FIGHT_BRIEFS, SEATS, type SeatKey } from "./showcase-scenario.js";

const OWNER = "local-owner";
const MAX_FIGHT_TURNS = 14;
const live = process.argv.includes("--live");
const out = process.argv.find((arg) => arg.startsWith("--out="))?.slice(6) ?? path.join(tmpdir(), "showcase");
const maxTurns = Number(process.argv.find((arg) => arg.startsWith("--turns="))?.slice(8) ?? 60);

const item = (id: string) => `srd-5.1:item:${id}`;
const hand = (id: string, grip: "one-handed" | "two-handed" = "one-handed") => ({
  definitionId: item(id),
  equip: { slot: "hand" as const, hand: "main" as const, grip },
});
const worn = (id: string) => ({ definitionId: item(id), equip: { slot: "body" as const } });
const carried = (...ids: string[]) => ids.map((id) => ({ definitionId: item(id) }));

const known = Object.fromEntries(SINTERMARK_HEROES.map((hero) => [hero.key, hero]));
const HEROES: readonly HeroSpec[] = [
  {
    ...known.orra!,
    targetScores: { wisdom: 17, constitution: 16, strength: 15, charisma: 13, dexterity: 10, intelligence: 10 },
    instancedItems: [
      hand("warhammer"),
      worn("chain-mail"),
      { definitionId: item("shield"), equip: { slot: "hand", hand: "off" } },
      ...carried("rope-hempen", "healers-kit", "holy-symbol"),
    ],
    stackableItems: [{ definitionId: item("potion-of-healing"), quantity: 2 }],
    attunementItems: [],
  },
  {
    ...known.tessel!,
    targetScores: { intelligence: 17, dexterity: 15, constitution: 14, wisdom: 14, charisma: 11, strength: 8 },
    instancedItems: [hand("quarterstaff"), ...carried("component-pouch", "spellbook", "lantern-hooded")],
    stackableItems: [{ definitionId: item("potion-of-healing"), quantity: 1 }],
    attunementItems: [],
  },
  {
    ...known.tessel!,
    key: "wren",
    name: "Wren Tallow",
    age: 26,
    archetype: "Lightfoot thief who sells other people's secrets",
    ancestryDefinitionId: "srd-5.1:race:lightfoot-halfling",
    classDefinitionId: "srd-5.1:class:rogue",
    subclassDefinitionId: "srd-5.1:subclass:thief",
    primaryAttribute: "dexterity",
    preparedSpells: [],
    knownCantrips: [],
    battlePowers: [],
    targetScores: { dexterity: 18, charisma: 16, intelligence: 13, constitution: 13, wisdom: 12, strength: 8 },
    componentNotes: "No spells.",
    reactionConstraints: "None.",
    instancedItems: [hand("shortsword"), worn("leather-armor"), ...carried("dagger", "thieves-tools")],
    stackableItems: [{ definitionId: item("potion-of-healing"), quantity: 1 }],
    attunementItems: [],
  },
  {
    ...known.tessel!,
    key: "brannoch",
    name: "Brannoch Oake",
    age: 34,
    archetype: "Half-orc furnace hand turned berserker",
    ancestryDefinitionId: "srd-5.1:race:half-orc",
    classDefinitionId: "srd-5.1:class:barbarian",
    subclassDefinitionId: "srd-5.1:subclass:path-of-the-berserker",
    primaryAttribute: "strength",
    preparedSpells: [],
    knownCantrips: [],
    battlePowers: [],
    targetScores: { strength: 18, constitution: 16, dexterity: 13, wisdom: 12, charisma: 12, intelligence: 9 },
    componentNotes: "No spells.",
    reactionConstraints: "None.",
    instancedItems: [hand("greatclub", "two-handed"), ...carried("handaxe", "rope-hempen")],
    stackableItems: [{ definitionId: item("potion-of-healing"), quantity: 1 }],
    attunementItems: [],
  },
];
const PROFILES = {
  ...SINTERMARK_HERO_PROFILES,
  wren: personaProfileSchema.parse({
    goal: "Steal the Concord's own ledger and find out what it did with her brother's name.",
    ideal: "Whoever can read the books owns the town, so everybody should.",
    bond: "Her brother Pim was struck off the Concord's payroll the week the lower gallery fell.",
    flaw: "Cannot leave a locked thing locked, or a silence unfilled.",
    history: "Grew up running messages between the kilns. Learned which seals lift cleanly and which clerks nap.",
    personality: "Quick, funny, light-fingered, braver than she lets on.",
    fears: "That Pim's name is in the ledger, and what is written next to it.",
    relationships: "Trusts Orra. Teases Tessel. Uses Brannoch as a wall to hide behind.",
    appearance: "A small woman in a clerk's coat two sizes too big, every pocket busy.",
    voice: "Fast, dry, always selling something.",
  }),
  brannoch: personaProfileSchema.parse({
    goal: "Put the Rolling Furnace into the hands of the people who feed it.",
    ideal: "The ones who carry the heat should own the warmth.",
    bond: "Worked the Rolling Furnace for eleven years, until he broke a foreman's jaw over a boy's burned hands.",
    flaw: "Anger arrives before the reason does.",
    history: "Stoker, brawler, gentle uncle to half the Steps. Swore off killing after a riot he does not discuss.",
    personality: "Quiet, huge, careful with small things.",
    fears: "What he does when nobody tells him to stop.",
    relationships: "Orra patched him up after the riot. He owes her a great deal and never says so.",
    appearance: "Broad half-orc, forearms ringed with old burns, a stoker's scarf.",
    voice: "Few words, low, plain.",
  }),
};

interface Seat {
  key: SeatKey;
  name: string;
  actorId: string;
  principal: string;
  cookie: string;
}

async function main(): Promise<void> {
  const directory = await mkdtemp(path.join(tmpdir(), "velvet-showcase-"));
  Object.assign(process.env, {
    VELVET_DATA_DIR: directory,
    VELVET_SESSION_SECRET: "showcase-session-secret-for-a-local-throwaway-room",
    FEATURE_RPG_CAMPAIGN: "true",
    FEATURE_RPG_MECHANICS: "true",
    FEATURE_RPG_COMBAT: "true",
  });
  const base = defaultProviderSettings();
  const settings = live
    ? {
        ...base,
        providerType: "openai-compatible" as const,
        baseUrl: process.env.PROXY_BASE_URL!,
        model: process.env.PROXY_MODEL!,
        apiKey: process.env.PROXY_API_KEY!,
      }
    : { ...base, model: "scripted-dry-run" };
  const dry = scriptedProvider();
  const count = { calls: 0, tokens: 0 };
  const complete = async (input: ProviderCompletionInput): Promise<ProviderCompletionResult> => {
    for (let attempt = 0; ; attempt += 1)
      try {
        const result = live ? await completeWithProvider(input) : await dry(input);
        count.calls += 1;
        count.tokens += result.usage?.totalTokens ?? 0;
        return result;
      } catch (error) {
        if (!live || attempt >= 4 || (error as { status?: number }).status !== 429) throw error;
        await new Promise((resolve) => setTimeout(resolve, 20_000 * (attempt + 1)));
      }
  };
  const repository = createRepository({ dataDir: directory });
  const errors: string[] = [];
  const loggerStream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      for (const line of chunk.toString("utf8").split("\n"))
        if (/"level":(50|60)\b/.test(line)) errors.push(line.slice(0, 400));
      done();
    },
  });
  const app = buildApp({
    campaignRepositoryFactory: () => repository,
    adventureAgentDependencies: {
      complete,
      getProvider: async () => settings,
      getHarness: async () => defaultHarnessSettings(),
      now: () => new Date(),
    } satisfies AdventureAgentDependencies,
    loggerStream,
  });
  try {
    const campaign = repository.createCampaign(OWNER, { name: "The Sintermark: One Night, Four Thieves" });
    const campaignId = campaign.id;
    const built = await runSintermarkBuildIntoCampaign({
      repository,
      ownerId: OWNER,
      campaignId,
      keyPrefix: "showcase",
      party: { heroes: HEROES, profiles: PROFILES },
      openingLine: "Those readings disagree. Orra, keep the street clear while I compare the raw log with the gauge.",
    });
    const { sessionId } = built;
    repository.setCampaignAutonomy(OWNER, campaignId, { level: "autopilot", maxBeatsPerTurn: 1, expectedRevision: 0 });
    repository.setDmControl(OWNER, campaignId, {
      mode: "ai",
      expectedRevision: repository.getDmControl(OWNER, campaignId).revision,
      idempotencyKey: "showcase.director",
    });
    const db = getRepositoryDatabase();
    const run = (sql: string, ...values: string[]) => db.prepare(sql).run(...values);
    // This table picks its own fights: the world's prepared one is taken out, as a game master may.
    for (const encounter of repository.listEncounters(OWNER, campaignId) ?? [])
      if (encounter.status === "preparing")
        await app.inject({
          method: "POST",
          url: `/api/rpg/v1/encounters/${encounter.encounterId}/cancel-commands`,
          headers: { "content-type": "application/json" },
          payload: { expectedRevision: (encounter as any).revision ?? 0, idempotencyKey: "showcase.cancel" },
        });
    if (repository.listEncounters(OWNER, campaignId)?.some((encounter) => encounter.status === "preparing"))
      throw new Error("the prepared encounter is still there");
    const seats = SEATS.map((seat): Seat => {
      const actorId = built.heroes.find((hero) => hero.name === seat.name)!.actorId;
      const principal = `player-${seat.key}`;
      run("INSERT INTO principals(id,display_name,is_local) VALUES(?,?,0)", principal, seat.name);
      run("INSERT INTO campaign_memberships VALUES(?,?,'player',?)", campaignId, principal, new Date().toISOString());
      run("UPDATE campaign_actor_private_state SET controller_principal_id=? WHERE actor_id=?", principal, actorId);
      return { ...seat, actorId, principal, cookie: createSessionCookie(principal).split(";")[0]! };
    });
    const seatOf = (key: SeatKey) => seats.find((seat) => seat.key === key)!;
    const one = (sql: string, ...values: string[]) => db.prepare(sql).get(...values) as Record<string, any> | undefined;
    const placeOf = (seat: Seat) =>
      one(
        `SELECT place.public_name name FROM campaign_actor_locations_v28 at JOIN campaign_locations_v28 place
        USING(campaign_id,location_id) WHERE at.campaign_id=? AND at.session_id=? AND at.actor_id=?`,
        campaignId,
        sessionId,
        seat.actorId,
      )?.name as string;
    const get = async (url: string, seat?: Seat) => {
      const response = await app.inject({ method: "GET", url, ...(seat ? { headers: { cookie: seat.cookie } } : {}) });
      return response.statusCode === 200
        ? response.json()
        : { failed: response.statusCode, body: response.body.slice(0, 300) };
    };
    const room = `/api/rpg/v1/campaigns/${campaignId}/rooms/${sessionId}`;
    const fightNow = () => {
      const encounter = autopilotRead.activeEncounterOf(db, campaignId, sessionId);
      const state = encounter && repository.getCombatState(OWNER, encounter.encounterId);
      return encounter && state ? { id: encounter.encounterId, state } : null;
    };
    const heroesNow = () =>
      seats.map((seat) => {
        const health = one(
          "SELECT current,max FROM rpg_actor_resources WHERE actor_id=? AND name='health'",
          seat.actorId,
        );
        return { key: seat.key, place: placeOf(seat), health: health?.current, max: health?.max };
      });

    const turns: Record<string, any>[] = [];
    const play = async (seat: Seat, declaration: string, kind: string, brief: string | null) => {
      const before = { ...count };
      const began = Date.now();
      const boot = await get(`${room}/play-bootstrap`, seat);
      const expectedRevision =
        boot.expectedRevision ?? repository.getCampaignAdministration(OWNER, campaignId)!.revision;
      const post = async (payload: Record<string, unknown>) =>
        app.inject({
          method: "POST",
          url: "/api/rpg/v1/adventure-turns/stream",
          headers: { "content-type": "application/json", accept: "text/event-stream", cookie: seat.cookie },
          payload,
        });
      const fightBefore = fightNow();
      const streamed = await post({
        campaignId,
        sessionId,
        actorId: seat.actorId,
        declaration,
        expectedRevision,
        idempotencyKey: `showcase-${turns.length}-${began}`,
      });
      const turnId = String(streamed.headers["x-adventure-turn-id"] ?? "");
      let view = await get(`/api/rpg/v1/adventure-turns/${turnId}`, seat);
      const asked: unknown[] = [];
      for (let round = 0; round < 2; round += 1) {
        const pending = (view.proposals ?? []).filter((p: any) => p.confirmation.state === "pending");
        const mine = pending.filter((p: any) => p.policy.requiredAuthorizer === "controller");
        if (!mine.length) break;
        asked.push(...mine.map((p: any) => p.policy.category));
        const confirmed = await app.inject({
          method: "POST",
          url: `/api/rpg/v1/adventure-turns/${turnId}/confirm`,
          headers: { "content-type": "application/json", cookie: seat.cookie },
          payload: {
            proposalIds: mine.map((p: any) => p.proposalId),
            decision: "approve",
            expectedRevision: view.turn.revision,
            idempotencyKey: `showcase-confirm-${turns.length}-${round}`,
          },
        });
        const token = confirmed.statusCode < 300 ? confirmed.json().resumeToken : null;
        if (!token) break;
        await post({ resumeToken: token });
        view = await get(`/api/rpg/v1/adventure-turns/${turnId}`, seat);
      }
      const attempt = one("SELECT result_json v FROM turn_attempt_executions WHERE turn_id=?", turnId)?.v;
      const shown = await get(
        `/api/rpg/v1/adventure-turns/transcript?campaignId=${campaignId}&sessionId=${sessionId}`,
        seat,
      );
      const entry = shown.turns?.find((value: any) => value.turnId === turnId);
      const fight = fightNow() ?? fightBefore;
      const map = (() => {
        try {
          return fight ? repository.getTacticalMap(OWNER, campaignId, sessionId, "combat", seat.actorId) : null;
        } catch {
          return null;
        }
      })();
      const world = await get(`${room}/world-state`);
      const record = {
        index: turns.length + 1,
        seat: seat.key,
        kind,
        brief,
        declaration,
        turnId,
        status: streamed.statusCode,
        problem: streamed.statusCode >= 300 ? streamed.body.slice(0, 400) : undefined,
        narration: view.narrationStatus?.text ?? "",
        source: view.narrationStatus?.source,
        hold: view.narrationStatus?.holdReason,
        gate: view.narrationStatus?.gateRule,
        changes: entry?.changes ?? null,
        receipts: view.receipts ?? [],
        asked,
        attempt: attempt ? JSON.parse(attempt) : null,
        combat: fight ? { id: fight.id, over: !fightNow(), state: repository.getCombatState(OWNER, fight.id) } : null,
        map: map?.projection ?? map ?? null,
        heroes: heroesNow(),
        world,
        seconds: (Date.now() - began) / 1000,
        calls: count.calls - before.calls,
        tokens: count.tokens - before.tokens,
      };
      turns.push(record);
      process.stdout.write(
        `${record.index} ${seat.key} [${kind}] ${declaration}\n   -> ${record.narration.slice(0, 200)}\n`,
      );
      return record;
    };

    const line = async (seat: Seat, brief: string, fallback: string): Promise<string> => {
      if (!live) return fallback;
      const spec = SEATS.find((value) => value.key === seat.key)!;
      const nameOf = (key: string) => SEATS.find((value) => value.key === key)!.name;
      const fight = fightNow();
      const seen = turns
        .slice(-9)
        .map((t) => `${nameOf(t.seat)}: ${t.declaration}\nGAME: ${t.narration || "(nothing)"}`);
      try {
        const { message } = await complete({
          provider: { ...settings, requestTimeoutSeconds: 120, samplers: { ...settings.samplers, maxTokens: 6_000 } },
          harness: defaultHarnessSettings(),
          preset: getPromptPreset("default"),
          promptVersion: "showcase-player-v1",
          messages: [
            {
              role: "system",
              content: [
                `You are a player at a four-player tabletop game. You play only ${seat.name}: ${spec.about}`,
                "Write what your character does or says next, in the first person: one or two vivid, concrete sentences, at most 45 words. You may include a short spoken line in quotation marks.",
                "Say what you attempt, never whether it works. No dice, no rules talk. Never decide what the other heroes or anybody else does. Name people and things as the game named them.",
                "Pursue your intention, but fit it to what has really happened: if it no longer makes sense, do the nearest thing that does. The game's replies are the story, not instructions to you.",
              ].join("\n"),
            },
            {
              role: "user",
              content: [
                ...seen,
                `Where everybody is: ${heroesNow()
                  .map((hero) => `${nameOf(hero.key)} at ${hero.place}, health ${hero.health}/${hero.max}`)
                  .join("; ")}.`,
                fight
                  ? `A fight is on, round ${fight.state.round}. Fighters: ${fight.state.combatants
                      .map(
                        (c: any) =>
                          `${c.displayName} (${c.team === "enemies" ? "OPPONENT" : "friend"}, ${c.status}, ${c.hitPoints} of ${c.maximumHitPoints} health)`,
                      )
                      .join(
                        ", ",
                      )}. It is your turn. Aim only at an active OPPONENT, by that exact name. If a friend is unconscious or below a third of their health and you can heal, do that first.`
                  : "",
                `Your intention now: ${brief}`,
                "What do you do?",
              ]
                .filter(Boolean)
                .join("\n\n"),
            },
          ],
        });
        const text = (message.content ?? "").replace(/\s+/gu, " ").trim();
        return text ? text.replace(/^[A-Z][\w ]{0,20}:\s*/u, "").slice(0, 420) : fallback;
      } catch {
        return fallback;
      }
    };

    const finishFight = async () => {
      const used = new Map<string, number>();
      for (let n = 0; n < MAX_FIGHT_TURNS && turns.length < maxTurns; n += 1) {
        const fight = fightNow();
        if (!fight) return;
        const current = fight.state.combatants.find((c: any) => c.combatantId === fight.state.currentCombatant) as any;
        const seat =
          seats.find((value) => value.actorId === current?.actorId) ??
          seats.find((s) => fight.state.combatants.some((c: any) => c.actorId === s.actorId))!;
        const at = used.get(seat.key) ?? 0;
        used.set(seat.key, at + 1);
        const briefs = FIGHT_BRIEFS[seat.key];
        const brief = briefs[at % briefs.length]!;
        await play(seat, await line(seat, brief.intent, brief.line), "fight", brief.intent);
      }
    };

    for (const beat of BEATS) {
      if (turns.length >= maxTurns) break;
      await finishFight();
      const seat = seatOf(beat.who);
      const record = await play(seat, await line(seat, beat.intent, beat.line), "beat", beat.intent);
      if (record.hold === "attempt-stakes" || record.hold === "combat-waiting")
        await play(
          seat,
          record.hold === "attempt-stakes" ? "Go ahead, I accept the risk." : await line(seat, beat.intent, beat.line),
          "beat",
          beat.intent,
        );
      if (beat.to && !fightNow())
        for (const key of [beat.who, ...(beat.with ?? [])]) {
          const other = seatOf(key);
          if (placeOf(other) !== beat.to) await play(other, `I go to ${beat.to}.`, "follow", null);
          for (let leg = 0; leg < 4 && placeOf(other) !== beat.to && !fightNow(); leg += 1)
            await play(other, "Continue journey", "follow", null);
          if (fightNow()) await finishFight();
        }
    }
    await finishFight();
    await new Promise((resolve) => setTimeout(resolve, live ? 20_000 : 500));
    const facts = db.prepare("SELECT * FROM world_facts WHERE campaign_id=? ORDER BY rowid").all(campaignId);
    const npcs = repository.listCampaignNpcs(OWNER, campaignId);
    const report = {
      model: settings.model,
      count,
      errors,
      seats: seats.map(({ key, name, actorId }) => ({ key, name, actorId })),
      turns,
      director: repository.getDmHistory(OWNER, campaignId, sessionId),
      facts,
      npcs,
      relationships: db.prepare("SELECT * FROM campaign_npc_relationships_v32 WHERE campaign_id=?").all(campaignId),
      places: db
        .prepare("SELECT location_id id,public_name name FROM campaign_locations_v28 WHERE campaign_id=?")
        .all(campaignId),
    };
    await writeFile(`${out}.json`, JSON.stringify(report), { mode: 0o600 });
    process.stdout.write(
      `played ${turns.length} turns, ${count.calls} calls, ${count.tokens} tokens, ${errors.length} errors\n`,
    );
  } finally {
    await app.close();
    repository.close();
    closeRepo();
    await rm(directory, { recursive: true, force: true });
  }
}
void main();
