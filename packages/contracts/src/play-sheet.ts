import { z } from "zod";
import { resourceIdSchema, utcIsoTimestampSchema } from "./domain-primitives.js";
import { sheetContextEntrySchema } from "./sheet-references.js";

/** What makes sense to do with an entry at this moment. The player still writes the words; nothing acts by itself. */
export const playIntentSchema = z.enum([
  "attack",
  "trick",
  "threaten",
  "give",
  "drop",
  "wield",
  "stow",
  "use",
  "cast",
  "show",
  "ask-about",
  "mention",
]);
export type PlayIntent = z.infer<typeof playIntentSchema>;

/** Every entry says what to attach to a turn when it is picked, and what can be done with it now. */
const entry = {
  /** `pick.reference` goes into the turn's `sheetReferences`; label and value are what a chip shows. */
  pick: sheetContextEntrySchema,
  can: z.array(playIntentSchema).min(1).max(playIntentSchema.options.length),
};
const whole = z.number().int();
const count = whole.min(0);

/** What every carried thing has in common. */
const carried = {
  name: z.string(),
  quantity: whole.min(1),
  /** Worth of one piece in the campaign's main coin, rounded down; null when it has no price. */
  worth: count.nullable(),
  /** Worn, magical or dear: a ruling never takes it, and dropping it is asked about first. */
  important: z.boolean(),
  /** Where it came from, such as "Taken from Rennick Voss"; null when nobody wrote that down. */
  from: z.string().nullable(),
};

export const playSheetSchema = z
  .object({
    who: z
      .object({
        actorId: resourceIdSchema,
        name: z.string(),
        ancestry: z.string(),
        background: z.string(),
        level: whole.min(1),
        classes: z.array(z.object({ name: z.string(), level: whole }).strict()).max(16),
        /** Experience on the way to the next level. Absent at the highest level, and where levels are given by hand. */
        progress: z.object({ from: count, now: count, next: count }).strict().optional(),
      })
      .strict(),
    health: z
      .object({
        current: count,
        max: count,
        /** Lost before health is, and gone after the fight. Absent when there is none. */
        temporary: count.optional(),
      })
      .strict()
      .nullable(),
    /** Null when the worn gear cannot be read. */
    armour: whole.nullable(),
    /** Added to the die that decides who acts first. */
    initiative: whole,
    /** Feet in one turn, with a heavy load or a bad leg already counted. */
    speed: count,
    abilities: z
      .array(
        z
          .object({
            ...entry,
            id: z.string(),
            name: z.string(),
            /** Three letters, such as "Dex". */
            short: z.string(),
            score: whole,
            modifier: whole,
            /** A trouble the hero has makes these rolls harder. */
            hampered: z.boolean(),
          })
          .strict(),
      )
      .max(6),
    skills: z
      .array(
        z
          .object({
            ...entry,
            id: z.string(),
            name: z.string(),
            /** Id of the ability behind it. */
            ability: z.string(),
            /** Everything added to the die. */
            bonus: whole,
            trained: z.boolean(),
            hampered: z.boolean(),
          })
          .strict(),
      )
      .max(18),
    /** What is in hand comes first. */
    weapons: z
      .array(
        z
          .object({
            ...entry,
            ...carried,
            inHand: z.boolean(),
            /** Why it cannot be used now, such as both hands being needed; null when it can. */
            notNow: z.string().nullable(),
            attackBonus: whole,
            damage: z.object({ dice: z.string(), bonus: whole, type: z.string() }).strict(),
            /** Reach in melee; null for something that only shoots. */
            reachFeet: whole.nullable(),
            /** How far it shoots or flies. */
            range: z.object({ normalFeet: whole, longFeet: whole }).strict().nullable(),
            twoHanded: z.boolean(),
            /** For something that shoots: shots left, or null when nobody counts them. */
            ammunition: z.object({ left: count.nullable() }).strict().nullable(),
          })
          .strict(),
      )
      .max(100),
    magic: z
      .object({
        attackBonus: whole,
        saveDc: whole,
        slots: z.array(z.object({ level: whole, left: count, max: count }).strict()).max(20),
        /** By level, cantrips (0) first. */
        spells: z
          .array(
            z
              .object({
                ...entry,
                name: z.string(),
                level: whole.min(0).max(9),
                about: z.string(),
                castingTime: z.string(),
                rangeFeet: count,
                concentration: z.boolean(),
                ready: z.boolean(),
                /** Why not now, as part of a sentence: "no spell slot left; a rest brings them back". Null when it is ready. */
                notNow: z.string().nullable(),
              })
              .strict(),
          )
          .max(256),
      })
      .strict()
      .nullable(),
    features: z
      .array(
        z
          .object({
            ...entry,
            name: z.string(),
            about: z.string(),
            uses: z.object({ left: count, max: count }).strict().nullable(),
            /** Works by itself and is never used. */
            passive: z.boolean(),
            ready: z.boolean(),
            notNow: z.string().nullable(),
          })
          .strict(),
      )
      .max(256),
    /** Counted things besides health and spell slots, such as hit dice. */
    resources: z.array(z.object({ ...entry, name: z.string(), left: count, max: count }).strict()).max(64),
    /** Everything carried that is no weapon; what is worn comes first. */
    things: z
      .array(
        z
          .object({
            ...entry,
            ...carried,
            state: z.enum(["worn", "held", "carried"]),
            kind: z.enum(["armour", "consumable", "tool", "gear", "keepsake"]),
          })
          .strict(),
      )
      .max(1_000),
    conditions: z
      .array(
        z
          .object({
            ...entry,
            name: z.string(),
            /** What it makes harder, in plain words. */
            harder: z.string(),
          })
          .strict(),
      )
      .max(8),
    money: z
      .object({ ...entry, amount: count, currency: z.string() })
      .strict()
      .nullable(),
    aims: z
      .array(
        z
          .object({
            ...entry,
            title: z.string(),
            steps: z.array(z.object({ text: z.string(), done: z.boolean() }).strict()).max(8),
          })
          .strict(),
      )
      .max(6),
    /** What the hero cares about, from the character's own page. */
    ties: z
      .array(z.object({ ...entry, kind: z.enum(["goal", "ideal", "bond", "flaw"]), text: z.string() }).strict())
      .max(4),
    /** What everybody knows of the hero by now, newest first. */
    known: z.array(z.string()).max(8),
    at: utcIsoTimestampSchema,
  })
  .strict();
export type PlaySheet = z.infer<typeof playSheetSchema>;
