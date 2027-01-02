import { CHARACTER_BUILDER_STANDARD_ARRAY } from "@velvet/contracts";
import type { StudioCandidate, StudioChange, StudioDraft, StudioReference, StudioStepId } from "./studioTypes";
import type { RailStep } from "./StepRail";

/** One string per catalog reference, for comparing and as the value of a card. */
export const refKey = (reference: Pick<StudioReference, "packId" | "packVersion" | "definitionId">): string =>
  `${reference.packId}|${reference.packVersion}|${reference.definitionId}`;

type Group = StudioDraft["choiceGroups"][number];
export function groupOf<Id extends Group["id"]>(draft: StudioDraft, id: Id): Extract<Group, { id: Id }> | undefined {
  return draft.choiceGroups.find((group): group is Extract<Group, { id: Id }> => group.id === id);
}
export const hasSpells = (draft: StudioDraft | null): boolean => Boolean(draft && groupOf(draft, "prepared-spells"));

/** The steps in order; Spells only while the chosen calling has spells of its own. */
export function stepOrder(draft: StudioDraft | null): StudioStepId[] {
  return [
    "who",
    "start",
    "ancestry",
    "calling",
    "abilities",
    "background",
    ...(hasSpells(draft) ? (["spells"] as const) : []),
    "review",
  ];
}

const issueCodes = (draft: StudioDraft) => new Set(draft.completion.issues.map((issue) => issue.code));
export function isStepDone(step: StudioStepId, draft: StudioDraft | null, visited: ReadonlySet<StudioStepId>): boolean {
  if (!draft) return false;
  const codes = issueCodes(draft);
  switch (step) {
    case "who":
      return true;
    case "start":
      return visited.has("start") || Boolean(draft.selections.race || draft.selections.class);
    case "ancestry":
      return Boolean(draft.selections.race);
    case "calling":
      return Boolean(draft.selections.class);
    case "abilities":
      return visited.has("abilities") || draft.completion.complete;
    case "background":
      return Boolean(draft.selections.background && draft.selections.starterGrant);
    case "spells":
      return !codes.has("missing-prepared-spells");
    case "review":
      return false;
  }
}

export function railSteps(
  draft: StudioDraft | null,
  current: StudioStepId,
  visited: ReadonlySet<StudioStepId>,
  finished = false,
): RailStep[] {
  return stepOrder(draft).map((id) => ({
    id,
    state:
      id === current && !finished
        ? "current"
        : !draft && id !== "who"
          ? "locked"
          : finished || isStepDone(id, draft, visited)
            ? "done"
            : "next",
  }));
}

/** Where a draft that is picked up again opens: the first step with something left, else the finish. */
export function resumeStep(draft: StudioDraft): StudioStepId {
  const order = stepOrder(draft);
  for (const step of ["ancestry", "calling", "background", "spells"] as const)
    if (order.includes(step) && !isStepDone(step, draft, new Set())) return step;
  return "review";
}

/** The options of a step the preview is asked about at once, so every card gets its numbers. */
export function candidatesFor(step: StudioStepId, draft: StudioDraft | null): StudioCandidate[] {
  if (!draft) return [];
  const pick = (group: "race" | "class" | "background", key: string): StudioCandidate[] =>
    (groupOf(draft, group)?.options ?? []).slice(0, 24).map((option, index) => ({
      key: `${key}-${index}`,
      change: { selections: { [group]: option.reference } } as StudioChange,
    }));
  if (step === "ancestry") return pick("race", "race");
  if (step === "calling") return pick("class", "class");
  if (step === "background")
    return [
      ...((groupOf(draft, "background")?.options.length ?? 0) > 1 ? pick("background", "past") : []),
      { key: "gear-kit", change: { selections: { starterGrant: "kit" } } },
      { key: "gear-currency", change: { selections: { starterGrant: "currency" } } },
    ];
  return [];
}

/** Standard array by rank: the highest score so far gets 15, and so on, so a switch keeps the player's order. */
export function rankedStandardArray(scores: Readonly<Record<string, number>>): Record<string, number> {
  const array: readonly number[] = CHARACTER_BUILDER_STANDARD_ARRAY;
  const ids = Object.keys(scores);
  const ranked = [...ids].sort((a, b) => scores[b]! - scores[a]! || ids.indexOf(a) - ids.indexOf(b));
  return Object.fromEntries(ranked.map((id, index) => [id, array[index] ?? 8]));
}
