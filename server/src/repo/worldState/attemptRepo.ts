import type DatabaseDriver from "better-sqlite3";
import type { WorldEffect, WorldStateProjection, WorldSubjectKind } from "@velvet/contracts";
import { WorldAuthorizationError } from "../world/worldErrors.js";
import {
  applyWorldEffectsInTransaction,
  isMember,
  type ApplyWorldEffectsResult,
  type WorldStateDependencies,
} from "./worldEffects.js";
import { publicNameOf } from "./worldStateNames.js";

type Named = { id: string; name: string };
/** Identified entities the resolver may name in effects. Server-side only; never a player projection. */
export interface AttemptContext {
  currentLocation: Named | null;
  presentNpcs: Named[];
  reachableLocations: (Named & { routeId: string })[];
  actor: { id: string; name: string; items: (Named & { quantity: number })[] };
  activeClocks: (Named & { filled: number; segments: number; visibility: string })[];
}
export interface AttemptNarrationReceipt {
  summary: string;
  ruling: "automatic" | "check";
  check: {
    ability: string;
    skill: string | null;
    difficulty: string;
    dc: number;
    total: number;
    outcome: "success" | "failure";
  } | null;
  /** Player-safe summaries of committed effects. */
  effects: string[];
  /** Kinds of the committed effects that have a player-safe summary. */
  effectKinds: WorldEffect["kind"][];
  occurredAt: string;
}
export type AttemptPublicReceipt = Omit<AttemptNarrationReceipt, "effectKinds">;

export interface AttemptRepository {
  getActorWorldState(principalId: string, campaignId: string, sessionId: string, actorId: string): WorldStateProjection;
  getAttemptContext(principalId: string, turnId: string): AttemptContext | null;
  /** Applies fact.set effects only where no active fact exists; an existing fact is never superseded. */
  recordMinorFacts(
    principalId: string,
    input: { campaignId: string; sessionId: string; turnId: string; effects: readonly WorldEffect[] },
  ): ApplyWorldEffectsResult | null;
  getAttemptNarrationReceipt(
    principalId: string,
    campaignId: string,
    commandId: string,
  ): AttemptNarrationReceipt | null;
  getAttemptPublicReceipt(principalId: string, campaignId: string, commandId: string): AttemptPublicReceipt | null;
}

export function createAttemptRepository(
  db: DatabaseDriver.Database,
  deps: WorldStateDependencies,
  guard: () => void,
  getWorldStateForPrompt: (
    principalId: string,
    campaignId: string,
    sessionId: string,
    audience: "player",
    focus: { locationId: string | null; actorId: string | null },
  ) => WorldStateProjection,
): AttemptRepository {
  const locationOf = (campaignId: string, sessionId: string, actorId: string) =>
    (
      db
        .prepare(
          "SELECT location_id id FROM campaign_actor_locations_v28 WHERE campaign_id=? AND session_id=? AND actor_id=?",
        )
        .get(campaignId, sessionId, actorId) as { id: string } | undefined
    )?.id ?? null;
  const name = (campaignId: string, kind: WorldSubjectKind, id: string) =>
    publicNameOf(db, campaignId, kind, id)?.name ?? "unknown";

  function getAttemptNarrationReceipt(
    principalId: string,
    campaignId: string,
    commandId: string,
  ): AttemptNarrationReceipt | null {
    guard();
    const row = db
      .prepare(
        `SELECT result_json json,committed_at at FROM turn_attempt_executions
        WHERE campaign_id=? AND command_id=? AND state='committed'`,
      )
      .get(campaignId, commandId) as { json: string; at: string } | undefined;
    if (!row) return null;
    if (!isMember(db, principalId, campaignId)) throw new WorldAuthorizationError("campaign membership is required");
    const stored = JSON.parse(row.json) as {
      result: Pick<AttemptNarrationReceipt, "summary" | "ruling" | "check">;
      applied: ApplyWorldEffectsResult["applied"];
    };
    const visible = stored.applied.filter((entry) => entry.summary !== null);
    return {
      summary: stored.result.summary,
      ruling: stored.result.ruling,
      check: stored.result.check,
      effects: visible.map((entry) => entry.summary!),
      effectKinds: visible.map((entry) => entry.effect.kind),
      occurredAt: row.at,
    };
  }

  return {
    getActorWorldState(principalId, campaignId, sessionId, actorId) {
      guard();
      return getWorldStateForPrompt(principalId, campaignId, sessionId, "player", {
        actorId,
        locationId: locationOf(campaignId, sessionId, actorId),
      });
    },
    getAttemptContext(principalId, turnId) {
      guard();
      const turn = db
        .prepare("SELECT campaign_id campaignId,session_id sessionId,actor_id actorId FROM adventure_turns WHERE id=?")
        .get(turnId) as { campaignId: string; sessionId: string; actorId: string } | undefined;
      if (!turn || !isMember(db, principalId, turn.campaignId)) return null;
      const { campaignId, sessionId, actorId } = turn;
      const locationId = locationOf(campaignId, sessionId, actorId);
      const present = db
        .prepare(
          `SELECT npc_id id FROM campaign_npc_presence_v43 WHERE campaign_id=? AND session_id=? AND state='present'
          AND location_id=? ORDER BY npc_id LIMIT 24`,
        )
        .all(campaignId, sessionId, locationId) as { id: string }[];
      const routes = db
        .prepare(
          `SELECT connection_id routeId,to_location_id id FROM campaign_location_connections_v28
          WHERE campaign_id=? AND from_location_id=? AND visibility<>'gm' ORDER BY connection_id LIMIT 24`,
        )
        .all(campaignId, locationId) as { routeId: string; id: string }[];
      const items = db
        .prepare(
          `SELECT entry_id id,quantity FROM rpg_inventory_entries_v25 WHERE campaign_id=? AND actor_id=?
          ORDER BY entry_id LIMIT 60`,
        )
        .all(campaignId, actorId) as { id: string; quantity: number }[];
      return {
        currentLocation: locationId ? { id: locationId, name: name(campaignId, "location", locationId) } : null,
        presentNpcs: present.map(({ id }) => ({ id, name: name(campaignId, "npc", id) })),
        reachableLocations: routes.flatMap(({ id, routeId }) => {
          const place = publicNameOf(db, campaignId, "location", id);
          return place && !place.hidden ? [{ id, routeId, name: place.name }] : [];
        }),
        actor: {
          id: actorId,
          name: name(campaignId, "actor", actorId),
          items: items.map(({ id, quantity }) => ({ id, quantity, name: name(campaignId, "item", id) })),
        },
        activeClocks: db
          .prepare(
            `SELECT clock_id id,name,filled,segments,visibility FROM world_clocks
            WHERE campaign_id=? AND status='active' ORDER BY rowid DESC LIMIT 12`,
          )
          .all(campaignId) as AttemptContext["activeClocks"],
      };
    },
    recordMinorFacts(principalId, input) {
      guard();
      return db
        .transaction(() => {
          const key = `reconcile:${input.turnId}`;
          if (
            db
              .prepare("SELECT 1 FROM world_effect_commands WHERE campaign_id=? AND idempotency_key=?")
              .get(input.campaignId, key)
          )
            return null;
          const known = db.prepare(
            `SELECT 1 FROM world_facts WHERE campaign_id=? AND subject_kind=? AND subject_id=? AND predicate=?
            AND superseded_at IS NULL`,
          );
          const seen = new Set<string>();
          const effects = input.effects.slice(0, 4).filter((effect) => {
            if (effect.kind !== "fact.set") return false;
            const identity = `${effect.subjectKind}\0${effect.subjectId}\0${effect.predicate}`;
            if (seen.has(identity)) return false;
            seen.add(identity);
            return !known.get(input.campaignId, effect.subjectKind, effect.subjectId, effect.predicate);
          });
          if (effects.length === 0) return null;
          return applyWorldEffectsInTransaction(db, deps, principalId, {
            campaignId: input.campaignId,
            sessionId: input.sessionId,
            actorId: null,
            origin: "reconcile",
            sourceId: input.turnId,
            idempotencyKey: key,
            effects,
          });
        })
        .immediate();
    },
    getAttemptNarrationReceipt,
    getAttemptPublicReceipt(principalId, campaignId, commandId) {
      const receipt = getAttemptNarrationReceipt(principalId, campaignId, commandId);
      if (!receipt) return null;
      const { effectKinds: _kinds, ...visible } = receipt;
      return visible;
    },
  };
}
