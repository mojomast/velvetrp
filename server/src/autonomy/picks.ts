/**
 * What the player picked on the character sheet or on the screen, and what it settles before a turn is planned. The
 * words of a declaration decide what happens; a pick only decides with what, how and at whom. So nothing here starts
 * an act, and where the words plainly name somebody else, the words win. An assisted campaign gets no picks from here:
 * there they only stand in the prompt, as they always did.
 */
import { powerReferenceSchema, type PrivateAdventureTurn, type SheetContextEntry } from "@velvet/contracts";
import { isDirectDeclarationAttempt, statesConcreteAction } from "../agent/declarationAttempt.js";
import { mentionsAttack } from "../agent/attackIntent.js";
import type { CampaignAgentContextSnapshot } from "../context.js";
import { isAutonomousCampaign } from "../repo/encounter/enemyTactics.js";
import { foldName } from "../repo/foldName.js";
import type { Repository } from "../repo/index.js";
import { readPowerStates } from "../repo/powerRepo.js";
import { getRepositoryDatabase } from "../repo/repoContext.js";
import { SKILLS } from "../repo/skills.js";
import { keepsakesOf } from "../repo/worldState/loot.js";
import { peopleInSight, personNamed, type PersonInSight } from "../repo/worldState/pickable.js";
import { whyNotNow } from "../repo/worldState/powerWords.js";
import { weaponReadiness, type Readiness } from "../repo/worldState/wield.js";

/** The server-side GM principal, which may read what is needed to judge a pick. */
const OWNER = "local-owner";
const ABILITIES = ["strength", "dexterity", "constitution", "intelligence", "wisdom", "charisma"] as const;
export type Ability = (typeof ABILITIES)[number];

export interface PickedThing {
  id: string;
  name: string;
  /** Set for a weapon: whether it is in hand, or why it cannot be. */
  weapon: Readiness | null;
}
export interface Picks {
  /** The one skill, or else the one ability, the player wants to use. */
  how: { ability: Ability; skill: string | null; name: string } | null;
  things: PickedThing[];
  powers: { name: string; reference: NonNullable<SheetContextEntry["catalogReference"]> }[];
  people: PersonInSight[];
  /** Everybody the hero can see, to tell whom the words name. */
  inSight: PersonInSight[];
  /** Picked when the turn was sent, and gone since. */
  gone: string[];
}

const only = <T>(values: readonly T[]): T | null => (values.length === 1 ? values[0]! : null);

/** The skill or ability picked. A skill says more than an ability, and two of a kind say nothing certain. */
function howOf(entries: readonly SheetContextEntry[]): Picks["how"] {
  const skills = entries.flatMap(({ reference }) => {
    if (reference.section !== "proficiencies") return [];
    try {
      const [category, id] = JSON.parse(reference.key) as [string, string];
      const last = id.split(/[:.]/u).at(-1)!.replaceAll("_", "-").toLowerCase();
      return category === "skill" ? SKILLS.filter(([skill]) => skill === last) : [];
    } catch {
      return [];
    }
  });
  const skill = only(skills);
  if (skill) return { ability: skill[2], skill: skill[0], name: skill[1] };
  const picked = entries.filter(({ reference }) => reference.section === "attributes");
  const ability = skills.length ? null : only(picked);
  const id = ABILITIES.find((value) => value === ability?.reference.key.toLowerCase());
  return ability && id ? { ability: id, skill: null, name: ability.label } : null;
}

/** Null when nothing was picked, and in an assisted campaign. */
export function picksOf(turn: PrivateAdventureTurn): Picks | null {
  const entries = turn.sheetContext ?? [];
  const db = getRepositoryDatabase();
  if (!entries.length || !isAutonomousCampaign(db, turn.campaignId)) return null;
  const { campaignId, sessionId, actorId } = turn;
  const carried = db.prepare(
    "SELECT 1 FROM rpg_inventory_entries_v25 WHERE campaign_id=? AND actor_id=? AND entry_id=?",
  );
  const inSight = peopleInSight(db, campaignId, sessionId, actorId);
  const picks: Picks = { how: howOf(entries), things: [], powers: [], people: [], inSight, gone: [] };
  for (const { reference, label, catalogReference } of entries) {
    if (reference.section === "people") {
      const person = personNamed(inSight, reference.key);
      if (person) picks.people.push(person);
      else picks.gone.push(label);
    } else if (reference.section === "inventory" && reference.key.startsWith("item:")) {
      const id = reference.key.slice("item:".length);
      if (carried.get(campaignId, actorId, id))
        picks.things.push({ id, name: label, weapon: weaponReadiness(db, campaignId, actorId, id) });
      else if (keepsakesOf(db, campaignId, actorId).some((keepsake) => keepsake.id === id))
        picks.things.push({ id, name: label, weapon: null });
      else picks.gone.push(label);
    } else if (reference.section === "powers" && catalogReference)
      picks.powers.push({ name: label, reference: catalogReference });
  }
  return picks;
}

const words = (text: string) =>
  ` ${foldName(text)
    .replace(/[^a-z0-9]+/gu, " ")
    .trim()} `;
/** Whether the words name this, by its whole name or by a part of the name that nobody in `others` shares. */
export function saysName(declaration: string, name: string, others: readonly string[] = []): boolean {
  const said = words(declaration);
  if (said.includes(words(name))) return true;
  const shared = new Set(others.flatMap((other) => words(other).trim().split(" ")));
  return words(name)
    .trim()
    .split(" ")
    .some((word) => word.length >= 3 && word !== "the" && !shared.has(word) && said.includes(` ${word} `));
}

const DROPS =
  /\b(?:drop|discard|toss (?:away|aside)|throw away|put down|set down|leave behind|abandon|ditch)(?:s|ing)?\b/iu;
const GIVES =
  /\b(?:giv(?:e|es|ing) (?!up\b|chase\b|way\b|in\b)|gift(?:s|ing)? |lend(?:s|ing)? |hand(?:s|ing)? (?:over|him|her|them|it|the|my|this)\b|pass(?:es|ing)? (?:over|him|her|them|it|the|my|this)\b)/iu;
const WIELDS = /\b(?:wield|equip|draw|unsheathe|ready|put on|don|wear|take (?:up|out))(?:s|ing)?\b/iu;
const STOWS =
  /\b(?:unequip|sheathe|stow|put (?:\S+ ){0,4}?away|put away|take (?:\S+ ){0,4}?off|take off)(?:s|ing)?\b/iu;
const USES = /\b(?:use|drink|quaff|sip|consume|eat|swallow|apply|administer|feed)(?:s|ing)?\b/iu;
const CASTS = /\b(?:cast|use|invoke|channel|call (?:on|upon)|pray|unleash|conjure|speak the words)(?:s|ing)?\b/iu;
/** What is shouted while doing something is no part of the deed. */
const deedOf = (declaration: string): string =>
  declaration.replace(/["\u201c][^"\u201c\u201d]*["\u201d]/gu, " ").trim();
const isDeed = (deed: string): boolean => statesConcreteAction(deed) && isDirectDeclarationAttempt(deed);
export const givesIt = (declaration: string): boolean => GIVES.test(deedOf(declaration));
export const partsWithIt = (declaration: string): boolean =>
  isDeed(deedOf(declaration)) && (givesIt(declaration) || DROPS.test(deedOf(declaration)));
export const takesInHand = (declaration: string): boolean => WIELDS.test(deedOf(declaration));

const actsWith = (declaration: string, name: string): boolean => {
  const deed = deedOf(declaration);
  return isDeed(deed) && (CASTS.test(deed) || saysName(deed, name));
};

/** Why a picked spell or ability cannot be used now, or null when nothing the server counts stands in the way. */
function whyNoPower(turn: PrivateAdventureTurn, { name, reference }: Picks["powers"][number]): string | null {
  const known = powerReferenceSchema.parse(reference);
  const why = whyNotNow(readPowerStates(getRepositoryDatabase(), turn.campaignId, turn.actorId, [known]), 0);
  return why && `You cannot use ${name} now: ${why}.`;
}

/**
 * Judges the picks before anything is planned, rolled or spent. A string is the reason why the act cannot be done
 * with them, and the player keeps their turn. A weapon that goes with a declared attack is taken in hand here, so
 * that the ordinary legal actions are already those of that weapon.
 */
export function preparePicks(repository: Repository, turn: PrivateAdventureTurn, picks: Picks): string | null {
  const keeps = "You still have your turn.";
  if (picks.gone.length)
    return `${picks.gone.join(" and ")} ${picks.gone.length > 1 ? "are" : "is"} no longer at hand. ${keeps}`;
  for (const power of picks.powers) {
    const why = actsWith(turn.declaration, power.name) ? whyNoPower(turn, power) : null;
    if (why) return `${why} ${keeps}`;
  }
  const weapon = only(picks.things.filter((thing) => thing.weapon));
  const deed = deedOf(turn.declaration);
  if (!weapon?.weapon || !mentionsAttack(deed) || !statesConcreteAction(deed)) return null;
  if ("refusal" in weapon.weapon) return `${weapon.weapon.refusal} ${keeps}`;
  if (!weapon.weapon.inHand)
    repository.applyWorldEffects(OWNER, {
      campaignId: turn.campaignId,
      sessionId: turn.sessionId,
      actorId: turn.actorId,
      origin: "combat",
      sourceId: turn.turnId,
      idempotencyKey: `picked-weapon:${turn.turnId}`,
      effects: [{ kind: "item.wield", itemId: weapon.id }],
    });
  return null;
}

/** Whom a declared attack is aimed at, when somebody was picked and the words name nobody else. */
export const pickedTarget = <T extends { kind: string; id: string }>(
  picks: Picks | null,
  candidates: readonly T[],
): T | null => {
  const person = picks && only(picks.people);
  return (person && candidates.find(({ kind, id }) => id === (kind === "npc" ? person.npcId : person.actorId))) ?? null;
};

/** Blows go to the people picked. Everything that is aimed at nobody stays open, and so does the hero's own trouble. */
export function aimedSnapshot(
  snapshot: CampaignAgentContextSnapshot,
  picks: Picks | null,
  declaration: string,
): CampaignAgentContextSnapshot {
  const { encounter } = snapshot;
  if (!picks?.people.length || !encounter) return snapshot;
  const aimed = new Set(picks.people.map(({ combatantId }) => combatantId));
  const names = picks.people.map(({ name }) => name);
  const kept = encounter.legalActionCandidates.map((candidate) => {
    const chased = candidate.commandLegalActionId.startsWith("dash:")
      ? candidate.commandLegalActionId.slice("dash:".length)
      : null;
    const targetId = candidate.targetId ?? chased;
    return (
      targetId === null ||
      targetId === encounter.currentCombatantId ||
      aimed.has(targetId) ||
      // The candidates call opponents by number, so the name comes from whoever stands there.
      picks.inSight.some(({ combatantId, name }) => combatantId === targetId && saysName(declaration, name, names))
    );
  });
  return {
    ...snapshot,
    legalActions:
      snapshot.legalActions.length === kept.length
        ? snapshot.legalActions.filter((_, index) => kept[index])
        : snapshot.legalActions,
    encounter: {
      ...encounter,
      legalActionCandidates: encounter.legalActionCandidates.filter((_, index) => kept[index]),
    },
  };
}

interface Row {
  candidateId: string;
  digest: string;
}
interface ItemRow extends Row {
  itemLabel: string;
  action: string;
  recipient: string | null;
}
interface PowerRow extends Row {
  powerName: string;
  targets: readonly string[];
}
interface CombatRow extends Row {
  target: string;
  consequences: readonly { kind: string }[];
}

/** Which carried entry each advertised row is about. Rows never say so, because two daggers look alike in them. */
const entriesBehind = (turnId: string): Map<string, string | null> =>
  new Map(
    (
      getRepositoryDatabase()
        .prepare(
          `SELECT candidate_id id,COALESCE(json_extract(private_command_json,'$.entryId'),
            (SELECT entry_id FROM rpg_inventory_entries_v25 held WHERE held.campaign_id=candidate.campaign_id
              AND held.actor_id=candidate.actor_id AND held.equipped=1
              AND held.slot_key=json_extract(candidate.private_command_json,'$.slot') LIMIT 1)) entryId
          FROM adventure_inventory_candidates_v55 candidate WHERE turn_id=?
          UNION ALL SELECT candidate_id,json_extract(private_json,'$.inventoryEntryId')
          FROM adventure_exact_action_candidates_v56 WHERE turn_id=? AND action_kind='combat-consumable'`,
        )
        .all(turnId, turnId) as { id: string; entryId: string | null }[]
    ).map(({ id, entryId }) => [id, entryId]),
  );

/** Whom each combat row is aimed at, by the name players know. */
function targetsBehind(turnId: string, inSight: readonly PersonInSight[]): Map<string, string> {
  const rows = getRepositoryDatabase()
    .prepare(
      `SELECT candidate_id id,json_extract(private_json,'$.targetCombatantId') targetId
      FROM adventure_exact_action_candidates_v56 WHERE turn_id=? AND action_kind IN ('combat-consumable','combat-power')`,
    )
    .all(turnId) as { id: string; targetId: string }[];
  return new Map(
    rows.flatMap(({ id, targetId }): [string, string][] => {
      const person = inSight.find(({ combatantId }) => combatantId === targetId);
      return person ? [[id, person.name]] : [];
    }),
  );
}

/** Leaves only the rows about the things that were picked: that very dagger, never another one. */
export function pickedItemRows<T extends Row>(picks: Picks | null, turnId: string, rows: T[]): T[] {
  if (!picks?.things.length || !rows.length) return rows;
  const behind = entriesBehind(turnId);
  const ids = new Set<string | null | undefined>(picks.things.map(({ id }) => id));
  return rows.filter((row) => ids.has(behind.get(row.candidateId)));
}
/** A raw check, which only somebody who asks to roll is offered, is rolled with the skill that was picked. */
export const pickedCheckRows = <T extends { label: string }>(picks: Picks | null, rows: T[]): T[] =>
  picks?.how ? rows.filter(({ label }) => label.startsWith(`${picks.how!.name} (`)) : rows;
export const pickedPowerRows = <T extends { powerName: string }>(picks: Picks | null, rows: T[]): T[] =>
  picks?.powers.length ? rows.filter((row) => picks.powers.some(({ name }) => name === row.powerName)) : rows;

/**
 * The one exact action the words and the picks together leave open, so that it is taken even when the model answers
 * with something else. Null as soon as there is any doubt, or when the words hold a further step.
 */
export function pickedAction(
  picks: Picks | null,
  { turnId, actorId, declaration: said }: PrivateAdventureTurn,
  rows: {
    inventory: readonly ItemRow[];
    powers: readonly PowerRow[];
    consumables: readonly CombatRow[];
    combatPowers: readonly (CombatRow & { powerName: string })[];
  },
): { toolName: string; candidateId: string; digest: string } | null {
  const declaration = deedOf(said);
  if (!picks || !isDeed(declaration)) return null;
  if (/\b(?:then|while)\b|;/iu.test(declaration)) return null;
  const people = picks.people.map(({ name }) => name);
  const hero = nameOf(actorId);
  const targets = targetsBehind(turnId, picks.inSight);
  const targetOf = (row: CombatRow) => [targets.get(row.candidateId) ?? row.target];
  /** The row aimed at whoever was picked or named; failing that the only one there is. */
  const aimed = <T>(from: readonly T[], namesOf: (row: T) => readonly string[]): T | null => {
    const named = from.filter((row) =>
      namesOf(row).some((name) => people.includes(name) || (name !== hero && saysName(declaration, name))),
    );
    return named.length ? only(named) : people.length ? null : only(from);
  };
  const take = (toolName: string, row: Row | null) =>
    row && { toolName, candidateId: row.candidateId, digest: row.digest };
  const power = only(picks.powers);
  if (power && actsWith(declaration, power.name))
    return (
      take("exact_combat_power.select", aimed(rows.combatPowers, targetOf)) ??
      take(
        "exact_power_use.select",
        // Out of a fight only heroes can be chosen, so somebody else who was picked is left to the ruling.
        picks.people.some(({ actorId }) => actorId === null) ? null : aimed(rows.powers, (row) => row.targets),
      )
    );
  // A blow in the same breath makes the whole thing an act of its own.
  if (!only(picks.things) || mentionsAttack(declaration)) return null;
  const items = (action: string) => rows.inventory.filter((row) => row.action === action);
  // Nobody names themselves when they drink.
  const own = rows.consumables.filter((row) => row.target === hero && row.consequences[0]?.kind !== "damage");
  if (USES.test(declaration))
    return (
      take("exact_combat_consumable.select", aimed(rows.consumables, targetOf) ?? (people.length ? null : only(own))) ??
      take("exact_inventory_action.select", people.length ? null : only(items("consume")))
    );
  const action = GIVES.test(declaration)
    ? aimed(items("gift"), (row) => (row.recipient ? [row.recipient] : []))
    : DROPS.test(declaration)
      ? only(items("drop"))
      : STOWS.test(declaration)
        ? only(items("unequip"))
        : WIELDS.test(declaration)
          ? only(items("equip"))
          : null;
  return take("exact_inventory_action.select", action);
}

const nameOf = (actorId: string): string =>
  (
    getRepositoryDatabase()
      .prepare(
        `SELECT persona.name name FROM campaign_actors actor
        JOIN campaign_characters character ON character.id=actor.campaign_character_id
        JOIN characters persona ON persona.id=character.character_id WHERE actor.id=?`,
      )
      .get(actorId) as { name: string } | undefined
  )?.name ?? "";

const LINE_CHARS = 60;
const short = (text: string) => (text.length > LINE_CHARS ? `${text.slice(0, LINE_CHARS - 1).trimEnd()}…` : text);
const PICKED =
  "PICKED BY THE PLAYER FOR THIS ACT (data). The words say what happens; these only say with what, how and at whom:";

/** The picks in a few words for whoever plans, rules or narrates; null when there are none or in an assisted campaign. */
export function pickedLines(turn: PrivateAdventureTurn): string | null {
  const entries = turn.sheetContext ?? [];
  if (!entries.length || !isAutonomousCampaign(getRepositoryDatabase(), turn.campaignId)) return null;
  const lines = entries.map(({ reference, label, value }) =>
    reference.section === "people"
      ? `at or with: ${short(label)}, ${short(value)}`
      : reference.section === "proficiencies" || reference.section === "attributes"
        ? `how: ${short(label)}`
        : reference.section === "inventory" || reference.section === "powers"
          ? `with: ${short(label)}`
          : `about: ${short(label)} (${short(value)})`,
  );
  return [PICKED, ...lines].join("\n");
}
