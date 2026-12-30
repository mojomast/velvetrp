/** What a finished turn changed, as short lines a player can take in at a glance. */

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

export const turnChanges = (values: readonly Changing[]): string[] =>
  [...new Set(values.flatMap(linesOf).map((line) => upper(line.trim()).slice(0, 600)))].filter(Boolean).slice(0, 24);
