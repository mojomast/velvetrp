import { z } from "zod";
import { resourceIdSchema } from "./domain-primitives.js";

/** Bounded world effects: the model proposes them, the server validates and commits. */
export const MAX_WORLD_EFFECTS = 6;
export const MAX_SCHEDULED_WORLD_EFFECTS = 3;

export const worldSubjectKindSchema = z.enum([
  "npc",
  "location",
  "item",
  "route",
  "faction",
  "quest",
  "actor",
  "campaign",
]);
export type WorldSubjectKind = z.infer<typeof worldSubjectKindSchema>;
export const worldVisibilitySchema = z.enum(["public", "gm"]);
export type WorldVisibility = z.infer<typeof worldVisibilitySchema>;
export const worldFactSignificanceSchema = z.enum(["minor", "major"]);
export type WorldFactSignificance = z.infer<typeof worldFactSignificanceSchema>;
export const worldEntityKindSchema = z.enum(["npc", "location", "route", "shop"]);
export type WorldEntityKind = z.infer<typeof worldEntityKindSchema>;
/** The first status of each kind is the one a missing row means. */
export const WORLD_ENTITY_STATUSES = {
  npc: ["alive", "dead", "captured", "fled"],
  location: ["intact", "damaged", "destroyed", "closed"],
  route: ["open", "blocked", "destroyed"],
  shop: ["open", "closed"],
} as const satisfies Record<WorldEntityKind, readonly [string, ...string[]]>;
export const worldEntityStatusValueSchema = z.enum([
  "alive",
  "dead",
  "captured",
  "fled",
  "intact",
  "damaged",
  "destroyed",
  "closed",
  "open",
  "blocked",
]);
export type WorldEntityStatusValue = z.infer<typeof worldEntityStatusValueSchema>;

export const worldFactPredicateSchema = z
  .string()
  .max(60)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const text = (max: number) => z.string().trim().min(1).max(max);
const attitudeDelta = z.number().int().min(-20).max(20);

const factSet = z
  .object({
    kind: z.literal("fact.set"),
    subjectKind: worldSubjectKindSchema,
    subjectId: resourceIdSchema,
    predicate: worldFactPredicateSchema,
    value: text(300),
    visibility: worldVisibilitySchema,
    significance: worldFactSignificanceSchema,
  })
  .strict();
const factRetract = z
  .object({
    kind: z.literal("fact.retract"),
    subjectKind: worldSubjectKindSchema,
    subjectId: resourceIdSchema,
    predicate: worldFactPredicateSchema,
  })
  .strict();
const entityStatus = z
  .object({
    kind: z.literal("entity.status"),
    entityKind: worldEntityKindSchema,
    entityId: resourceIdSchema,
    status: worldEntityStatusValueSchema,
  })
  .strict()
  .superRefine((effect, context) => {
    if (!(WORLD_ENTITY_STATUSES[effect.entityKind] as readonly string[]).includes(effect.status))
      context.addIssue({ code: "custom", path: ["status"], message: "status does not apply to this entity kind" });
  });
const npcAttitude = z
  .object({
    kind: z.literal("npc.attitude"),
    npcId: resourceIdSchema,
    actorId: resourceIdSchema,
    affinity: attitudeDelta,
    trust: attitudeDelta,
    fear: attitudeDelta,
  })
  .strict();
const npcMove = z
  .object({ kind: z.literal("npc.move"), npcId: resourceIdSchema, locationId: resourceIdSchema.nullable() })
  .strict();
/** The NPC throws in with the acting character and travels along, or goes their own way again. */
const npcJoin = z.object({ kind: z.literal("npc.join"), npcId: resourceIdSchema }).strict();
const npcLeave = z.object({ kind: z.literal("npc.leave"), npcId: resourceIdSchema }).strict();
const itemTake = z
  .object({
    kind: z.literal("item.take"),
    itemId: resourceIdSchema,
    quantity: z.number().int().min(1).max(1000),
    /** A companion who receives it; otherwise it leaves the party. */
    toActorId: resourceIdSchema.nullish(),
  })
  .strict();
/** The acting character sells something they carry. The server sets the price. */
const itemSell = z
  .object({
    kind: z.literal("item.sell"),
    itemId: resourceIdSchema,
    quantity: z.number().int().min(1).max(1000),
    /** Who buys it, when it is somebody known. */
    npcId: resourceIdSchema.nullable(),
  })
  .strict();
/** The acting character takes a carried weapon in hand and puts away what was there. Only the server adds it. */
const itemWield = z.object({ kind: z.literal("item.wield"), itemId: resourceIdSchema }).strict();
const itemGain = z
  .object({ kind: z.literal("item.gain"), label: text(80), quantity: z.number().int().min(1).max(5) })
  .strict();
const clockCreate = z
  .object({
    kind: z.literal("clock.create"),
    name: text(80),
    segments: z.number().int().min(2).max(12),
    visibility: worldVisibilitySchema,
    minutesPerSegment: z.number().int().min(1).max(43200).nullable(),
    onCompleteText: text(300),
  })
  .strict();
const clockAdvance = z
  .object({ kind: z.literal("clock.advance"), clockId: resourceIdSchema, by: z.number().int().min(1).max(3) })
  .strict();
const timeAdvance = z.object({ kind: z.literal("time.advance"), minutes: z.number().int().min(1).max(1440) }).strict();
const encounterStart = z
  .object({
    kind: z.literal("encounter.start"),
    /** The opponent; the server also puts another hero's id here when a hero turns on them. */
    npcId: resourceIdSchema,
    /** Set by the server when the character struck first: they then act first. */
    struckFirst: z.boolean().optional(),
  })
  .strict();
const encounterEnd = z
  .object({ kind: z.literal("encounter.end"), reason: z.enum(["surrender", "parley", "flee"]) })
  .strict();

/** How badly something hurts. The server turns the word into rolled damage. */
export const harmSeveritySchema = z.enum(["minor", "moderate", "serious", "deadly"]);
export type HarmSeverity = z.infer<typeof harmSeveritySchema>;
/** Lasting trouble that makes some checks harder until it is cured or wears off. */
export const actorConditionSchema = z.enum([
  "poisoned",
  "exhausted",
  "frightened",
  "blinded",
  "injured-arm",
  "injured-leg",
]);
export type ActorCondition = z.infer<typeof actorConditionSchema>;
const actorHarm = z.object({ kind: z.literal("actor.harm"), severity: harmSeveritySchema }).strict();
const actorHeal = z.object({ kind: z.literal("actor.heal"), amount: z.enum(["minor", "moderate"]) }).strict();
const conditionSet = z
  .object({
    kind: z.literal("condition.set"),
    actorId: resourceIdSchema,
    condition: actorConditionSchema,
    minutes: z.number().int().min(1).max(43200).nullable(),
  })
  .strict();
const conditionClear = z
  .object({ kind: z.literal("condition.clear"), actorId: resourceIdSchema, condition: actorConditionSchema })
  .strict();
/** Whole units of the campaign's main currency. */
const moneyPay = z.object({ kind: z.literal("money.pay"), amount: z.number().int().min(1).max(100_000) }).strict();
/** The acting character and their companions go somewhere else; the server resolves or creates the place. */
const partyTravel = z
  .object({
    kind: z.literal("party.travel"),
    destination: text(80),
    /** For a place that does not exist yet: a few minutes away instead of an hour. */
    near: z.boolean().nullish(),
  })
  .strict();
/** Somebody the story brings in who is here now. The server creates them, or fetches them if it did before. */
const npcIntroduce = z.object({ kind: z.literal("npc.introduce"), name: text(80), about: text(200) }).strict();
/** A place the story brings up that one could go to from here. Nobody goes there yet. */
const placeIntroduce = z
  .object({ kind: z.literal("place.introduce"), name: text(80), about: text(200), near: z.boolean().nullish() })
  .strict();
const moneyGain = z.object({ kind: z.literal("money.gain"), amount: z.number().int().min(1).max(50) }).strict();

/** The player takes on a lasting aim. The steps are the game master's proposal; the server stores and pays them. */
const goalSet = z
  .object({ kind: z.literal("goal.set"), title: text(120), steps: z.array(text(160)).min(1).max(4) })
  .strict();
const goalStep = z
  .object({ kind: z.literal("goal.step"), goalId: resourceIdSchema, stepId: resourceIdSchema })
  .strict();
const goalDrop = z.object({ kind: z.literal("goal.drop"), goalId: resourceIdSchema }).strict();

/**
 * What somebody who is not a hero is up to. The server writes these and moves them along; no ruling may propose one.
 * `does` is the truth, for the game master; `sign` is what the heroes can notice or hear of.
 */
const planCreate = z
  .object({
    kind: z.literal("plan.create"),
    npcId: resourceIdSchema,
    aim: text(160),
    steps: z
      .array(z.object({ does: text(200), sign: text(200), locationId: resourceIdSchema.nullable() }).strict())
      .min(2)
      .max(4),
  })
  .strict();
const planChange = z
  .object({
    kind: z.literal("plan.change"),
    planId: resourceIdSchema,
    change: z.enum(["advance", "setback", "stop"]),
  })
  .strict();

/** What a trick in a fight does to an opponent. The server adds it from the ruling's own answer, never from a list. */
export const stuntKindSchema = z.enum(["trip", "blind", "entangle", "frighten", "disarm", "push", "hurt"]);
const fightStunt = z
  .object({
    kind: z.literal("fight.stunt"),
    targetId: resourceIdSchema,
    does: stuntKindSchema,
    touch: z.boolean(),
    heavy: z.boolean(),
    /** The target is too far off for it, so the character only runs toward them this turn. */
    run: z.boolean().optional(),
  })
  .strict();

/**
 * What becomes of somebody beaten, bound or at the heroes' mercy. The server writes it from the ruling's own answer
 * or from how a fight ended; no list may propose it.
 */
const npcFate = z
  .object({
    kind: z.literal("npc.fate"),
    npcId: resourceIdSchema,
    does: z.enum(["lay-low", "yield", "bind", "wake", "release", "take-along", "rise"]),
    /** The hero they will remember for it. */
    byActorId: resourceIdSchema.nullish(),
  })
  .strict();

/**
 * What the law hears of, does and is answered. The server writes it from the ruling's own answer and from what
 * witnesses saw; no list may propose it.
 */
const lawChange = z
  .object({
    kind: z.literal("law.change"),
    does: z.enum([
      "report",
      "visit",
      "pay",
      "come-quietly",
      "talk-down",
      "talk-failed",
      "resist",
      "leave",
      "hand-over",
      "hush",
    ]),
    /** The hero it is about; the acting character when absent. */
    actorId: resourceIdSchema.nullish(),
    /** The witness who keeps quiet, or the captive who is handed over. */
    npcId: resourceIdSchema.nullish(),
  })
  .strict();

/**
 * What a lost fight leads to and how the heroes get out of it. The server writes it from who won and from the
 * ruling's own answer; no list may propose it.
 */
const defeatChange = z
  .object({
    kind: z.literal("defeat.change"),
    does: z.enum(["lost", "report", "escape", "bargain", "pay", "reclaim", "failed"]),
    /** The fight that was lost. */
    encounterId: resourceIdSchema.nullish(),
  })
  .strict();

/** Somebody standing by whom the acting character attacks in the middle of a fight. Only the server adds it. */
const fightJoin = z.object({ kind: z.literal("fight.join"), npcId: resourceIdSchema }).strict();

/** An opponent who is out of a fight that goes on without them. Only the server adds it. */
const fightLeave = z.object({ kind: z.literal("fight.leave"), npcId: resourceIdSchema }).strict();

/** What a fight is about besides blows. */
export const fightGoalSchema = z
  .object({
    kind: z.enum(["hold", "stop", "protect", "reach", "break"]),
    /** A short order to the players, such as "Hold the door". */
    text: text(60),
    rounds: z.number().int().min(3).max(6),
    /** Whom to protect, or who leads the enemies: an id, or a name while the server has not looked them up. */
    npcId: text(160).nullable(),
  })
  .strict();
export type FightGoal = z.infer<typeof fightGoalSchema>;
/** The server sets a fight's goal from the ruling's own answer and keeps count; no list may propose it. */
const fightGoal = z
  .object({
    kind: z.literal("fight.goal"),
    does: z.enum(["set", "step", "round", "met", "failed", "over"]),
    /** For `set`: null means a plain brawl, which is a decision too. */
    goal: fightGoalSchema.nullish(),
    /** The fight it is about, when that is no longer the running one. */
    encounterId: resourceIdSchema.optional(),
    /** For `step`: the round in which the act was made. */
    round: z.number().int().min(1).optional(),
  })
  .strict();

/** What a companion can stand for or against. Most are judged deeds; the last two the server reads for itself. */
export const principleTagSchema = z.enum([
  "theft",
  "violence",
  "killing",
  "threat",
  "kindness",
  "destruction",
  "promise-breaking",
  "sparing",
]);
export type PrincipleTag = z.infer<typeof principleTagSchema>;
/**
 * What a companion is like and what becomes of it. The server writes these itself; no list may propose one.
 */
const companionChange = z
  .object({
    kind: z.literal("companion.change"),
    does: z.enum(["learn", "voice", "help", "ask"]),
    companionKind: z.enum(["npc", "actor"]),
    companionId: resourceIdSchema,
    principles: z
      .array(
        z
          .object({
            line: text(100),
            for: z.array(principleTagSchema).max(4),
            against: z.array(principleTagSchema).max(4),
          })
          .strict(),
      )
      .min(1)
      .max(3)
      .optional(),
    want: text(100).optional(),
    skills: z.array(text(20)).max(3).optional(),
    /** The principle said aloud. */
    line: text(100).optional(),
    /** How they asked for what they want. */
    text: text(300).optional(),
  })
  .strict();

const immediateEffects = [
  factSet,
  factRetract,
  entityStatus,
  npcAttitude,
  npcMove,
  npcJoin,
  npcLeave,
  itemTake,
  itemGain,
  itemSell,
  clockCreate,
  clockAdvance,
  timeAdvance,
  encounterStart,
  encounterEnd,
  actorHarm,
  actorHeal,
  conditionSet,
  conditionClear,
  moneyPay,
  moneyGain,
  partyTravel,
] as const;

/** Effects a scheduled event may carry: everything except scheduling another event, newcomers, plans and a hero's own aims. */
export const scheduledWorldEffectSchema = z.discriminatedUnion("kind", immediateEffects);
export type ScheduledWorldEffect = z.infer<typeof scheduledWorldEffectSchema>;

const eventSchedule = z
  .object({
    kind: z.literal("event.schedule"),
    afterMinutes: z.number().int().min(1).max(43200),
    summary: text(300),
    visibility: worldVisibilitySchema,
    effects: z.array(scheduledWorldEffectSchema).max(MAX_SCHEDULED_WORLD_EFFECTS),
  })
  .strict();

export const worldEffectSchema = z.discriminatedUnion("kind", [
  ...immediateEffects,
  goalSet,
  goalStep,
  goalDrop,
  npcIntroduce,
  placeIntroduce,
  planCreate,
  planChange,
  fightStunt,
  npcFate,
  itemWield,
  fightJoin,
  fightLeave,
  fightGoal,
  lawChange,
  defeatChange,
  companionChange,
  eventSchedule,
]);
export type WorldEffect = z.infer<typeof worldEffectSchema>;
export const worldEffectListSchema = z.array(worldEffectSchema).max(MAX_WORLD_EFFECTS);
