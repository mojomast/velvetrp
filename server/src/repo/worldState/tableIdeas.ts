/**
 * First moves that fit the moment, worked out without a model and put in the hero's own words for the player to
 * edit. Which ones show turns with the number of turns played, so the same three do not keep coming back.
 */

export interface Idea {
  label: string;
  text: string;
}
export interface IdeaPerson {
  name: string;
  asleep: boolean;
  captive: boolean;
}
export interface IdeaMoment {
  turns: number;
  /** Somebody of the law who is waiting for an answer. */
  officer: string | null;
  /** The hero is held by somebody. */
  held: boolean;
  people: readonly IdeaPerson[];
  /** Another hero standing here. */
  companion: string | null;
  aim: string | null;
  clue: string | null;
  /** Places one can walk to from here that nobody of the party has seen. */
  ways: readonly string[];
  /** Where the hero stands, by its public name. */
  place?: string | null;
}
export interface FightMoment {
  round: number;
  enemies: readonly { name: string; down: boolean; armed: boolean }[];
  goal: { text: string; kind: string } | null;
  badlyHurt: boolean;
}

/** Words that are a title rather than a name, so the label keeps the whole of it. */
const TITLE =
  /^(?:the|a|an|old|young|elder|captain|sergeant|constable|bailiff|reeve|warden|watch|town|sister|brother|mother|father|lady|lord|master|mistress|widow|doctor|foreman|deacon)$/iu;
const short = (name: string) => {
  const words = name.split(/\s+/u);
  return words.length === 2 && !TITLE.test(words[0]!) ? words[0]! : name;
};
const clip = (text: string, most: number) =>
  text.length <= most ? text : `${text.slice(0, most).replace(/\s+\S*$/u, "")}…`;
const bare = (text: string) => text.trim().replace(/[.!?]+$/u, "");

/** `count` of the list, starting further along each time. */
const turning = <T>(values: readonly T[], from: number, count: number): T[] =>
  values.length <= count ? [...values] : Array.from({ length: count }, (_, at) => values[(from + at) % values.length]!);

/** One of each label, the first that came. */
const distinct = (ideas: readonly Idea[]) =>
  ideas.filter((idea, at) => ideas.findIndex((other) => other.label === idea.label) === at);

export function ideasFor(moment: IdeaMoment): Idea[] {
  const { officer } = moment;
  const urgent: Idea[] = officer
    ? [{ label: `Answer ${short(officer)}`, text: `I face ${officer} and hear what they want of me.` }]
    : [];
  const others: Idea[] = [];
  if (moment.held) others.push({ label: "Look for a way free", text: "I look for a way to get free." });
  const captive = moment.people.find((person) => person.captive);
  if (captive) others.push({ label: `Question ${short(captive.name)}`, text: `I ask ${captive.name} what they know.` });
  const present = moment.people.filter((person) => !person.captive && person.name !== officer);
  const awake = present.filter((person) => !person.asleep);
  if (awake.length) {
    const person = awake[moment.turns % awake.length]!;
    others.push({ label: `Talk to ${short(person.name)}`, text: `I ask ${person.name} what happened here.` });
  } else if (present[0])
    others.push({ label: `Wake ${short(present[0].name)}`, text: `I gently wake ${present[0].name}.` });
  if (moment.aim) others.push({ label: "Work on your aim", text: `I set to work on this: ${bare(moment.aim)}.` });
  if (moment.clue)
    others.push({ label: "Follow the clue", text: `I follow up what I learned: ${bare(clip(moment.clue, 120))}.` });
  if (moment.ways.length) {
    const way = moment.ways[moment.turns % moment.ways.length]!;
    others.push({ label: clip(`Go to ${way}`, 40), text: `I set out for ${way}.` });
  }
  if (moment.companion)
    others.push({
      label: `Talk with ${short(moment.companion)}`,
      text: `I ask ${moment.companion} what they make of this place.`,
    });
  const look: Idea = {
    label: "Look around",
    text: moment.place
      ? `I take a careful look around ${moment.place}. What stands out?`
      : "I take a careful look around. What stands out?",
  };
  others.push(look);
  const chosen = distinct([...urgent, ...turning(others, moment.turns, 3 - urgent.length)]);
  // A quiet moment still gets three ways in, so nobody faces one lonely button.
  const quiet: Idea[] = [
    look,
    { label: "Find a lead", text: "I look for a sign of where to go next." },
    { label: "Listen", text: "I keep still and listen. What can I hear?" },
  ];
  return distinct([...chosen, ...quiet]).slice(0, 3);
}

export function fightIdeasFor(moment: FightMoment): Idea[] {
  const { goal, round } = moment;
  const standing = moment.enemies.filter((enemy) => !enemy.down);
  const foe = (standing.length ? standing : moment.enemies)[0];
  const moves: Idea[] = [];
  if (goal?.kind === "protect")
    moves.push({ label: "Guard them", text: `I stay close and keep them safe: ${bare(goal.text)}.` });
  else if (goal && goal.kind !== "break")
    moves.push({ label: "Work toward the goal", text: `I do what I can for this: ${bare(goal.text)}.` });
  if (foe) {
    moves.push({ label: `Strike ${short(foe.name)}`, text: `I strike at ${foe.name}.` });
    if (!foe.down) moves.push({ label: `Trip ${short(foe.name)}`, text: `I try to knock ${foe.name} off their feet.` });
    if (foe.armed)
      moves.push({ label: `Disarm ${short(foe.name)}`, text: `I try to knock the weapon out of ${foe.name}'s hands.` });
    moves.push({ label: "Talk them down", text: `I call on ${foe.name} to give up.` });
  }
  moves.push({ label: "Keep your guard up", text: "I hold back and keep my guard up." });
  const clear: Idea[] = moment.badlyHurt
    ? [{ label: "Get clear", text: "I get clear of the fighting and catch my breath." }]
    : [];
  return distinct([...clear, ...turning(moves, round, 3 - clear.length)]);
}
