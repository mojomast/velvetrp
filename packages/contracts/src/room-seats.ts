import { z } from "zod";
import { resourceIdSchema } from "./domain-primitives.js";

/** What somebody who has joined a room can play. */
export const roomSeatsSchema = z
  .object({
    /** True for a player who has no hero here yet. For everybody else the rest is empty. */
    choosing: z.boolean(),
    /** Heroes nobody plays. */
    heroes: z.array(z.object({ actorId: resourceIdSchema, name: z.string(), about: z.string() }).strict()).max(12),
    /** There is room for a hero of their own. */
    room: z.boolean(),
    /** Nobody can join in the middle of a fight. */
    fighting: z.boolean(),
    /** Whether this server can let other people sign in at all. */
    invites: z.boolean().optional(),
    /**
     * True only when this server makes everybody sign in (remote mode). Otherwise anyone who can reach it without
     * signing in acts as the owner, so an invite is no real boundary. Absent from older servers.
     */
    invitesSafe: z.boolean().optional(),
  })
  .strict();
export type RoomSeats = z.infer<typeof roomSeatsSchema>;

/** Take a hero nobody plays, or bring one the player made themselves. */
export const takeSeatRequestSchema = z.union([
  z.object({ actorId: resourceIdSchema }).strict(),
  z.object({ campaignCharacterId: resourceIdSchema }).strict(),
]);
export type TakeSeatRequest = z.infer<typeof takeSeatRequestSchema>;
export const takeSeatResponseSchema = z.object({ actorId: resourceIdSchema }).strict();
