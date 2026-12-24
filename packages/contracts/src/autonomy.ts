import { z } from "zod";
import { resourceIdSchema, utcIsoTimestampSchema } from "./domain-primitives.js";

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

/** Player-safe projection of living world state: public names only, never identifiers of hidden things. */
export const worldStateProjectionSchema = z
  .object({
    facts: z.array(z.object({ subject: z.string(), predicate: z.string(), value: z.string() }).strict()).max(40),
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
  })
  .strict();
export type WorldStateProjection = z.infer<typeof worldStateProjectionSchema>;
