import { z } from "zod";
import { worldTimeSchema } from "./autonomy.js";
import { changeKindSchema, placeLookSchema, turnRollSchema } from "./table-view.js";
import { utcIsoTimestampSchema } from "./domain-primitives.js";

/** A longer story is cut to its latest turns. */
export const MAX_REPLAY_TURNS = 500;

const healthSchema = z.object({ current: z.number().int(), max: z.number().int() }).strict();

const replayFightSchema = z
  .object({
    /** The same number in every turn of one fight. */
    id: z.number().int(),
    round: z.number().int(),
    over: z.boolean(),
    units: z
      .array(
        z
          .object({
            name: z.string(),
            /** Position in `heroes`; null for everybody else. */
            hero: z.number().int().nullable(),
            foe: z.boolean(),
            /** How they fare, in a word or two such as "badly hurt" or "down". */
            state: z.string(),
            out: z.boolean(),
            /** Square on the map; null where the viewer has not seen it. */
            at: z.tuple([z.number().int(), z.number().int()]).nullable(),
          })
          .strict(),
      )
      .max(40),
  })
  .strict();

const replayTurnSchema = z
  .object({
    hero: z.number().int(),
    say: z.string(),
    told: z.string(),
    at: utcIsoTimestampSchema,
    roll: turnRollSchema.nullable(),
    changes: z.array(z.object({ text: z.string(), kind: changeKindSchema }).strict()).max(24),
    /** Something of lasting weight happened: a great discovery, a death, an earlier choice that came back. */
    major: z.boolean(),
    /** Known people named in this turn. */
    people: z.array(z.string()).max(12),
    /** Absent in an assisted campaign. */
    time: worldTimeSchema.nullable(),
    /** After this turn, in the order of `heroes`. `place` is a position in `places`. */
    heroes: z.array(z.object({ place: z.number().int().nullable(), health: healthSchema.nullable() }).strict()).max(12),
    fight: replayFightSchema.nullable(),
  })
  .strict();

/** One room's story turn by turn, as one player lived it. Player-safe: nothing hidden is ever in it. */
export const storyReplaySchema = z
  .object({
    title: z.string(),
    heroes: z.array(z.object({ actorId: z.string(), name: z.string() }).strict()).max(12),
    places: z
      .array(z.object({ name: z.string(), look: placeLookSchema, description: z.string().nullable() }).strict())
      .max(500),
    /** Ground of the fights, one letter for each square; a space is a square the viewer has not seen. */
    maps: z.array(z.object({ fight: z.number().int(), rows: z.array(z.string()).max(80) }).strict()),
    turns: z.array(replayTurnSchema).max(MAX_REPLAY_TURNS),
    /** The beginning was left out, because the story is longer than this can hold. */
    cut: z.boolean(),
    /** What the viewer's heroes still mean to do. */
    aims: z.array(z.object({ hero: z.string(), title: z.string(), open: z.array(z.string()).max(8) }).strict()).max(12),
  })
  .strict();
export type StoryReplay = z.infer<typeof storyReplaySchema>;
export type StoryReplayTurn = z.infer<typeof replayTurnSchema>;
export type StoryReplayFight = z.infer<typeof replayFightSchema>;
