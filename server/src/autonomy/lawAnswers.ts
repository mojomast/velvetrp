/**
 * How a ruling deals with the law. While somebody of the law stands before the hero, the ruling says what the
 * player's words answer them; the server settles before any die is rolled what that takes, and afterwards what it does.
 */
import type { AttemptRuling, PrivateAdventureTurn, WorldEffect } from "@velvet/contracts";
import { foldName } from "../repo/foldName.js";
import type { Repository } from "../repo/index.js";
import { getRepositoryDatabase } from "../repo/repoContext.js";
import * as read from "../repo/autopilotReadRepo.js";
import { actorPurse } from "../repo/worldState/actorPurse.js";
import { lawIsBusy, lawScene, visitIsDue, witnessesToWinOver, type LawScene } from "../repo/worldState/law.js";
import { refSlug } from "../repo/worldState/worldEffects.js";

const ANSWERS = ["pay", "come-quietly", "talk-down", "resist", "leave"];
/** Asked only while somebody of the law waits for an answer. */
export const withLaw = <P extends { properties: object; required: string[] }>(parameters: P) => ({
  ...parameters,
  properties: {
    ...parameters.properties,
    law: {
      type: ["object", "null"],
      properties: { answer: { type: "string", enum: ANSWERS } },
      required: ["answer"],
      additionalProperties: false,
    },
  },
  required: [...parameters.required, "law"],
});
export const LAW_RULE =
  "law: its officers stand before the character over a fine and wait. The field law is what this act answers them: pay (the whole fine), come-quietly (they let themselves be taken in), talk-down (argue, plead, lie, prove something or bribe; always a check), resist (force of any kind) or leave (walk off, hide, ignore them). Any answer is a deed, never mere talk; null counts as leave. While they only ask the officers something, rule conversation. The server takes the money, passes the time and starts the fight: never add effects for those.";

type Check = NonNullable<AttemptRuling["check"]>;
const ARGUING: Check = { ability: "charisma", skill: "persuasion", difficulty: "medium", mode: "normal" };

/** Settles before any die is rolled what an answer takes; one that cannot be given is refused and costs nothing. */
export function fitLaw(
  turn: PrivateAdventureTurn,
  ruling: AttemptRuling,
  law: LawScene | undefined,
  canRoll: boolean,
): { refusal: string } | { ruling: AttemptRuling } {
  if (!law || ruling.kind === "impossible" || ruling.kind === "clarify") return { ruling: { ...ruling, law: null } };
  const isOfficer = (name: string | null | undefined) =>
    Boolean(name) && law.officers.some((one) => one.id === name || refSlug(one.name) === refSlug(name!));
  const strikes = ruling.deed?.kind === "violence" && (isOfficer(ruling.deed.npcId) || isOfficer(ruling.stunt?.target));
  const answer = strikes ? "resist" : (ruling.law?.answer ?? null);
  if (!answer) return { ruling: { ...ruling, law: null } };
  const given = { ...ruling, law: { answer } };
  const without = (...kinds: WorldEffect["kind"][]) =>
    ruling.effectsOnSuccess.filter((effect) => !kinds.includes(effect.kind));
  const [officer] = law.officers;
  switch (answer) {
    case "pay": {
      const purse = actorPurse(getRepositoryDatabase(), turn.campaignId, turn.actorId);
      if ((purse?.balance ?? 0) < law.fine)
        return {
          refusal: `The fine is ${law.fine} ${purse?.currency ?? "gold"} and you have ${purse?.balance ?? 0}. ${officer!.name} is still waiting for an answer.`,
        };
      return { ruling: { ...given, kind: "automatic", check: null, effectsOnSuccess: without("money.pay") } };
    }
    case "come-quietly":
      return {
        ruling: { ...given, kind: "automatic", check: null, effectsOnSuccess: without("money.pay", "time.advance") },
      };
    case "talk-down": {
      if (law.heardOut)
        return {
          refusal: `${officer!.name} has heard you out already and wants an answer: the fine, the cell or neither.`,
        };
      const check = ruling.check ?? (canRoll ? ARGUING : null);
      return { ruling: check ? { ...given, kind: "check", check } : { ...ruling, law: { answer: "leave" } } };
    }
    case "resist":
      return {
        ruling: {
          ...given,
          kind: ruling.kind === "check" ? "check" : "automatic",
          deed: ruling.deed?.kind === "violence" ? ruling.deed : { kind: "violence", npcId: officer!.id },
        },
      };
    case "leave":
      return { ruling: { ...given, kind: ruling.kind === "conversation" ? "automatic" : ruling.kind } };
  }
}

const ABOUT_TELLING =
  /\b(?:tell(?:ing)?|say(?:ing)?|speak|quiet(?:ly)?|silen(?:t|ce)|saw|seen|mouth|forget|secret|report(?:ing)?|law|guards?|watch|nothing happened)\b/iu;
const WINNING_OVER = /^(?:persuasion|deception|intimidation)$/iu;
/** The witness a won plea, threat or bribe keeps from telling: the one addressed, or the only one there. */
function hushed(turn: PrivateAdventureTurn, ruling: AttemptRuling, failed: boolean, won: boolean): WorldEffect[] {
  const paid = ruling.effectsOnSuccess.some((effect) => effect.kind === "money.pay");
  if (failed || !ABOUT_TELLING.test(turn.declaration)) return [];
  if (!paid && !(won && WINNING_OVER.test(ruling.check?.skill?.trim() ?? ""))) return [];
  const witnesses = witnessesToWinOver(getRepositoryDatabase(), turn.campaignId, turn.sessionId, turn.actorId);
  const said = new Set(foldName(turn.declaration).split(/[^\p{L}\p{N}]+/u));
  const named = witnesses.filter(({ name }) =>
    foldName(name)
      .split(/[^\p{L}\p{N}]+/u)
      .some((word) => word.length > 2 && word !== "the" && said.has(word)),
  );
  const persuaded = named.length ? named : witnesses.length === 1 ? witnesses : [];
  return persuaded.map(({ id }) => ({ kind: "law.change", does: "hush", npcId: id }));
}

export interface LawMoves {
  /** Before anything else the act does. */
  first: WorldEffect[];
  /** Where the act has led, but before a fight's first blow. */
  last: WorldEffect[];
  /** The law takes up this turn, so nothing else comes to the hero unasked. */
  busy: boolean;
}
/** What the law does on this turn: takes the answer it was given, or comes to ask for one when nothing else is afoot. */
export function lawMoves(
  turn: PrivateAdventureTurn,
  ruling: AttemptRuling,
  law: LawScene | undefined,
  { failed, won, calm }: { failed: boolean; won: boolean; calm: boolean },
): LawMoves {
  const change = (does: Extract<WorldEffect, { kind: "law.change" }>["does"]): WorldEffect => ({
    kind: "law.change",
    does,
  });
  if (!law) {
    const first = hushed(turn, ruling, failed, won);
    const due = calm && visitIsDue(getRepositoryDatabase(), turn.campaignId, turn.sessionId, turn.actorId);
    return { first, last: due ? [change("visit")] : [], busy: due };
  }
  const answer = ruling.law?.answer ?? "leave";
  if (answer === "resist") return { first: [], last: [change("resist")], busy: true };
  return {
    first: [change(answer === "talk-down" && !won ? "talk-failed" : answer)],
    last: [],
    busy: true,
  };
}

/** Whether this person stands before the hero in the name of the law. */
export const facesOfficer = (turn: PrivateAdventureTurn, npcId: string): boolean =>
  lawScene(getRepositoryDatabase(), turn.campaignId, turn.sessionId, turn.actorId)?.officers.some(
    ({ id }) => id === npcId,
  ) ?? false;

/** Before a turn is planned: witnesses reach the law, and officers whose hero has gone go home. Safe to repeat. */
export function letLawCatchUp(repository: Repository, campaignId: string, sessionId: string): void {
  try {
    const db = getRepositoryDatabase();
    const gm = read.gmPrincipalOf(db, campaignId);
    if (!gm || !lawIsBusy(db, campaignId)) return;
    const { turn } = db
      .prepare("SELECT max(rowid) turn FROM adventure_turns WHERE campaign_id=? AND session_id=?")
      .get(campaignId, sessionId) as { turn: number | null };
    const key = `law:${sessionId}:${read.activeTimelineOf(db, campaignId)}:${turn ?? 0}`;
    repository.applyWorldEffects(gm, {
      campaignId,
      sessionId,
      actorId: null,
      origin: "world-tick",
      sourceId: key.slice(0, 128),
      idempotencyKey: key.slice(0, 128),
      effects: [{ kind: "law.change", does: "report" }],
    });
  } catch {
    // The next turn tries again.
  }
}
