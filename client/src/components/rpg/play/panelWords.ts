import type { TableView } from "@velvet/contracts";

export type Person = TableView["here"][number];
export type Member = TableView["party"][number];
export type Follower = TableView["followers"][number];

const ATTITUDE: Record<Person["attitude"], string | null> = {
  hostile: "hostile",
  distrustful: "distrustful",
  neutral: null,
  friendly: "friendly",
  devoted: "devoted to you",
};

export const sentence = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/** "Hostile, on the ground": how they take the hero, then the state they are in. */
export function personLine(person: Person): string {
  const words = [ATTITUDE[person.attitude], person.afraid ? "afraid of you" : null, ...person.state].filter(
    (word): word is string => Boolean(word),
  );
  return words.length ? sentence(words.join(", ")) : (person.about ?? "No strong feelings about you");
}

/** Followers are listed under their own heading, so they are not named a second time among the people here. */
export function peopleHere(view: TableView): Person[] {
  const following = new Set(view.followers.map((follower) => follower.name));
  return view.here.filter((person) => !following.has(person.name));
}

/** Null when the member stands with the viewer, or nobody knows where either of them is. */
export function elsewhere(member: Member, view: TableView): string | null {
  return !member.you && member.place && view.scene && member.place !== view.scene.place ? member.place : null;
}

export function fightWords(fight: NonNullable<TableView["fight"]>): { title: string; detail: string } {
  if (fight.goal) return { title: fight.goal.text, detail: `${fight.goal.progress}` };
  return {
    title: fight.yourTurn ? "Your turn" : fight.turnOf ? `${fight.turnOf}’s turn` : "A fight",
    detail: `Round ${fight.round}`,
  };
}
