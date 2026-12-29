/**
 * What a roll is worth. A grave danger is named before the dice are thrown, a near miss succeeds at a price,
 * and a plain failure never leaves everything as it was.
 */
import type { AttemptRuling, HarmSeverity, WorldEffect } from "@velvet/contracts";
import { ACTOR_CONDITIONS } from "../repo/worldState/actorCondition.js";
import { SEVERITY_PERCENT, actorHealth } from "../repo/worldState/actorPurse.js";

/** Missing the mark by this much or less still gets the character there, at a cost. */
export const NEAR_MISS = 3;
/** What a failure with no other consequence costs. */
const LOST_MINUTES = 10;
const MAX_EFFECTS = 6;

type Health = NonNullable<ReturnType<typeof actorHealth>>;
const WOUND: Record<HarmSeverity, string> = {
  minor: "a minor wound",
  moderate: "a painful wound",
  serious: "a serious wound",
  deadly: "a wound that could leave you barely alive",
};

/** A wound that could cost more than half of all health, or leave the character on their last legs. */
function grave(severity: HarmSeverity, health: Health | null): boolean {
  if (severity === "serious" || severity === "deadly") return true;
  return Boolean(health && Math.ceil((health.max * SEVERITY_PERCENT[severity][1]) / 100) >= health.current);
}

/** The player has already said that the danger will not stop them. */
const UNDETERRED =
  /\b(?:no matter (?:what|the (?:cost|risk|danger))|whatever (?:it takes|happens|the (?:cost|risk|danger|consequences))|at (?:any|all) costs?|regardless|(?:despite|in spite of|ignoring) the (?:risks?|dangers?)|(?:know|accept|take) the risks?|consequences be damned|come what may)\b/iu;

/**
 * The warning a dangerous ruling owes the player, or null when it is not dangerous enough to stop for.
 * It names only what happens to the hero and people the player can see.
 */
export function stakesWarning(
  ruling: AttemptRuling,
  declaration: string,
  health: Health | null,
  visible: readonly { id: string; name: string }[],
  /** The player lately went ahead with a danger, so only a wound that is grave for anybody is worth another stop. */
  alreadyAccepted = false,
): string | null {
  if ((ruling.kind !== "check" && ruling.kind !== "automatic") || UNDETERRED.test(declaration)) return null;
  const effects = ruling.kind === "check" ? ruling.effectsOnFailure : ruling.effectsOnSuccess;
  const wound = effects.find((effect) => effect.kind === "actor.harm");
  if (!wound || !grave(wound.severity, alreadyAccepted ? null : health)) return null;
  const price = effects.flatMap((effect): string[] => {
    if (effect === wound) return [WOUND[wound.severity]];
    if (effect.kind === "condition.set")
      return [`ending up ${ACTOR_CONDITIONS[effect.condition].label.replace(/^nursing/u, "with")}`];
    if (effect.kind === "encounter.start") {
      const foe = visible.find((person) => person.id === effect.npcId);
      return [foe ? `a fight with ${foe.name}` : "a fight"];
    }
    if (effect.kind === "money.pay") return ["losing coin"];
    return [];
  });
  const listed = price.length > 1 ? `${price.slice(0, -1).join(", ")} and ${price.at(-1)}` : price[0];
  const left = health ? ` You have ${health.current} of ${health.max} health.` : "";
  const odds =
    ruling.kind === "check"
      ? `This is dangerous. It takes a ${ruling.check!.difficulty.replaceAll("-", " ")} ${ruling.check!.skill ?? ruling.check!.ability} check, and failing means ${listed}.`
      : `This will hurt: expect ${listed}.`;
  return `${odds}${left} Say "go ahead" to do it anyway, or try something else.`;
}

const GO_AHEAD =
  /^(?:(?:yes|yeah|yep|aye|ok|okay|sure|fine)\b[\s,.!-]*)*(?:(?:i(?:'ll| will)?\s+)?(?:still\s+)?(?:go ahead|go for it|go through with it|do it|risk it|chance it|proceed|take the risk|accept the risk)(?:\s+(?:anyway|with it))?)?(?:[\s,.!-]*(?:anyway|please|now))?[\s.!]*$/iu;
const words = (text: string) =>
  text
    .toLocaleLowerCase("en-US")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Whether these words accept the danger just named: plain assent, or the same declaration again. */
export const goesAhead = (declaration: string, warned: string): boolean =>
  (words(declaration) !== "" && GO_AHEAD.test(declaration.trim())) || words(declaration) === words(warned);

/** Effects that can be the price of a success without undoing it. */
const PRICES: ReadonlySet<WorldEffect["kind"]> = new Set([
  "actor.harm",
  "condition.set",
  "npc.attitude",
  "clock.advance",
  "clock.create",
  "event.schedule",
  "item.take",
  "time.advance",
]);
const SOFTER: Record<HarmSeverity, HarmSeverity> = {
  minor: "minor",
  moderate: "minor",
  serious: "moderate",
  deadly: "serious",
};

/** Life, death and the end of a fight are won outright or not at all. */
const decisive = (effect: WorldEffect): boolean =>
  effect.kind === "encounter.end" ||
  effect.kind === "encounter.start" ||
  (effect.kind === "entity.status" &&
    effect.entityKind === "npc" &&
    (effect.status === "dead" || effect.status === "captured"));

export const isNearMiss = (ruling: AttemptRuling, check: { total: number; dc: number }): boolean =>
  check.total < check.dc && check.total >= check.dc - NEAR_MISS && !ruling.effectsOnSuccess.some(decisive);

const lostTime = (effects: readonly WorldEffect[]): WorldEffect[] =>
  effects.some((effect) => effect.kind === "time.advance") ? [] : [{ kind: "time.advance", minutes: LOST_MINUTES }];

/**
 * What a narrow success does: everything a success does, and one price for it. The game master names the price;
 * without one it is the first cost of failing, softened, and failing that some lost time.
 */
export function narrowSuccessEffects(ruling: AttemptRuling): WorldEffect[] {
  const named = (ruling.cost ?? []).filter((effect) => PRICES.has(effect.kind)).slice(0, 2);
  const borrowed = ruling.effectsOnFailure.find((effect) => PRICES.has(effect.kind));
  const price = named.length
    ? named
    : borrowed
      ? [borrowed.kind === "actor.harm" ? { ...borrowed, severity: SOFTER[borrowed.severity] } : borrowed]
      : lostTime(ruling.effectsOnSuccess);
  return [...ruling.effectsOnSuccess.slice(0, MAX_EFFECTS - price.length), ...price];
}

/** A failure that would change nothing at least takes time. */
export const failureEffects = (ruling: AttemptRuling): WorldEffect[] =>
  ruling.effectsOnFailure.length ? [...ruling.effectsOnFailure] : lostTime([]);
