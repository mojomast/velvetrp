import type DatabaseDriver from "better-sqlite3";
import {
  CHARACTER_BUILDER_ATTRIBUTE_IDS,
  CHARACTER_BUILDER_POINT_BUY_BUDGET,
  CHARACTER_BUILDER_STANDARD_ARRAY,
  SRD_5_1_CHARACTER_BUILDER_ATTRIBUTE_IDS,
  SRD_5_1_STARTER_RULES_PROFILE_ID,
  characterBuilderAllocationChangeSchema,
  characterBuilderAllocationSchema,
  characterBuilderPointBuyCost,
  type CharacterBuilderAllocation,
} from "@velvet/contracts";
import { canonicalCatalogJson } from "../contentCatalog/index.js";

/** The six ability ids a rules profile's drafts use, in canonical order. */
export function characterBuilderAbilityIds(rulesProfileId: string): readonly string[] {
  return rulesProfileId === SRD_5_1_STARTER_RULES_PROFILE_ID
    ? SRD_5_1_CHARACTER_BUILDER_ATTRIBUTE_IDS
    : CHARACTER_BUILDER_ATTRIBUTE_IDS;
}

export type AllocationChangeCheck =
  | { ok: true; allocation: Exclude<CharacterBuilderAllocation, { method: "server-roll" }> }
  | { ok: false; message: string };

/**
 * Checks a player-chosen allocation against the draft's rules profile. A server roll is never a
 * change; standard array must be a permutation of the array, point buy must spend exactly the budget,
 * and manual scores stay within the contract's 3-20 bounds for exactly the profile's six abilities.
 */
export function checkAllocationChange(rulesProfileId: string, value: unknown): AllocationChangeCheck {
  if (value && typeof value === "object" && (value as { method?: unknown }).method === "server-roll")
    return { ok: false, message: "A roll comes from the server; use reroll instead." };
  const parsed = characterBuilderAllocationChangeSchema.safeParse(value);
  if (!parsed.success) {
    const method = value && typeof value === "object" ? (value as { method?: unknown }).method : undefined;
    const message =
      method === "standard-array"
        ? `Use each of ${CHARACTER_BUILDER_STANDARD_ARRAY.join(", ")} exactly once.`
        : method === "point-buy"
          ? `Point buy spends exactly ${CHARACTER_BUILDER_POINT_BUY_BUDGET} points on scores from 8 to 15.`
          : "Give every ability a whole score from 3 to 20.";
    return { ok: false, message };
  }
  const expected = characterBuilderAbilityIds(rulesProfileId);
  const keys = Object.keys(parsed.data.scores).sort();
  if (canonicalCatalogJson(keys) !== canonicalCatalogJson([...expected].sort()))
    return { ok: false, message: "Scores must use this campaign's six abilities." };
  if (
    parsed.data.method === "point-buy" &&
    characterBuilderPointBuyCost(parsed.data.scores) !== CHARACTER_BUILDER_POINT_BUY_BUDGET
  )
    return {
      ok: false,
      message: `Point buy spends exactly ${CHARACTER_BUILDER_POINT_BUY_BUDGET} points on scores from 8 to 15.`,
    };
  const allocation = characterBuilderAllocationSchema.parse(parsed.data) as Exclude<
    CharacterBuilderAllocation,
    { method: "server-roll" }
  >;
  return { ok: true, allocation };
}

/** Appends the allocation a draft revision produced. Call after the draft row has advanced. */
export function insertDraftAllocation(
  db: DatabaseDriver.Database,
  draftId: string,
  revision: number,
  allocation: CharacterBuilderAllocation,
  createdAt: string,
): void {
  db.prepare(
    "INSERT INTO character_draft_allocations_v1 (draft_id,revision,allocation_json,created_at) VALUES (?,?,?,?)",
  ).run(draftId, revision, canonicalCatalogJson(allocation), createdAt);
}
