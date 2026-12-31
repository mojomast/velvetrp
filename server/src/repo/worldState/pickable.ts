/**
 * What a player can point at besides the plain entries of the character sheet: the people in sight, skills nobody
 * taught the hero, keepsakes, troubles, money, and what the hero is about. Only what the player may see is found here,
 * so a reference to somebody hidden is refused in the same words as one to somebody who does not exist.
 */
import type DatabaseDriver from "better-sqlite3";
import { sheetReferenceKey, type SheetContextEntry, type SheetReference } from "@velvet/contracts";
import { activeEncounterOf, npcBehindCombatant } from "../autopilotReadRepo.js";
import { foldName } from "../foldName.js";
import { SKILLS } from "../skills.js";
import { ACTOR_CONDITIONS, actorConditions } from "./actorCondition.js";
import { actorPurse } from "./actorPurse.js";
import { aimsOf, backgroundOf } from "./heroGoals.js";
import { keepsakesOf } from "./loot.js";
import { companionsOf, locationOfActor } from "./partyTravel.js";
import { publicNameOf } from "./worldStateNames.js";

/** Somebody the hero can see now. Ids stay on the server; players only ever use the name. */
export interface PersonInSight {
  name: string;
  npcId: string | null;
  actorId: string | null;
  /** Set while they take part in the hero's fight. */
  combatantId: string | null;
  side: "opponent" | "friend" | null;
}

export function peopleInSight(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  actorId: string,
): PersonInSight[] {
  const visible = (npcId: string) => {
    const npc = publicNameOf(db, campaignId, "npc", npcId);
    return npc && !npc.hidden ? npc.name : null;
  };
  const encounter = activeEncounterOf(db, campaignId, sessionId);
  const own = encounter?.combatants.find((value) => value.actorId === actorId);
  const fighters = (own ? encounter!.combatants : []).flatMap((value): PersonInSight[] => {
    if (value === own || value.status === "fled" || value.status === "dead") return [];
    const npcId = value.kind === "enemy" ? npcBehindCombatant(db, campaignId, value.combatantId) : null;
    const name = npcId ? visible(npcId) : value.name;
    return name
      ? [
          {
            name,
            npcId,
            actorId: value.actorId,
            combatantId: value.combatantId,
            side: value.team === own!.team ? "friend" : "opponent",
          },
        ]
      : [];
  });
  const here = locationOfActor(db, campaignId, sessionId, actorId);
  const present = db
    .prepare(
      `SELECT presence.npc_id id FROM campaign_npc_presence_v43 presence
      WHERE presence.campaign_id=? AND presence.session_id=? AND presence.state='present' AND presence.location_id=?
        AND NOT EXISTS(SELECT 1 FROM world_entity_status status WHERE status.campaign_id=presence.campaign_id
          AND status.entity_kind='npc' AND status.entity_id=presence.npc_id AND status.status<>'alive')
      ORDER BY presence.npc_id LIMIT 40`,
    )
    .all(campaignId, sessionId, here) as { id: string }[];
  const fighting = new Set(fighters.flatMap(({ npcId, actorId: hero }) => [npcId, hero]));
  return [
    ...fighters,
    ...present.flatMap(({ id }): PersonInSight[] => {
      const name = fighting.has(id) ? null : visible(id);
      return name ? [{ name, npcId: id, actorId: null, combatantId: null, side: null }] : [];
    }),
    ...companionsOf(db, campaignId, sessionId, actorId)
      .filter(({ id }) => !fighting.has(id))
      .map(({ id, name }): PersonInSight => ({
        name,
        npcId: null,
        actorId: id,
        combatantId: null,
        side: "friend",
      })),
  ];
}

/** The one person in sight with that public name. Somebody still standing in the fight comes before a bystander. */
export const personNamed = (people: readonly PersonInSight[], name: string): PersonInSight | null =>
  people.find((person) => foldName(person.name) === foldName(name)) ?? null;

const TIE_LABELS = { goal: "Goal", ideal: "Ideal", bond: "Bond", flaw: "Flaw" } as const;

/** The entries beside those of the sheet itself, people left out. */
export function furtherEntries(db: DatabaseDriver.Database, campaignId: string, actorId: string): SheetContextEntry[] {
  const entry = (section: SheetReference["section"], key: string, label: string, value: string): SheetContextEntry => ({
    reference: { section, key },
    label: label.slice(0, 400),
    value: value.slice(0, 4_000),
  });
  const purse = actorPurse(db, campaignId, actorId);
  const background = backgroundOf(db, campaignId, actorId);
  return [
    ...SKILLS.map(([id, name]) => entry("proficiencies", JSON.stringify(["skill", id]), name, "a skill")),
    ...keepsakesOf(db, campaignId, actorId).map(({ id, label, quantity }) =>
      entry("inventory", `item:${id}`, label, `Quantity ${quantity} · Not equipped`),
    ),
    ...actorConditions(db, campaignId, actorId).map((condition) =>
      entry("effects", `condition:${condition}`, ACTOR_CONDITIONS[condition].label, "a lasting trouble"),
    ),
    ...(purse ? [entry("resources", "money", "Money", `${purse.balance} ${purse.currency}`)] : []),
    ...aimsOf(db, campaignId, actorId).map(({ id, title, steps }) =>
      entry("story", `aim:${id}`, title, steps.map(({ text, done }) => `${text}${done ? " (done)" : ""}`).join("; ")),
    ),
    ...(Object.keys(TIE_LABELS) as (keyof typeof TIE_LABELS)[]).flatMap((tie) => {
      const text = background[tie];
      return text ? [entry("story", `tie:${tie}`, TIE_LABELS[tie], text)] : [];
    }),
  ];
}

/** Resolves a reference the sheet does not list itself; null when the player may not point at any such thing. */
export function resolveFurtherReference(
  db: DatabaseDriver.Database,
  room: { campaignId: string; sessionId: string; actorId: string },
  reference: SheetReference,
): SheetContextEntry | null {
  const { campaignId, sessionId, actorId } = room;
  if (reference.section !== "people")
    return (
      furtherEntries(db, campaignId, actorId).find(
        (entry) => sheetReferenceKey(entry.reference) === sheetReferenceKey(reference),
      ) ?? null
    );
  const person = personNamed(peopleInSight(db, campaignId, sessionId, actorId), reference.key);
  const value = !person
    ? null
    : person.side === "opponent"
      ? "an opponent in this fight"
      : person.actorId
        ? "another hero"
        : "a person here";
  return person && value ? { reference, label: person.name, value } : null;
}
