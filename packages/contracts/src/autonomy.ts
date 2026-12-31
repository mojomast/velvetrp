import { z } from "zod";
import { resourceIdSchema, utcIsoTimestampSchema } from "./domain-primitives.js";
import { fightGoalSchema, stuntKindSchema, worldEffectListSchema } from "./world-effects.js";

export const campaignAutonomyLevelSchema = z.enum(["assisted", "autopilot", "full"]);
export type CampaignAutonomyLevel = z.infer<typeof campaignAutonomyLevelSchema>;
const beatsSchema = z.number().int().min(0).max(5);
const revisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const campaignAutonomySchema = z
  .object({
    campaignId: resourceIdSchema,
    level: campaignAutonomyLevelSchema,
    maxBeatsPerTurn: beatsSchema,
    revision: revisionSchema,
    updatedAt: utcIsoTimestampSchema.nullable(),
  })
  .strict();
export type CampaignAutonomy = z.infer<typeof campaignAutonomySchema>;

export const setCampaignAutonomyRequestSchema = z
  .object({ level: campaignAutonomyLevelSchema, maxBeatsPerTurn: beatsSchema, expectedRevision: revisionSchema })
  .strict();
export type SetCampaignAutonomyRequest = z.infer<typeof setCampaignAutonomyRequestSchema>;

/** The time of day in an autonomous campaign. The server works it out; nothing about it is stored. */
export const worldTimeSchema = z
  .object({
    day: z.number().int().min(1),
    /** 24-hour clock, to the quarter hour. */
    clock: z.string(),
    /** The same in words, such as "late evening". */
    words: z.string(),
    phase: z.enum(["dawn", "day", "evening", "night"]),
  })
  .strict();
export type WorldTime = z.infer<typeof worldTimeSchema>;

/** Player-safe projection of living world state: public names only, never identifiers of hidden things. */
/** One member of the party as the players see them: what they have said they stand for, and how they feel. */
export const companionCardSchema = z
  .object({
    name: z.string(),
    feeling: z.enum(["devoted", "friendly", "wary", "close to leaving"]),
    principles: z.array(z.string()),
  })
  .strict();
export type CompanionCard = z.infer<typeof companionCardSchema>;

export const worldStateProjectionSchema = z
  .object({
    facts: z
      .array(
        z
          .object({
            subject: z.string(),
            predicate: z.string(),
            value: z.string(),
            /** Only on the players' own view of a room, to group the journal. */
            about: z.enum(["person", "place"]).optional(),
          })
          .strict(),
      )
      .max(40),
    statuses: z.array(
      z.object({ entity: z.string(), kind: z.enum(["npc", "location", "route", "shop"]), status: z.string() }).strict(),
    ),
    clocks: z.array(
      z
        .object({
          name: z.string(),
          segments: z.number().int(),
          filled: z.number().int(),
          status: z.enum(["active", "complete", "cancelled"]),
        })
        .strict(),
    ),
    recentSummaries: z.array(
      z.object({ tier: z.enum(["scene", "arc"]), text: z.string(), createdAt: utcIsoTimestampSchema }).strict(),
    ),
    /** Absent in an assisted campaign. */
    time: worldTimeSchema.optional(),
    /** Only on the players' own view of a room, and only when somebody travels with them. */
    companions: z.array(companionCardSchema).optional(),
  })
  .strict();
export type WorldStateProjection = z.infer<typeof worldStateProjectionSchema>;

/** What a returning player needs to pick the story up again. Everything in it was already told to players. */
export const storySoFarSchema = z
  .object({
    lastPlayedAt: utcIsoTimestampSchema,
    /** Written summaries, oldest first. Empty until enough turns have been played. */
    chapters: z.array(z.object({ text: z.string(), createdAt: utcIsoTimestampSchema }).strict()).max(11),
    /** The last few turns, oldest first, with what each one changed. */
    latest: z
      .array(z.object({ hero: z.string(), declaration: z.string(), changes: z.array(z.string()) }).strict())
      .min(1)
      .max(4),
    heroes: z.array(
      z
        .object({
          name: z.string(),
          place: z.string().nullable(),
          /** Aims still open, with the steps left to do. */
          aims: z.array(z.object({ title: z.string(), open: z.array(z.string()) }).strict()),
        })
        .strict(),
    ),
    companions: z.array(z.string()),
    clocks: z.array(z.object({ name: z.string(), segments: z.number().int(), filled: z.number().int() }).strict()),
  })
  .strict();
export type StorySoFar = z.infer<typeof storySoFarSchema>;
/** Null in an assisted campaign and before the first turn is over. */
export const storySoFarResponseSchema = z.object({ story: storySoFarSchema.nullable() }).strict();

export const attemptRulingKindSchema = z.enum(["conversation", "automatic", "check", "impossible", "clarify"]);
export type AttemptRulingKind = z.infer<typeof attemptRulingKindSchema>;

/** A requested check names only its shape; the server owns modifiers, DC, dice and totals. */
export const attemptCheckRequestSchema = z
  .object({
    ability: z.enum(["strength", "dexterity", "constitution", "intelligence", "wisdom", "charisma"]),
    skill: z.string().trim().min(1).max(40).nullable(),
    difficulty: z.enum(["very-easy", "easy", "medium", "hard", "very-hard", "nearly-impossible"]),
    mode: z.enum(["normal", "advantage", "disadvantage"]),
  })
  .strict();
export type AttemptCheckRequest = z.infer<typeof attemptCheckRequestSchema>;

/** What onlookers would call the act. Who saw it and what follows is the server's to work out. */
export const deedKindSchema = z.enum(["theft", "destruction", "violence", "threat", "kindness"]);
export type DeedKind = z.infer<typeof deedKindSchema>;
export const attemptDeedSchema = z
  .object({
    kind: deedKindSchema,
    /** The person it is done to, when they are a known NPC. */
    npcId: resourceIdSchema.nullable(),
  })
  .strict();

/** What there is to learn from an act that looks for something: a waiting clue by its id, or a new one in words. */
export const attemptClueSchema = z
  .object({ clueId: resourceIdSchema.nullable(), text: z.string().trim().min(1).max(300).nullable() })
  .strict();
export type AttemptClue = z.infer<typeof attemptClueSchema>;

/** Where the act leaves the character, and who takes part in it whom the campaign does not know yet. */
export const attemptSceneSchema = z
  .object({
    endsAt: z
      .object({ name: z.string().trim().min(1).max(80), near: z.boolean() })
      .strict()
      .nullable(),
    people: z
      .array(z.object({ name: z.string().trim().min(1).max(80), about: z.string().trim().min(1).max(200) }).strict())
      .max(3),
  })
  .strict();
export type AttemptScene = z.infer<typeof attemptSceneSchema>;

/** How the act bears on what somebody else is planning. */
export const attemptPlanSchema = z
  .object({ planId: resourceIdSchema, change: z.enum(["setback", "stop", "help"]) })
  .strict();
export type AttemptPlan = z.infer<typeof attemptPlanSchema>;

/** A trick on an opponent in a fight; it works only on a won roll. */
export const attemptStuntSchema = z
  .object({
    /** The opponent, by name in a ruling and by combatant once the server has found them. */
    target: z.string().trim().min(1).max(160),
    does: stuntKindSchema,
    /** Whether the hero has to be right beside them. */
    touch: z.boolean(),
    /** For `hurt`: something big enough to crush, such as a falling beam. */
    heavy: z.boolean(),
  })
  .strict();
export type AttemptStunt = z.infer<typeof attemptStuntSchema>;

/** What the act does with somebody who is out cold, held captive or has given up. */
export const attemptFateSchema = z
  .object({ npcId: resourceIdSchema, does: z.enum(["bind", "wake", "release", "take-along", "finish", "hand-over"]) })
  .strict();
export type AttemptFate = z.infer<typeof attemptFateSchema>;

/** What the character answers somebody of the law who stands before them. */
export const attemptLawSchema = z
  .object({ answer: z.enum(["pay", "come-quietly", "talk-down", "resist", "leave"]) })
  .strict();
export type AttemptLaw = z.infer<typeof attemptLawSchema>;

/** What the act does about a captor, or whoever has the character's things. */
export const attemptCaptorSchema = z.object({ answer: z.enum(["escape", "bargain", "pay", "reclaim"]) }).strict();
export type AttemptCaptor = z.infer<typeof attemptCaptorSchema>;

export const attemptRulingSchema = z
  .object({
    kind: attemptRulingKindSchema,
    summary: z.string().trim().min(1).max(200),
    reason: z.string().trim().max(300),
    steps: z.array(z.string().trim().min(1).max(200)).max(5).optional(),
    check: attemptCheckRequestSchema.nullable(),
    effectsOnSuccess: worldEffectListSchema,
    effectsOnFailure: worldEffectListSchema,
    /** What a narrow success costs, on top of effectsOnSuccess. */
    cost: worldEffectListSchema.optional(),
    deed: attemptDeedSchema.nullish(),
    clue: attemptClueSchema.nullish(),
    scene: attemptSceneSchema.nullish(),
    /** What the act leaves behind that may come back to the hero later. */
    mark: z.string().trim().min(1).max(280).nullish(),
    /** How the earlier choice the server offered comes back in this very moment. */
    comeback: z.string().trim().min(1).max(280).nullish(),
    plan: attemptPlanSchema.nullish(),
    stunt: attemptStuntSchema.nullish(),
    fate: attemptFateSchema.nullish(),
    law: attemptLawSchema.nullish(),
    /** What the fight is about. Null is a plain brawl; absent means that nobody asked. */
    fightGoal: fightGoalSchema.nullish(),
    /** Whether the act works toward the goal the fight already has. */
    goalStep: z.boolean().optional(),
    captor: attemptCaptorSchema.nullish(),
  })
  .strict()
  .refine((value) => (value.kind === "check") === (value.check !== null), {
    message: "a check ruling, and only a check ruling, names a check",
    path: ["check"],
  });
export type AttemptRuling = z.infer<typeof attemptRulingSchema>;
