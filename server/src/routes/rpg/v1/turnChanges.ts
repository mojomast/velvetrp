/** What a finished turn changed, as short lines a player can take in at a glance. */

import type { ChangeKind, TurnRoll } from "@velvet/contracts";

/** The parts of a committed receipt these lines are made from; every kind that changes nothing lasting is left out. */
type Changing = { kind: string } & Record<string, any>;

const plural = (count: number, label: string) => (count === 1 ? label : `${count} ${label}`);
const upper = (line: string) => line.charAt(0).toLocaleUpperCase("en-US") + line.slice(1);

function linesOf(value: Changing): string[] {
  switch (value.kind) {
    case "attempt":
      return value.effects;
    case "travel":
      return [`You are now at ${value.destination}`];
    case "journey":
      return [
        `You are now at ${value.currentLocation}${value.arrivedWith ? `, together with ${value.arrivedWith}` : ""}`,
      ];
    case "commerce": {
      const thing = plural(value.quantity, value.itemLabel);
      const purse = `${value.currencyLabel} ${value.balanceBefore} → ${value.balanceAfter}`;
      return value.action === "buy"
        ? [`Bought ${thing}`, purse]
        : value.action === "sell"
          ? [`Sold ${thing}`, purse]
          : [`Gave away ${thing}`];
    }
    case "inventory": {
      const thing = plural(value.quantity, value.itemLabel);
      const did = {
        consume: `Used up ${thing}`,
        drop: `Dropped ${thing}`,
        gift: `Gave ${thing}${value.recipient ? ` to ${value.recipient}` : " away"}`,
      }[value.action as string];
      return [
        ...(did ? [did] : []),
        ...(value.healing ? [`Health ${value.healing.healthBefore} → ${value.healing.healthAfter}`] : []),
      ];
    }
    case "quest":
      return value.questCompleted
        ? [`Quest completed: ${value.questTitle}`]
        : [`${value.questTitle}: ${value.objectiveDescription} ${value.progressAfter}/${value.targetProgress}`];
    case "quest-lifecycle": {
      const said = { accept: "Quest taken on", abandon: "Quest given up", "claim-reward": "Reward claimed" };
      const { reward } = value;
      return [
        `${said[value.action as keyof typeof said]}: ${value.questTitle}`,
        ...(reward ? [reward.amount === null ? reward.label : `${reward.amount} ${reward.label}`] : []),
      ];
    }
    case "progression":
      return [`${value.className} level ${value.levelBefore} → ${value.levelAfter}`];
    default:
      return [];
  }
}

/** The kind of each line of one receipt, in the order of `linesOf`. */
function kindsOf(value: Changing, lines: readonly string[]): ChangeKind[] {
  switch (value.kind) {
    case "attempt":
      return lines.map((_, index) => value.lineKinds?.[index] ?? "world");
    case "travel":
    case "journey":
      return ["place"];
    case "commerce":
      return value.action === "give" ? ["item"] : ["item", "money"];
    case "inventory":
      return lines.map((line) => (line.startsWith("Health ") ? "wound" : "item"));
    case "quest":
      return ["aim"];
    case "quest-lifecycle":
      return ["aim", ...(value.reward ? [value.reward.amount === null ? "item" : "money"] : [])] as ChangeKind[];
    default:
      return lines.map(() => "world");
  }
}

/** A recorded fact reads "Subject: tag - A whole sentence."; the sentence says it all. */
const TAGGED = /^[^:]{1,80}: [^:]{1,80}? - (\p{Lu}.*(?:\s+\S+){3,})$/u;
const readable = (line: string) =>
  upper(
    line
      .trim()
      .replace(TAGGED, "$1")
      .replace(/\b1 minutes pass\b/u, "1 minute passes"),
  ).slice(0, 600);

export function describedChanges(values: readonly Changing[]): { changes: string[]; changeKinds: ChangeKind[] } {
  const told = new Map<string, ChangeKind>();
  for (const value of values) {
    const lines = linesOf(value);
    const kinds = kindsOf(value, lines);
    lines.forEach((line, index) => {
      const words = readable(line);
      if (words && !told.has(words) && told.size < 24) told.set(words, kinds[index]!);
    });
  }
  return { changes: [...told.keys()], changeKinds: [...told.values()] };
}

export const turnChanges = (values: readonly Changing[]): string[] => describedChanges(values).changes;

const DIE_WORDS: Record<string, string> = { of: "of" };
const titled = (words: string) =>
  words
    .split(/[\s_-]+/u)
    .filter(Boolean)
    .map((word) => DIE_WORDS[word.toLowerCase()] ?? upper(word.toLowerCase()))
    .join(" ");

/** The roll that decided a turn, from the last receipt that carries one. */
export function turnRoll(values: readonly Changing[]): TurnRoll | null {
  const rolled = values
    .map((value) => (value.kind === "attempt" ? value.check : value.kind === "check" ? value : null))
    .filter(Boolean)
    .at(-1);
  return rolled
    ? {
        skill: titled(rolled.skill || rolled.ability),
        total: rolled.total,
        needed: rolled.dc,
        outcome: rolled.outcome,
      }
    : null;
}
