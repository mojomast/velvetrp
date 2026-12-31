/**
 * How the picks of a player shape a ruling. The model has read them, but need not have followed them, so the server
 * settles the one thing each pick is about: the skill that is rolled, the person it is aimed at, and the very thing
 * that changes hands. All of it happens before the ruling is stored, and so before any die.
 */
import { MAX_WORLD_EFFECTS, type AttemptRuling, type WorldEffect } from "@velvet/contracts";
import type { AttemptContext } from "../repo/worldState/attemptRepo.js";
import { skillNamed } from "../repo/skills.js";
import { refSlug } from "../repo/worldState/worldEffects.js";
import { givesIt, partsWithIt, saysName, takesInHand, type Picks } from "./picks.js";

type Lists = "effectsOnSuccess" | "effectsOnFailure";
const acts = (ruling: AttemptRuling) => ruling.kind === "check" || ruling.kind === "automatic";
const only = <T>(values: readonly T[]): T | null => (values.length === 1 ? values[0]! : null);

/** Changes every effect of a ruling, wherever it stands. */
const eachEffect = (ruling: AttemptRuling, change: (effect: WorldEffect) => WorldEffect): AttemptRuling => ({
  ...ruling,
  effectsOnSuccess: ruling.effectsOnSuccess.map(change),
  effectsOnFailure: ruling.effectsOnFailure.map(change),
  ...(ruling.cost ? { cost: ruling.cost.map(change) } : {}),
});

/** Aims the act at the person picked, unless the words name the one the ruling chose. */
function aimAtPerson(ruling: AttemptRuling, picks: Picks, declaration: string, context: AttemptContext | null) {
  const person = only(picks.people);
  if (!person) return ruling;
  const known = [
    ...(context?.presentNpcs ?? []),
    ...(context?.companions ?? []),
    ...(ruling.scene?.people ?? []).map(({ name }) => ({ id: refSlug(name), name })),
  ];
  /** Whether the ruling means somebody else whom the player's own words name. */
  const meant = (reference: string | null | undefined): boolean => {
    if (!reference || [person.npcId, person.actorId, person.combatantId].includes(reference)) return false;
    const name = known.find(({ id }) => id === reference)?.name ?? reference;
    return refSlug(name) !== refSlug(person.name) && saysName(declaration, name, [person.name]);
  };
  const id = person.npcId ?? person.actorId;
  const { npcId } = person;
  const aimed: AttemptRuling = {
    ...ruling,
    ...(ruling.deed && ruling.deed.kind !== "destruction" && id && !meant(ruling.deed.npcId)
      ? { deed: { ...ruling.deed, npcId: id } }
      : {}),
    ...(ruling.stunt && !meant(ruling.stunt.target)
      ? { stunt: { ...ruling.stunt, target: person.combatantId ?? person.name } }
      : {}),
  };
  return eachEffect(aimed, (effect) => {
    if (npcId && (effect.kind === "item.sell" || effect.kind === "npc.join" || effect.kind === "encounter.start"))
      return meant(effect.npcId) ? effect : { ...effect, npcId };
    // Handed to the hero who was picked; whatever goes to anybody else simply leaves the party.
    if (effect.kind === "item.take" && (effect.toActorId || givesIt(declaration)) && !meant(effect.toActorId))
      return { ...effect, toActorId: person.actorId };
    return effect;
  });
}

/** Keeps the goods of the act to the thing picked, and lets it go when the words say so and the ruling forgot. */
function keepToThing(ruling: AttemptRuling, picks: Picks, declaration: string, context: AttemptContext | null) {
  if (!picks.things.length) return ruling;
  const carried = context?.actor.items ?? [];
  const picked = new Set(picks.things.map(({ id }) => id));
  const kept = eachEffect(ruling, (effect) => {
    if ((effect.kind !== "item.take" && effect.kind !== "item.sell") || picked.has(effect.itemId)) return effect;
    const other = carried.find(({ id }) => id === effect.itemId);
    const twin = other && only(picks.things.filter(({ name }) => refSlug(name) === refSlug(other.name)));
    // Something else the player's words name is meant; anything else was a slip.
    const thing = twin ?? (other && saysName(declaration, other.name) ? null : only(picks.things));
    return thing ? { ...effect, itemId: thing.id } : effect;
  });
  const thing = only(picks.things);
  if (
    !thing ||
    !partsWithIt(declaration) ||
    [...kept.effectsOnSuccess, ...kept.effectsOnFailure].some(
      ({ kind }) => kind === "item.take" || kind === "item.sell",
    )
  )
    return kept;
  const hero = givesIt(declaration) ? only(picks.people)?.actorId : null;
  return {
    ...kept,
    effectsOnSuccess: [
      ...kept.effectsOnSuccess.slice(0, MAX_WORLD_EFFECTS - 1),
      { kind: "item.take" as const, itemId: thing.id, quantity: 1, ...(hero ? { toActorId: hero } : {}) },
    ],
  };
}

/** First step, before it is settled whom the act hurts and what that starts. */
export function aimPicked(
  ruling: AttemptRuling,
  picks: Picks | null,
  declaration: string,
  context: AttemptContext | null,
): AttemptRuling {
  if (!picks || !acts(ruling)) return ruling;
  return keepToThing(aimAtPerson(ruling, picks, declaration, context), picks, declaration, context);
}

const LORE = new Set(["intelligence", "arcana", "history", "nature", "religion"]);
const BODY = new Set([
  "strength",
  "dexterity",
  "constitution",
  "athletics",
  "acrobatics",
  "sleight-of-hand",
  "stealth",
]);
const BY_FORCE = new Set(["trip", "push", "entangle", "disarm", "hurt"]);
/** The only acts a picked skill plainly cannot do: book learning moves nobody by hand, and no muscle remembers. */
function noHelp({ check, stunt }: AttemptRuling, used: string): boolean {
  if (stunt?.touch && BY_FORCE.has(stunt.does)) return LORE.has(used);
  const asked = check?.skill ? skillNamed(check.skill)?.[0] : null;
  return Boolean(asked && LORE.has(asked)) && BODY.has(used);
}

/** Puts a drawn weapon first in both lists, because it is in hand however the dice fall. */
function withDrawn(ruling: AttemptRuling, itemId: string): AttemptRuling {
  const drawn = (list: Lists): WorldEffect[] => [
    { kind: "item.wield", itemId },
    ...ruling[list].slice(0, MAX_WORLD_EFFECTS - 1),
  ];
  // A failure with no other consequence must still cost something.
  const lost: WorldEffect[] =
    ruling.kind === "check" && !ruling.effectsOnFailure.length ? [{ kind: "time.advance", minutes: 5 }] : [];
  return {
    ...ruling,
    effectsOnSuccess: drawn("effectsOnSuccess"),
    effectsOnFailure: [...drawn("effectsOnFailure"), ...lost],
  };
}

/**
 * Last step, once the act itself stands: the picked skill is the one that is rolled, and a picked weapon is in hand
 * for a blow, a trick or a threat. `noted` is a line the player is told when a pick was of no use, and `refusal` is
 * why the act cannot be done with it.
 */
export function rollPicked(
  ruling: AttemptRuling,
  picks: Picks | null,
  declaration: string,
): { ruling: AttemptRuling; noted?: string } | { refusal: string } {
  if (!picks || !acts(ruling)) return { ruling };
  const weapon = only(picks.things.filter((thing) => thing.weapon));
  const armed = ruling.stunt || ["violence", "threat"].includes(ruling.deed?.kind ?? "") || takesInHand(declaration);
  if (armed && weapon?.weapon && "refusal" in weapon.weapon)
    return { refusal: `${weapon.weapon.refusal} You still have your turn.` };
  const ready = armed && weapon?.weapon && "inHand" in weapon.weapon && !weapon.weapon.inHand;
  const act = ready ? withDrawn(ruling, weapon.id) : ruling;
  const { how } = picks;
  if (!how || !act.check) return { ruling: act };
  if (noHelp(act, how.skill ?? how.ability)) return { ruling: act, noted: `${how.name} is no help with this` };
  const asked = act.check.skill ? skillNamed(act.check.skill) : null;
  // A picked ability leaves the ruling's own skill in place when that skill rests on it.
  const skill = how.skill ?? (asked?.[2] === how.ability ? asked[0] : null);
  return { ruling: { ...act, check: { ...act.check, ability: how.ability, skill } } };
}
