import type DatabaseDriver from "better-sqlite3";
import { actorConditionSchema, type ActorCondition } from "@velvet/contracts";

/** What each condition makes harder. "all" is every check. */
export const ACTOR_CONDITIONS: Record<ActorCondition, { label: string; hampers: readonly string[] | "all" }> = {
  poisoned: { label: "poisoned", hampers: "all" },
  exhausted: { label: "exhausted", hampers: "all" },
  frightened: { label: "frightened", hampers: "all" },
  blinded: { label: "blinded", hampers: ["dexterity", "wisdom"] },
  "injured-arm": { label: "nursing an injured arm", hampers: ["strength", "dexterity"] },
  "injured-leg": { label: "limping on an injured leg", hampers: ["strength", "dexterity"] },
};
export const conditionPredicate = (condition: ActorCondition): string => `condition-${condition}`;

/** Conditions are public facts about the character, so every prompt and world-state view already shows them. */
export function actorConditions(db: DatabaseDriver.Database, campaignId: string, actorId: string): ActorCondition[] {
  const rows = db
    .prepare(
      `SELECT predicate FROM world_facts WHERE campaign_id=? AND subject_kind='actor' AND subject_id=?
      AND predicate GLOB 'condition-*' AND superseded_at IS NULL ORDER BY predicate`,
    )
    .all(campaignId, actorId) as { predicate: string }[];
  return rows.flatMap(({ predicate }) => {
    const parsed = actorConditionSchema.safeParse(predicate.slice("condition-".length));
    return parsed.success ? [parsed.data] : [];
  });
}

export type RollMode = "normal" | "advantage" | "disadvantage";
/** A hampered check loses its advantage, or is rolled at disadvantage. */
export function hamperedMode(conditions: readonly ActorCondition[], ability: string, mode: RollMode): RollMode {
  const hampered = conditions.some((condition) => {
    const { hampers } = ACTOR_CONDITIONS[condition];
    return hampers === "all" || hampers.includes(ability);
  });
  return !hampered ? mode : mode === "advantage" ? "normal" : "disadvantage";
}
