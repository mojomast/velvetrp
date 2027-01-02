/**
 * The character sheet as somebody plays from it: every entry with its real number, whether it can be used now, and
 * the exact reference to attach to a turn. The numbers come from the code that rolls, never from a copy of them, and
 * everything is read in one go because the screen asks again after every turn.
 */
import type DatabaseDriver from "better-sqlite3";
import {
  itemCatalogDefinitionSchema,
  skillReference,
  type ActorCondition,
  type PlayIntent,
  type PlaySheet,
  type SheetContextEntry,
  type SheetReference,
} from "@velvet/contracts";
import type { z } from "zod";
import { resolveCampaignRuleset } from "../../rulesets/campaignBinding.js";
import { checkInput, readCheckSheet, skillProficient } from "../adventureCheckRepo.js";
import { shotsLeft } from "../encounter/actionPlanners/rangedCandidates.js";
import { walkingSpeed } from "../encounter/actionPlanners/turnEconomy.js";
import { resolveCombatArmorClassBonus } from "../encounter/combatConditionRuntime.js";
import { spellCasterStats } from "../encounter/effectHandlers/spellAttack.js";
import { MELEE_REACH_FEET } from "../encounter/combatReach.js";
import { foldName } from "../foldName.js";
import { readPowerStates } from "../powerRepo.js";
import { SKILLS } from "../skills.js";
import { resolveSrdEquipment, weaponSkill } from "../srdEquipmentRuntime.js";
import { ACTOR_CONDITIONS, actorConditions, hamperedMode } from "./actorCondition.js";
import { actorHealth, actorPurse } from "./actorPurse.js";
import { aimsOf, backgroundOf } from "./heroGoals.js";
import { goldOf, keepsakesOf } from "./loot.js";
import { furtherEntries, peopleInSight } from "./pickable.js";
import { whyNotNow } from "./powerWords.js";
import { controlsActor, isGm, isImportantItem, isMember, worldSlug } from "./worldEffects.js";
import { handThings, readinessAmong } from "./wield.js";

type Item = z.infer<typeof itemCatalogDefinitionSchema>;
interface ItemRow {
  entryId: string;
  packId: string;
  packVersion: string;
  definitionId: string;
  quantity: number;
  equipped: number;
  slot: string | null;
  createdAt: string;
  json: string;
}

const signed = (value: number) => (value >= 0 ? `+${value}` : String(value));
const named = (id: string) =>
  id
    .split(/[-_.:]+/u)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
const pick = (reference: SheetReference, label: string, value: string): SheetContextEntry => ({
  reference,
  label: label.slice(0, 400),
  value: value.slice(0, 400) || label,
});

/** Notes for whoever maintains the catalogue mean nothing to a player. */
const plainAbout = (text: string): string =>
  text
    .split(/(?<=[.!?])\s+/u)
    .filter((sentence) => !/\b(?:runtime|metadata|executable|pinned|catalogu?e|bounded)\b/iu.test(sentence))
    .join(" ")
    .replace(/ with [^.]*replay-safe execution/iu, "")
    .slice(0, 600);

const HARDER: Record<ActorCondition, string> = {
  poisoned: "Every roll, and every blow you strike",
  exhausted: "Every roll, and every blow you strike",
  frightened: "Every roll, and every blow you strike",
  blinded: "Dexterity and Wisdom rolls, and every blow you strike",
  "injured-arm": "Strength and Dexterity rolls, and every blow you strike",
  "injured-leg": "Strength and Dexterity rolls; you move at half speed in a fight",
};
/** Passing marks and bookkeeping that have a place of their own on the sheet, or none. */
const NOT_KNOWN = /^(?:carr(?:ies|ying|ied)-|condition-|wanted|principle-|last-)/u;

/** Where things came from: taken from somebody, or handed over by another hero. */
function originsOf(db: DatabaseDriver.Database, campaignId: string, actorId: string) {
  const thefts = db
    .prepare(
      `SELECT command.occurred_at at,npc.public_name victim,json_extract(applied.value,'$.effect.label') label,
        json_extract(applied.value,'$.summary') summary
      FROM world_effect_commands command JOIN json_each(command.result_json,'$.applied') applied
      JOIN campaign_npcs_v28 npc ON npc.campaign_id=command.campaign_id
        AND npc.npc_id=json_extract(command.request_json,'$.deed.npcId')
      WHERE command.campaign_id=? AND command.actor_id=? AND instr(command.request_json,'"theft"')>0
        AND command.timeline_id=(SELECT active_timeline_id FROM campaigns WHERE id=command.campaign_id)
        AND json_extract(command.request_json,'$.deed.kind')='theft'
        AND json_extract(applied.value,'$.effect.kind')='item.gain' ORDER BY command.rowid DESC LIMIT 40`,
    )
    .all(campaignId, actorId) as { at: string; victim: string; label: string; summary: string | null }[];
  const gifts = new Map(
    (
      db
        .prepare(
          `SELECT json_extract(command.canonical_request_json,'$.entryId') id,persona.name giver
          FROM rpg_m15_commands_v25 command
          JOIN campaign_actors actor ON actor.campaign_id=command.campaign_id AND actor.id=command.actor_id
          JOIN campaign_characters hero ON hero.id=actor.campaign_character_id
          JOIN characters persona ON persona.id=hero.character_id
          WHERE command.campaign_id=? AND command.command_type='transfer_inventory_item'
            AND json_extract(command.canonical_request_json,'$.recipientActorId')=? ORDER BY command.rowid`,
        )
        .all(campaignId, actorId) as { id: string; giver: string }[]
    ).map(({ id, giver }) => [id, `From ${giver}`]),
  );
  /** A theft and what it put in the pack are written in the same breath. */
  const SAME_MOMENT_MS = 5_000;
  return {
    entry: (row: ItemRow, name: string): string | null => {
      const theft = thefts.find(({ at, summary }) => {
        const since = Date.parse(row.createdAt) - Date.parse(at);
        return since >= 0 && since < SAME_MOMENT_MS && foldName(summary ?? "").includes(foldName(name));
      });
      return gifts.get(row.entryId) ?? (theft ? `Taken from ${theft.victim}` : null);
    },
    keepsake: (label: string): string | null => {
      const theft = thefts.find((value) => worldSlug(value.label, 52) === worldSlug(label, 52));
      return theft ? `Taken from ${theft.victim}` : null;
    },
  };
}

/** Null when the viewer may not look at this hero's sheet, or the hero is not of this room. */
export function playSheet(
  db: DatabaseDriver.Database,
  principalId: string,
  campaignId: string,
  sessionId: string,
  actorId: string,
  at: string,
): PlaySheet | null {
  if (!isMember(db, principalId, campaignId)) return null;
  if (!isGm(db, principalId, campaignId) && !controlsActor(db, principalId, campaignId, actorId)) return null;
  const hero = db
    .prepare(
      `SELECT persona.name,actor.sheet_id sheetId,actor.campaign_character_id characterId,progression.level,
        progression.derived_json derived,progression.class_pack_id class_pack_id,
        progression.class_pack_version class_pack_version,progression.class_definition_id class_definition_id,
        progression.total_xp xp,profile.mode levelling,profile.thresholds_json thresholds
      FROM campaign_sessions room JOIN session_characters participant ON participant.session_id=room.session_id
      JOIN campaign_characters character ON character.campaign_id=room.campaign_id
        AND character.character_id=participant.character_id
      JOIN campaign_actors actor ON actor.campaign_id=character.campaign_id AND actor.campaign_character_id=character.id
      JOIN characters persona ON persona.id=participant.character_id
      JOIN character_progression_v23 progression ON progression.campaign_character_id=character.id
      JOIN rpg_progression_profiles_v23 profile ON profile.profile_id=progression.profile_id
      WHERE room.campaign_id=? AND room.session_id=? AND actor.id=?`,
    )
    .get(campaignId, sessionId, actorId) as
    | {
        name: string;
        sheetId: string;
        characterId: string;
        level: number;
        derived: string;
        class_pack_id: string;
        class_pack_version: string;
        class_definition_id: string;
        xp: number;
        levelling: string;
        thresholds: string;
      }
    | undefined;
  if (!hero) return null;
  const derived = JSON.parse(hero.derived) as { initiative: number; speed: number; armorClass?: number };
  const { module, rulesetId } = resolveCampaignRuleset(db, campaignId);
  const sheet = rulesetId === "dnd-5e" ? readCheckSheet(db, campaignId, hero.sheetId) : null;
  const definitionName = (kind: string, packId: string, packVersion: string, id: string): string =>
    (
      db
        .prepare(
          `SELECT json_extract(definition_json,'$.name') name FROM rpg_catalog_definitions
          WHERE pack_id=? AND pack_version=? AND kind=? AND definition_id=?`,
        )
        .get(packId, packVersion, kind, id) as { name: string } | undefined
    )?.name ?? named(id.split(":").at(-1)!);

  // The moment
  const health = actorHealth(db, campaignId, actorId);
  const temporary = db
    .prepare(
      `SELECT extra.hit_points amount FROM combat_temporary_hit_points_v62 extra
      JOIN combatant ON combatant.combatant_id=extra.combatant_id
      JOIN encounter fight ON fight.encounter_id=extra.encounter_id AND fight.status='active'
      WHERE combatant.campaign_id=? AND combatant.actor_id=? AND extra.hit_points>0`,
    )
    .get(campaignId, actorId) as { amount: number } | undefined;
  const people = peopleInSight(db, campaignId, sessionId, actorId);
  const company = people.length > 0;
  const fighting = people.some(({ combatantId }) => combatantId !== null);
  /** Only a hero on their feet does anything; whoever is down can still be spoken of. */
  const able = !health || health.current > 0;
  const can = (...intents: (PlayIntent | false)[]): PlayIntent[] => [
    ...(able ? intents.filter((intent) => intent !== false) : []),
    "mention",
  ];
  const troubles = actorConditions(db, campaignId, actorId);
  const further = new Map(
    furtherEntries(db, campaignId, actorId).map((entry) => [
      `${entry.reference.section}\0${entry.reference.key}`,
      entry,
    ]),
  );
  const furtherPick = (section: SheetReference["section"], key: string) => further.get(`${section}\0${key}`)!;

  // Abilities and skills: what the die is thrown with, taken from the very function that adds it up.
  const DIE = 10;
  const bonusOf = (ability: (typeof SKILLS)[number][2] | "constitution", skillId: string | null): number =>
    module.resolveCheck({ d20: DIE, ...checkInput(module, sheet!, ability, skillId), dc: DIE }).total - DIE;
  const hampers = (ability: string) => hamperedMode(troubles, ability, "normal") !== "normal";
  const ABILITY_ORDER = ["strength", "dexterity", "constitution", "intelligence", "wisdom", "charisma"] as const;
  const abilities = !sheet
    ? []
    : ABILITY_ORDER.map((id): PlaySheet["abilities"][number] => {
        const modifier = bonusOf(id, null);
        return {
          pick: pick({ section: "attributes", key: id }, named(id), signed(modifier)),
          can: can("use"),
          id,
          name: named(id),
          short: named(id).slice(0, 3),
          score: sheet.scores[id],
          modifier,
          hampered: hampers(id),
        };
      });
  const skills = !sheet
    ? []
    : SKILLS.map(([id, name, ability]): PlaySheet["skills"][number] => {
        const bonus = bonusOf(ability, id);
        const trained = skillProficient(sheet, id);
        return {
          pick: pick(skillReference(id), name, `${signed(bonus)}${trained ? ", trained" : ""}`),
          can: can(
            "use",
            fighting &&
              ["athletics", "acrobatics", "sleight-of-hand", "deception", "intimidation"].includes(id) &&
              "trick",
            company && id === "intimidation" && "threaten",
          ),
          id,
          name,
          ability,
          bonus,
          trained,
          hampered: hampers(ability),
        };
      });

  // Things
  const rows = db
    .prepare(
      `SELECT entry.entry_id entryId,entry.item_pack_id packId,entry.item_pack_version packVersion,
        entry.item_definition_id definitionId,entry.quantity,entry.equipped,entry.slot_key slot,
        entry.created_at createdAt,definition.definition_json json
      FROM rpg_inventory_entries_v25 entry JOIN rpg_catalog_definitions definition
        ON definition.pack_id=entry.item_pack_id AND definition.pack_version=entry.item_pack_version
        AND definition.kind='item' AND definition.definition_id=entry.item_definition_id
      WHERE entry.campaign_id=? AND entry.actor_id=? ORDER BY entry.equipped DESC,entry.created_at,entry.entry_id`,
    )
    .all(campaignId, actorId) as ItemRow[];
  const origins = originsOf(db, campaignId, actorId);
  const weapons: PlaySheet["weapons"] = [];
  const things: PlaySheet["things"] = [];
  let equipment: ReturnType<typeof resolveSrdEquipment> | null = null;
  if (sheet)
    try {
      equipment = resolveSrdEquipment(db, campaignId, actorId);
    } catch {
      // Gear the rules cannot read; the sheet says so by leaving the armour out.
    }
  const inHands = handThings(db, campaignId, actorId);
  const giving = (inUse: boolean): (PlayIntent | false)[] => [
    company && !inUse && "give",
    !inUse && "drop",
    company && "show",
    company && "ask-about",
  ];
  for (const row of rows) {
    const { name, mechanics } = JSON.parse(row.json) as Item;
    const inUse = row.equipped === 1;
    const reference: SheetReference = { section: "inventory", key: `item:${row.entryId}` };
    const carried = {
      name,
      quantity: row.quantity,
      worth: mechanics.price ? goldOf(db, mechanics.price as Parameters<typeof goldOf>[1]) : null,
      important: isImportantItem(db, row),
      from: origins.entry(row, name),
    };
    const profile = mechanics.engineDetails?.equipmentProfile;
    if (profile?.kind === "weapon" && sheet && module.mechanics) {
      const { attackAbility, proficient } = weaponSkill(db, campaignId, { ...hero, sheet_id: hero.sheetId }, profile);
      const attack = module.mechanics.resolveAttack({
        rolls: [DIE],
        abilityScore: sheet.scores[attackAbility],
        proficiencyBonus: proficient ? module.proficiencyBonus(hero.level) : 0,
        armorClass: DIE,
      });
      const held = equipment?.weapon?.entryId === row.entryId ? equipment.weapon : null;
      const { die, type } = held?.damage ?? profile.damage;
      const property = <T extends string>(wanted: T) =>
        profile.properties.find((value): value is Extract<typeof value, { property: T }> => value.property === wanted);
      const shoots = property("ammunition");
      const shots = shoots ? shotsLeft(db, campaignId, actorId) : null;
      const readiness = readinessAmong(inHands, row.entryId);
      const notNow =
        shoots && !shots
          ? "You have nothing left to shoot with it."
          : readiness && "refusal" in readiness
            ? readiness.refusal
            : null;
      const bonus = module.abilityModifier(sheet.scores[attackAbility]);
      const attackBonus = attack.total - DIE;
      const range = shoots?.range ?? property("thrown")?.range ?? null;
      weapons.push({
        pick: pick(reference, name, `${inUse ? "in hand" : "not in hand"}, ${signed(attackBonus)} to hit`),
        can: can(
          company && !notNow && "attack",
          company && !notNow && "trick",
          company && !notNow && "threaten",
          inUse ? !fighting && "stow" : !notNow && "wield",
          ...giving(inUse),
        ),
        ...carried,
        inHand: inUse,
        notNow,
        attackBonus,
        damage: { dice: `${die.count}d${die.sides}`, bonus, type },
        reachFeet: profile.attackType === "ranged" ? null : (property("reach")?.reachFeet ?? MELEE_REACH_FEET),
        range: range && { normalFeet: range.normalFeet, longFeet: range.longFeet },
        twoHanded: Boolean(property("two-handed")),
        ammunition: shoots ? { left: shots ? shots.left : 0 } : null,
      });
      continue;
    }
    const state = !inUse ? "carried" : row.slot === "hand" ? "held" : "worn";
    things.push({
      pick: pick(reference, name, row.quantity > 1 ? `${row.quantity} of them` : state),
      can: can("use", inUse ? !fighting && "stow" : Boolean(mechanics.slot) && !fighting && "wield", ...giving(inUse)),
      ...carried,
      state,
      kind: mechanics.category === "armor" ? "armour" : mechanics.category === "weapon" ? "gear" : mechanics.category,
    });
  }
  for (const keepsake of keepsakesOf(db, campaignId, actorId))
    things.push({
      pick: furtherPick("inventory", `item:${keepsake.id}`),
      can: can("use", ...giving(false)),
      name: keepsake.label,
      quantity: keepsake.quantity,
      worth: null,
      important: false,
      from: origins.keepsake(keepsake.label),
      state: "carried",
      kind: "keepsake",
    });

  // Magic and features
  const known = db
    .prepare(
      `SELECT known.kind,known.pack_id packId,known.pack_version packVersion,known.definition_id definitionId
      FROM character_known_powers_v23 known
      JOIN campaign_catalog_current_pins pin ON pin.campaign_id=? AND pin.pack_id=known.pack_id
        AND pin.pack_version=known.pack_version
      JOIN rpg_catalog_definition_visibility visibility ON visibility.pack_id=known.pack_id
        AND visibility.pack_version=known.pack_version AND visibility.kind=known.kind
        AND visibility.definition_id=known.definition_id AND visibility.publicly_reachable=1
      WHERE known.campaign_character_id=? ORDER BY known.kind,known.definition_id`,
    )
    .all(campaignId, hero.characterId) as Parameters<typeof readPowerStates>[3];
  const powers = readPowerStates(db, campaignId, actorId, known);
  const spells: NonNullable<PlaySheet["magic"]>["spells"] = [];
  const features: PlaySheet["features"] = [];
  powers.definitions.forEach(({ reference, definition, spellLevel }, index) => {
    const { name, description, mechanics } = definition;
    const key = JSON.stringify([reference.kind, reference.packId, reference.packVersion, reference.definitionId]);
    const about = plainAbout(description);
    const slow = fighting && "castingTime" in mechanics && /minute|hour/u.test(mechanics.castingTime ?? "");
    const notNow = whyNotNow(powers, index) ?? (slow ? "takes too long in a fight" : null);
    const ready = notNow === null;
    const value = ready ? "ready" : notNow;
    if ("level" in mechanics && spellLevel !== null)
      spells.push({
        pick: pick(
          { section: "powers", key },
          name,
          spellLevel ? `level ${spellLevel}, ${value}` : `cantrip, ${value}`,
        ),
        can: can(ready && "cast", company && "ask-about"),
        name,
        level: spellLevel,
        about,
        castingTime: (mechanics.castingTime ?? mechanics.actionCost).replaceAll("-", " "),
        rangeFeet: mechanics.range,
        concentration: mechanics.concentration,
        ready,
        notNow,
      });
    else {
      const uses = powers.uses.find(({ powerRef }) => powerRef.definitionId === reference.definitionId);
      const passive = mechanics.actionCost === "passive";
      features.push({
        pick: pick({ section: "powers", key }, name, passive ? "always at work" : value),
        can: can(!passive && ready && "use", company && "ask-about"),
        name,
        about,
        uses: uses ? { left: uses.current, max: uses.max } : null,
        passive,
        ready,
        notNow,
      });
    }
  });
  const caster = spells.length || powers.slots.length ? spellCasterStats(db, campaignId, actorId) : null;

  const purse = actorPurse(db, campaignId, actorId);
  const background = backgroundOf(db, campaignId, actorId);
  const origin = db
    .prepare(
      `SELECT race_pack_id racePack,race_pack_version raceVersion,race_definition_id race,
        background_pack_id backgroundPack,background_pack_version backgroundVersion,background_definition_id background
      FROM rpg_campaign_sheets WHERE campaign_id=? AND id=?`,
    )
    .get(campaignId, hero.sheetId) as Record<string, string>;
  const classes = db
    .prepare(
      `SELECT pack_id packId,pack_version packVersion,definition_id id,level FROM rpg_character_classes
      WHERE campaign_id=? AND sheet_id=? ORDER BY position`,
    )
    .all(campaignId, hero.sheetId) as { packId: string; packVersion: string; id: string; level: number }[];
  const initiative =
    sheet && module.mechanics
      ? module.mechanics.resolveInitiative([{ id: actorId, dexterityScore: sheet.scores.dexterity, roll: DIE }])[0]!
          .total - DIE
      : derived.initiative;
  const steps = JSON.parse(hero.thresholds) as { level: number; xp: number }[];
  const needed = (level: number) => steps.find((step) => step.level === level)?.xp;
  const next = hero.levelling === "xp" ? needed(hero.level + 1) : undefined;
  return {
    who: {
      actorId,
      name: hero.name,
      ancestry: definitionName("race", origin.racePack!, origin.raceVersion!, origin.race!),
      background: definitionName("background", origin.backgroundPack!, origin.backgroundVersion!, origin.background!),
      level: hero.level,
      classes: classes.map(({ packId, packVersion, id, level }) => ({
        name: definitionName("class", packId, packVersion, id),
        level,
      })),
      ...(next === undefined ? {} : { progress: { from: needed(hero.level) ?? 0, now: hero.xp, next } }),
    },
    health: health && { ...health, ...(temporary ? { temporary: temporary.amount } : {}) },
    armour: equipment
      ? equipment.armorClass + resolveCombatArmorClassBonus(db, campaignId, actorId, at)
      : sheet
        ? null
        : (derived.armorClass ?? null),
    initiative,
    speed: sheet ? walkingSpeed(db, campaignId, actorId, derived.speed, equipment) : derived.speed,
    abilities,
    skills,
    weapons,
    magic: caster
      ? {
          ...caster,
          slots: powers.slots.map(({ level, current, max }) => ({ level, left: current, max })),
          spells: spells.sort((a, b) => a.level - b.level || a.name.localeCompare(b.name)),
        }
      : null,
    features: features.sort((a, b) => Number(a.passive) - Number(b.passive)),
    resources: (
      db
        .prepare(
          `SELECT name id,current,max FROM rpg_actor_resources WHERE campaign_id=? AND actor_id=? AND max>0
          AND name NOT IN ('health','inventory-capacity','exhaustion') AND name NOT GLOB '*slot-*' ORDER BY name`,
        )
        .all(campaignId, actorId) as { id: string; current: number; max: number }[]
    ).map(({ id, current, max }) => ({
      pick: pick({ section: "resources", key: id }, named(id), `${current} of ${max}`),
      can: can(),
      name: named(id),
      left: current,
      max,
    })),
    things,
    conditions: troubles.map((condition) => ({
      pick: furtherPick("effects", `condition:${condition}`),
      can: can(company && "ask-about"),
      name: ACTOR_CONDITIONS[condition].label,
      harder: HARDER[condition],
    })),
    money: purse
      ? {
          pick: furtherPick("resources", "money"),
          can: can(company && purse.balance > 0 && "give", company && "show"),
          amount: purse.balance,
          currency: purse.currency,
        }
      : null,
    aims: aimsOf(db, campaignId, actorId)
      .slice(0, 6)
      .map(({ id, title, steps }) => ({
        pick: furtherPick("story", `aim:${id}`),
        can: can(company && "ask-about"),
        title,
        steps: steps.slice(0, 8).map(({ text, done }) => ({ text, done })),
      })),
    ties: (["goal", "ideal", "bond", "flaw"] as const).flatMap((kind) => {
      const text = background[kind];
      return text ? [{ pick: furtherPick("story", `tie:${kind}`), can: can(), kind, text }] : [];
    }),
    known: (
      db
        .prepare(
          `SELECT predicate,value_text value FROM world_facts WHERE campaign_id=? AND subject_kind='actor'
          AND subject_id=? AND visibility='public' AND superseded_at IS NULL ORDER BY rowid DESC LIMIT 60`,
        )
        .all(campaignId, actorId) as { predicate: string; value: string }[]
    )
      .filter(({ predicate }) => !NOT_KNOWN.test(predicate))
      .slice(0, 8)
      .map(({ predicate, value }) =>
        value.split(" ").length >= 4 ? value : `${named(predicate.replaceAll("-", " "))}: ${value}`,
      ),
    at,
  };
}
