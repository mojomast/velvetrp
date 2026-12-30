/**
 * What the time of day means for one room: who is in bed, which shops are shut, and when to say the light has
 * changed. Autonomous campaigns only; everywhere else each question is answered as if it were always day.
 */
import type DatabaseDriver from "better-sqlite3";
import type { AttemptRuling, WorldEffect, WorldTime } from "@velvet/contracts";
import { isAutonomousCampaign } from "../encounter/enemyTactics.js";
import { keepsNightHours, nightCheck, phaseLine, timeOfDay, waitMinutes } from "./dayNight.js";
import { followersOf } from "./partyFollowers.js";
import { activePlans } from "./plans.js";
import { elapsedMinutes, type AppliedWorldEffect } from "./worldEffects.js";

export const worldTimeOf = (db: DatabaseDriver.Database, campaignId: string, sessionId: string): WorldTime | null =>
  isAutonomousCampaign(db, campaignId) ? timeOfDay(elapsedMinutes(db, campaignId, sessionId)) : null;

const isNight = (db: DatabaseDriver.Database, campaignId: string, sessionId: string): boolean =>
  worldTimeOf(db, campaignId, sessionId)?.phase === "night";

/** The words that say what somebody does for a living: their name, their role and the shop they keep. */
const npcWords = (db: DatabaseDriver.Database, campaignId: string, npcId: string): string[] => {
  const row = db
    .prepare(
      `SELECT npc.public_name name,persona.archetype role,shop.name shop,EXISTS(
        SELECT 1 FROM campaign_generation_accepted_artifacts_v52 made WHERE made.campaign_id=npc.campaign_id
          AND made.server_resource_id=npc.npc_id AND made.artifact_key LIKE 'ff-npc-%') improvised
      FROM campaign_npcs_v28 npc JOIN characters persona ON persona.id=npc.persona_id
      LEFT JOIN campaign_npc_shop_bindings_v57 binding ON binding.campaign_id=npc.campaign_id AND binding.npc_id=npc.npc_id
      LEFT JOIN rpg_shop_definitions_v25 shop ON shop.campaign_id=binding.campaign_id AND shop.shop_id=binding.shop_id
      WHERE npc.campaign_id=? AND npc.npc_id=?`,
    )
    .get(campaignId, npcId) as { name: string; role: string; shop: string | null; improvised: number } | undefined;
  // Somebody the story brought in is up: they were met doing something.
  if (!row || row.improvised) return ["guard"];
  return [row.name, row.role, row.shop ?? ""];
};

/** Which of the people here are asleep. Nobody is moved: they are only in bed. */
export function sleepers(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  npcIds: readonly string[],
): ReadonlySet<string> {
  const fighting = db
    .prepare("SELECT 1 FROM encounter WHERE campaign_id=? AND session_id=? AND status='active'")
    .get(campaignId, sessionId);
  if (fighting || !isNight(db, campaignId, sessionId)) return new Set();
  const up = new Set([
    ...followersOf(db, campaignId).map((npc) => npc.id),
    ...activePlans(db, campaignId).map((plan) => plan.text.npcId),
    ...(
      db
        .prepare(
          "SELECT entity_id id FROM world_entity_status WHERE campaign_id=? AND entity_kind='npc' AND status='captured'",
        )
        .all(campaignId) as { id: string }[]
    ).map((row) => row.id),
  ]);
  return new Set(npcIds.filter((id) => !up.has(id) && !keepsNightHours(...npcWords(db, campaignId, id))));
}

/** Whether trading with this shop now means knocking somebody up. */
export function shopShut(db: DatabaseDriver.Database, campaignId: string, sessionId: string, shopId: string): boolean {
  if (!isNight(db, campaignId, sessionId)) return false;
  const rows = db
    .prepare(
      `SELECT shop.name shop,npc.public_name keeper,persona.archetype role FROM rpg_shop_definitions_v25 shop
      LEFT JOIN campaign_npc_shop_bindings_v57 binding ON binding.campaign_id=shop.campaign_id AND binding.shop_id=shop.shop_id
      LEFT JOIN campaign_npcs_v28 npc ON npc.campaign_id=binding.campaign_id AND npc.npc_id=binding.npc_id
      LEFT JOIN characters persona ON persona.id=npc.persona_id WHERE shop.campaign_id=? AND shop.shop_id=?`,
    )
    .all(campaignId, shopId) as { shop: string; keeper: string | null; role: string | null }[];
  return !rows.some((row) => keepsNightHours(row.shop, row.keeper ?? "", row.role ?? ""));
}

/** Whether a stored purchase was quoted at the night price, which the player is asked about first. */
export function afterHoursPurchase(db: DatabaseDriver.Database, turnId: string, candidateId: string): boolean {
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM adventure_commerce_candidates_v57 WHERE turn_id=? AND candidate_id=?
        AND json_extract(private_json,'$.afterHours')=1`,
      )
      .get(turnId, candidateId),
  );
}

/** A ruled check as the dark leaves it, with the few words that tell the player. */
export function inTheDark(
  db: DatabaseDriver.Database,
  turn: { campaignId: string; sessionId: string; declaration: string },
  check: NonNullable<AttemptRuling["check"]>,
  locationId: string | null,
): { check: NonNullable<AttemptRuling["check"]>; note: string | null } {
  const plain = { check, note: null };
  if (!isNight(db, turn.campaignId, turn.sessionId)) return plain;
  const place = db
    .prepare(
      "SELECT public_name name,public_description about FROM campaign_locations_v28 WHERE campaign_id=? AND location_id=?",
    )
    .get(turn.campaignId, locationId) as { name: string; about: string | null } | undefined;
  const dark = nightCheck(check, turn.declaration, [place?.name ?? "", place?.about ?? ""]);
  return dark ? { check: { ...check, mode: dark.mode }, note: dark.note } : plain;
}

/**
 * The time a declared wait passes, worked out here because the model is bad at the sum. Only when the ruling lets
 * the act pass time, or simply lets it happen.
 */
export function declaredWait(
  db: DatabaseDriver.Database,
  turn: { campaignId: string; sessionId: string; declaration: string },
  ruling: AttemptRuling,
  chosen: readonly WorldEffect[],
): WorldEffect | null {
  if (!isAutonomousCampaign(db, turn.campaignId)) return null;
  if (ruling.kind !== "automatic" && !chosen.some((effect) => effect.kind === "time.advance")) return null;
  const minutes = waitMinutes(turn.declaration, elapsedMinutes(db, turn.campaignId, turn.sessionId));
  return minutes === null ? null : { kind: "time.advance", minutes };
}

/** The line owed for time that has passed since `before`, in an autonomous campaign. */
export const daylightSince = (
  db: DatabaseDriver.Database,
  campaignId: string,
  before: number,
  after: number,
): string | null => (isAutonomousCampaign(db, campaignId) ? phaseLine(before, after) : null);

/** Adds "Night falls" to what a world command changed, when it is the one that passed the time. */
export function tellDaylight(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  before: number,
  applied: AppliedWorldEffect[],
): void {
  const after = elapsedMinutes(db, campaignId, sessionId);
  const line = daylightSince(db, campaignId, before, after);
  if (line)
    applied.push({
      effect: { kind: "time.advance", minutes: Math.min(DAY_MINUTES, Math.max(1, after - before)) },
      summary: line,
    });
}
const DAY_MINUTES = 1440;

/** The same line for travel and rests, which keep their own record of the time they took. */
export function daylightOfCommands(
  db: DatabaseDriver.Database,
  campaignId: string,
  commandIds: readonly string[],
): string | null {
  if (!commandIds.length) return null;
  const marks = commandIds.map(() => "?").join(",");
  const span = db
    .prepare(
      `SELECT min(before) before,max(after) after FROM (
        SELECT elapsed_after-elapsed_minutes before,elapsed_after after FROM world_travel_elapsed_v60
          WHERE campaign_id=? AND command_id IN (${marks})
        UNION ALL
        SELECT elapsed.elapsed_before,elapsed.elapsed_after FROM rpg_rest_elapsed_v60 elapsed
          JOIN rpg_rest_receipts_v25 rest ON rest.receipt_id=elapsed.rest_id
          WHERE elapsed.campaign_id=? AND rest.command_id IN (${marks}))`,
    )
    .get(campaignId, ...commandIds, campaignId, ...commandIds) as { before: number | null; after: number | null };
  return span.before === null || span.after === null ? null : daylightSince(db, campaignId, span.before, span.after);
}
