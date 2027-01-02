import { z } from "zod";
import { companionCardSchema, worldTimeSchema } from "./autonomy.js";
import { utcIsoTimestampSchema } from "./domain-primitives.js";

/** Kinds of thing a turn changed. Only picks the icon beside the line, so an unknown case is simply "world". */
export const changeKindSchema = z.enum([
  "person",
  "place",
  "item",
  "money",
  "wound",
  "fight",
  "law",
  "aim",
  "companion",
  "clue",
  "time",
  "world",
]);
export type ChangeKind = z.infer<typeof changeKindSchema>;

/** The roll behind a turn, as the players were told it. */
export const turnRollSchema = z
  .object({
    /** Skill or ability, such as "Sleight of Hand". */
    skill: z.string(),
    total: z.number().int(),
    needed: z.number().int(),
    outcome: z.enum(["success", "partial", "failure"]),
  })
  .strict();
export type TurnRoll = z.infer<typeof turnRollSchema>;

const personSchema = z
  .object({
    name: z.string(),
    /** A few words on who they are; null when nothing public is known. */
    about: z.string().nullable(),
    /** How they take the viewing hero. */
    attitude: z.enum(["hostile", "distrustful", "neutral", "friendly", "devoted"]),
    afraid: z.boolean(),
    /** Short plain words such as "asleep", "out cold", "your captive", "on the ground". */
    state: z.array(z.string()).max(4),
  })
  .strict();

const partyMemberSchema = z
  .object({
    actorId: z.string(),
    name: z.string(),
    /** The hero the viewer is playing now. */
    you: z.boolean(),
    /** Null for a hero nobody plays: the server looks after them. */
    playedBy: z.string().nullable(),
    place: z.string().nullable(),
    health: z.object({ current: z.number().int(), max: z.number().int() }).strict().nullable(),
    /** Poisoned, injured arm and the like, in plain words. */
    conditions: z.array(z.string()).max(8),
    /** Working on a turn at this moment. */
    acting: z.boolean(),
    /** Writing at this moment. Never what they write. */
    typing: z.boolean().optional(),
    /** Set only for a hero nobody plays, once they have said something about themselves. */
    companion: companionCardSchema.nullable(),
  })
  .strict();

const PLACE_LOOKS = [
  "town",
  "indoors",
  "underground",
  "forest",
  "water",
  "mountain",
  "road",
  "works",
  "ruin",
  "sacred",
] as const;
export const placeLookSchema = z.enum(PLACE_LOOKS);

/** Everything the play screen shows beside the story, for one hero. Player-safe: nothing hidden is ever in it. */
export const tableViewSchema = z
  .object({
    scene: z
      .object({
        place: z.string(),
        description: z.string().nullable(),
        /** What the picture should look like. The server reads it from the place's own words. */
        look: placeLookSchema,
      })
      .strict()
      .nullable(),
    /** Absent in an assisted campaign. */
    time: worldTimeSchema.nullable(),
    here: z.array(personSchema).max(12),
    /** People who travel with the party. */
    followers: z.array(companionCardSchema).max(6),
    party: z.array(partyMemberSchema).max(12),
    aims: z
      .array(
        z
          .object({
            title: z.string(),
            steps: z.array(z.object({ text: z.string(), done: z.boolean() }).strict()).max(8),
          })
          .strict(),
      )
      .max(6),
    /** Slow progress everybody can see, such as "The flood rises: 2 of 4". */
    clocks: z
      .array(z.object({ name: z.string(), filled: z.number().int(), segments: z.number().int() }).strict())
      .max(6),
    wanted: z
      .array(
        z
          .object({
            around: z.string(),
            fine: z.number().int(),
            crimes: z.string(),
            /** What the fine is counted in, as the hero's purse names it. */
            currency: z.string().optional(),
          })
          .strict(),
      )
      .max(4),
    fight: z
      .object({
        round: z.number().int(),
        /** Whose turn it is, by public name; null between turns. */
        turnOf: z.string().nullable(),
        yourTurn: z.boolean(),
        goal: z
          .object({ text: z.string(), progress: z.string(), done: z.number().int(), of: z.number().int() })
          .strict()
          .nullable(),
      })
      .strict()
      .nullable(),
    /**
     * Whether the viewing hero has taken a turn in this room before, however long ago. Absent from older servers; the
     * play screen then judges by the story it has read.
     */
    played: z.boolean().optional(),
    /** First moves that fit this moment, for the viewer to edit. Never sent by themselves. */
    ideas: z.array(z.object({ label: z.string(), text: z.string() }).strict()).max(3),
    at: utcIsoTimestampSchema,
  })
  .strict();
export type TableView = z.infer<typeof tableViewSchema>;
export type PlaceLook = (typeof PLACE_LOOKS)[number];
