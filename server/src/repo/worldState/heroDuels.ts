/** Heroes who turn on each other: when the game lets it happen, and what the one who was attacked remembers. */
import type DatabaseDriver from "better-sqlite3";
import type { WorldEffect } from "@velvet/contracts";
import { isPlayableAlly } from "../autopilotReadRepo.js";
import { locationOfActor } from "./partyTravel.js";
import { publicNameOf } from "./worldStateNames.js";

/** Why one hero may not lay hands on another, in words for the player; null when they may. */
export function duelRefusal(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  actorId: string,
  targetId: string,
): string | null {
  const name = publicNameOf(db, campaignId, "actor", targetId)?.name ?? "That hero";
  const [here, there] = [actorId, targetId].map((id) => locationOfActor(db, campaignId, sessionId, id));
  if (here && there && here !== there) return `${name} is not here.`;
  return isPlayableAlly(db, campaignId, sessionId, targetId, actorId)
    ? null
    : `${name} belongs to another player, and heroes only fight each other when both players want it.`;
}

/** What stays with the hero who was attacked. There is no score between heroes, so it is a fact anybody can bring up. */
export function duelMemory(
  attacker: { id: string; name: string },
  attacked: { id: string; name: string },
  ending: "begun" | "won" | "lost" | "broken-off",
): Extract<WorldEffect, { kind: "fact.set" }> {
  const [a, b] = [attacker.name, attacked.name];
  const value = {
    begun: `${a} attacked ${b}`,
    won: `${a} attacked ${b} and knocked ${b} out`,
    lost: `${a} attacked ${b}, and ${b} knocked ${a} out`,
    "broken-off": `${a} attacked ${b}, and they broke off before either fell`,
  }[ending];
  return {
    kind: "fact.set",
    subjectKind: "actor",
    subjectId: attacked.id,
    predicate: `attacked-by-${attacker.id
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, "-")
      .replace(/^-+|-+$/gu, "")
      .slice(-40)
      .replace(/^-+/u, "")}`,
    value: value.slice(0, 300),
    visibility: "public",
    significance: ending === "begun" ? "minor" : "major",
  };
}
