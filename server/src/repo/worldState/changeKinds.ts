/** What a change line is about, decided from the effect that made it, never by reading the words. */
import type { ChangeKind, WorldEffect } from "@velvet/contracts";
import { isClueFact } from "./clues.js";

const BY_KIND: Partial<Record<WorldEffect["kind"], ChangeKind>> = {
  "npc.attitude": "person",
  "npc.move": "person",
  "npc.join": "person",
  "npc.leave": "person",
  "npc.introduce": "person",
  "npc.fate": "person",
  "defeat.change": "person",
  "party.travel": "place",
  "place.introduce": "place",
  "item.take": "item",
  "item.sell": "item",
  "item.gain": "item",
  "money.pay": "money",
  "money.gain": "money",
  "actor.harm": "wound",
  "actor.heal": "wound",
  "condition.set": "wound",
  "condition.clear": "wound",
  "encounter.start": "fight",
  "encounter.end": "fight",
  "fight.stunt": "fight",
  "fight.join": "fight",
  "fight.leave": "fight",
  "fight.goal": "fight",
  "law.change": "law",
  "goal.set": "aim",
  "goal.step": "aim",
  "goal.drop": "aim",
  "companion.change": "companion",
  "time.advance": "time",
};

export function changeKindOf(effect: WorldEffect): ChangeKind {
  if (effect.kind === "fact.set")
    return effect.subjectKind === "campaign" && isClueFact(effect.predicate) ? "clue" : "world";
  if (effect.kind === "entity.status") return effect.entityKind === "npc" ? "person" : "place";
  return BY_KIND[effect.kind] ?? "world";
}
