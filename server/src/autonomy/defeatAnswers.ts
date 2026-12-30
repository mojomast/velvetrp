/**
 * How a ruling deals with captivity and with whoever has the character's things. It is asked only where there is
 * something to do about them; the server settles what it takes before the die and what follows after it.
 */
import type { AttemptRuling, PrivateAdventureTurn, WorldEffect } from "@velvet/contracts";
import type { Repository } from "../repo/index.js";
import { getRepositoryDatabase } from "../repo/repoContext.js";
import * as read from "../repo/autopilotReadRepo.js";
import { actorPurse } from "../repo/worldState/actorPurse.js";
import { defeatIsBusy, type CaptorScene } from "../repo/worldState/defeat.js";

const ANSWERS = ["escape", "bargain", "pay", "reclaim"];
/** Asked only where somebody is held, or something taken is at hand. */
export const withCaptor = <P extends { properties: object; required: string[] }>(parameters: P) => ({
  ...parameters,
  properties: {
    ...parameters.properties,
    captor: {
      type: ["object", "null"],
      properties: { answer: { type: "string", enum: ANSWERS } },
      required: ["answer"],
      additionalProperties: false,
    },
  },
  required: [...parameters.required, "captor"],
});
export const CAPTOR_RULE =
  "captor: the scene's captor says who is held captive or whose things are here. The field captor is what this act does about it: escape (get a captive away by stealth, force or trick; a check), bargain (apologise, plead, promise, argue or trade for freedom or the things; a check), pay (hand over the price asked), reclaim (take the things back; a check) or null for anything else. The server frees, charges and returns: never add effects for those.";

type Check = NonNullable<AttemptRuling["check"]>;
const SLIPPING: Check = { ability: "dexterity", skill: "stealth", difficulty: "medium", mode: "normal" };
const ARGUING: Check = { ability: "charisma", skill: "persuasion", difficulty: "medium", mode: "normal" };

/** Settles before any die is rolled what an answer takes; one that cannot be given is refused and costs nothing. */
export function fitCaptor(
  turn: PrivateAdventureTurn,
  ruling: AttemptRuling,
  scene: CaptorScene | undefined,
  canRoll: boolean,
): { refusal: string } | { ruling: AttemptRuling } {
  const none = { ruling: { ...ruling, captor: null } };
  if (!scene || ruling.kind === "impossible" || ruling.kind === "clarify") return none;
  // Walking out on a captor is an escape, whatever the ruling called it.
  const leaving =
    scene.held.some((one) => one.actorId === turn.actorId) &&
    ruling.effectsOnSuccess.some((effect) => effect.kind === "party.travel");
  const answer = ruling.captor?.answer ?? (leaving ? "escape" : null);
  if (!answer) return none;
  const given = { ...ruling, captor: { answer } };
  const automatic = {
    ...given,
    kind: "automatic" as const,
    check: null,
    effectsOnSuccess: ruling.effectsOnSuccess.filter((effect) => effect.kind !== "money.pay"),
  };
  if (answer === "pay") {
    const price = scene.held.reduce((sum, one) => sum + one.price, 0);
    if (!price) return none;
    const purse = actorPurse(getRepositoryDatabase(), turn.campaignId, turn.actorId);
    if ((purse?.balance ?? 0) < price)
      return {
        refusal: `The price is ${price} ${purse?.currency ?? "gold"} and you have ${purse?.balance ?? 0}. Talking, slipping away or help from outside are still open.`,
      };
    return { ruling: automatic };
  }
  // Nobody is left to object.
  if (answer === "reclaim" && scene.helpless) return { ruling: automatic };
  const check = ruling.check ?? (canRoll ? (answer === "bargain" ? ARGUING : SLIPPING) : null);
  return check ? { ruling: { ...given, kind: "check", check } } : none;
}

/** What the answer changes, once the die has fallen. */
export function captorMoves(
  ruling: AttemptRuling,
  scene: CaptorScene | undefined,
  { failed, won }: { failed: boolean; won: boolean },
): WorldEffect[] {
  const answer = ruling.captor?.answer;
  if (!scene || !answer) return [];
  if (failed) return scene.held.length ? [{ kind: "defeat.change", does: "failed" }] : [];
  // Paying and taking back from the beaten need no roll.
  return won || ruling.kind === "automatic" ? [{ kind: "defeat.change", does: answer }] : [];
}

/** Lets captors and robbers who have been beaten, or have waited long enough, give way. Safe to repeat. */
export function letDefeatCatchUp(repository: Repository, campaignId: string, sessionId: string, after = ""): void {
  try {
    const db = getRepositoryDatabase();
    const gm = read.gmPrincipalOf(db, campaignId);
    if (!gm || !defeatIsBusy(db, campaignId)) return;
    const { turn } = db
      .prepare("SELECT max(rowid) turn FROM adventure_turns WHERE campaign_id=? AND session_id=?")
      .get(campaignId, sessionId) as { turn: number | null };
    const key = `held:${sessionId}:${read.activeTimelineOf(db, campaignId)}:${turn ?? 0}:${after}`.slice(0, 128);
    repository.applyWorldEffects(gm, {
      campaignId,
      sessionId,
      actorId: null,
      origin: "world-tick",
      sourceId: key,
      idempotencyKey: key,
      effects: [{ kind: "defeat.change", does: "report" }],
    });
  } catch {
    // The next turn tries again.
  }
}
