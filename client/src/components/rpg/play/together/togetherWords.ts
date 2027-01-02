import type { TableView } from "@velvet/contracts";
import { callName } from "../playWords";

type Member = TableView["party"][number];

/**
 * Every hero the viewer plays, when the page knows it for sure: a player's own heroes, which the room's bootstrap lists
 * exactly. Null for an owner or a GM, whose bootstrap lists every hero because they may move any of them.
 */
export type OwnHeroes = ReadonlySet<string> | null;

export const ownHeroesFrom = (ids: readonly string[] | null | undefined): OwnHeroes => (ids ? new Set(ids) : null);

/** The name the viewer plays under, as the table shows it to others. */
export const viewerName = (view: TableView | null): string | null =>
  view?.party.find((member) => member.you)?.playedBy ?? null;

/**
 * A hero somebody else plays. Never the hero the viewer plays now (`you`), never one nobody plays (`playedBy` null), and
 * never another of the viewer's own heroes when `mine` lists them.
 *
 * Without `mine` (an owner or a GM), the table view does not say which of the other heroes are the viewer's: it carries
 * no controller id. Until it does, a hero shown under the viewer's own display name counts as the viewer's, so that an
 * owner who switches between their heroes still plays alone. Two people with the same display name would be taken for
 * one there; a player's view never relies on names.
 */
export function playedByOther(member: Member, view: TableView, mine: OwnHeroes = null): boolean {
  if (member.you || member.playedBy === null) return false;
  if (mine) return !mine.has(member.actorId);
  return member.playedBy !== viewerName(view);
}

/** True only when another person plays a hero here. A game alone looks exactly as it did. */
export const playingTogether = (view: TableView | null, mine: OwnHeroes = null): boolean =>
  Boolean(view?.party.some((member) => playedByOther(member, view, mine)));

/** "Mira is writing…", "Mira and Bren are writing…", or null when nobody else is. */
export function writingWords(view: TableView | null, mine: OwnHeroes = null): string | null {
  if (!view) return null;
  const names = view.party
    .filter((member) => member.typing && !member.acting && playedByOther(member, view, mine))
    .map((member) => callName(member.name));
  if (!names.length) return null;
  if (names.length === 1) return `${names[0]} is writing…`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are writing…`;
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)} are writing…`;
}

/** Whether somebody else's hero is writing at this moment. */
export const isWriting = (member: Member, view: TableView, mine: OwnHeroes = null): boolean =>
  Boolean(member.typing) && !member.acting && playedByOther(member, view, mine);

/** "Sam’s hero Mira acted", for a turn that landed while the viewer was away. */
export const actedWords = (member: Member): string =>
  member.playedBy ? `${member.playedBy}’s hero ${callName(member.name)} acted` : `${callName(member.name)} acted`;

/** Where the viewer's hero is, as the table knows it; null when nobody knows. */
export const viewerPlace = (view: TableView | null): string | null =>
  view?.party.find((member) => member.you)?.place ?? view?.scene?.place ?? null;

export interface PartyGroup {
  /** Null for the group that stands with the viewer. */
  place: string | null;
  label: string;
  members: Member[];
}

/**
 * The party by where each hero stands, the viewer's group first. Null while the whole party is in one place, or when
 * nobody plays together: then the list stays as it always was. A hero whose place is unknown stays with the viewer.
 */
export function partyByPlace(view: TableView | null, own: OwnHeroes = null): PartyGroup[] | null {
  if (!view || !playingTogether(view, own)) return null;
  const mine = viewerPlace(view);
  const at = (member: Member) => (member.you ? mine : (member.place ?? mine));
  const places = new Set(view.party.map(at).filter((place): place is string => place !== null));
  if (places.size < 2) return null;
  const groups: PartyGroup[] = [{ place: null, label: mine ? `With you at ${mine}` : "With you", members: [] }];
  for (const member of view.party) {
    const place = at(member);
    if (place === mine) {
      groups[0]!.members.push(member);
      continue;
    }
    let group = groups.find((entry) => entry.place === place);
    if (!group) {
      group = { place, label: `Elsewhere: ${place}`, members: [] };
      groups.push(group);
    }
    group.members.push(member);
  }
  return groups;
}

/**
 * The small tag on a story turn whose hero was somewhere other than the viewer's hero. Null when the turn carries no
 * place, when it is the viewer's own place, or when nobody plays together.
 */
export function turnPlaceTag(turnPlace: string | undefined, herePlace: string | null | undefined): string | null {
  if (!turnPlace || herePlace === undefined || herePlace === null) return null;
  return turnPlace === herePlace ? null : turnPlace;
}
