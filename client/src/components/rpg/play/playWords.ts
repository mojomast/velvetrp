import type { TableView } from "@velvet/contracts";

/**
 * What the play controller reports, said the way a player would say it. The controller keeps its exact messages, which
 * the other two surfaces show; one without an entry here is shown as it is.
 */
export const PLAYER_WORDS: Readonly<Record<string, string>> = {
  "The command tool changed state, but room refresh failed. Refresh before continuing.":
    "That was done, but the screen could not catch up. Reload the page before you go on.",
  "The turn could not be reconciled authoritatively. Try again before continuing.":
    "It is not clear yet what became of your last action. Check again before you go on.",
  "The saved turn did not match this campaign room and actor, so its locator was removed.":
    "Your last turn here belongs to another place or hero, so it was put aside.",
  "Campaign state changed. Latest play state is loaded. If you attached character references, reopen the sheet to refresh them, then submit the declaration again explicitly.":
    "Something changed while you were writing. Your words are still here: read what is new, then send them again.",
  "The declaration was rejected before a turn was committed. Correct it and submit explicitly.":
    "That could not be sent. Your words are still here: change them and send them again.",
  "No turn identity was received. Use authoritative reconciliation; the declaration will not be replayed.":
    "Your words may not have arrived. Check what happened before you go on.",
  "No derivative turn identity was received. The narration request will not be replayed automatically.":
    "The new telling did not arrive. The story stands as it was.",
  "Live delivery stopped before the turn locator arrived. Reconcile the submitted declaration before continuing.":
    "You stopped waiting before your action was confirmed. Check what happened before you go on.",
  "A prior declaration is locked until its exact durable key is reconciled.":
    "An earlier action of yours has no answer yet. Check what happened to it first.",
  "Latest campaign play state could not be loaded. Nothing was submitted.":
    "The table could not be reached. Nothing was submitted, and your words are still here.",
  "No committed turn is visible for this exact key. A race is still possible; the declaration remains locked and will not be replayed.":
    "Nothing has arrived so far, but it still may. Check again in a moment.",
  "Authoritative initial-turn reconciliation is unavailable. The declaration remains locked.":
    "The table could not be reached to check your last action. Try again in a moment.",
  "Latest play state could not be loaded. No narration variant was submitted.":
    "The table could not be reached, so the story stands as it was.",
  "The ready check could not be updated. Refresh before trying again.":
    "The ready check could not be changed. Reload the page and try again.",
  "Character mechanics are unavailable with your current access.": "You cannot change this character.",
  "Checking the durable turn without resubmitting your decision…": "Checking what became of your answer…",
  "The decision was not committed. Review the current suggestions and submit again if appropriate.":
    "Your answer did not arrive. Please choose again.",
  "Decision status could not be read. Your decision will not be replayed automatically; try again when the connection returns.":
    "The table could not be reached. Your answer is not sent again by itself: check again in a moment.",
  "Recording your decision…": "Sending your answer…",
  "This decision was rejected. Review the current suggestions and try again.":
    "That answer was not accepted. Read the question again and choose.",
  "Decision outcome is uncertain; checking the durable turn without retrying…":
    "It is not clear whether your answer arrived. Checking…",
  "Decision is still uncertain. Refresh or reconcile this turn; it will not be submitted again automatically.":
    "It is still not clear whether your answer arrived. Check again in a moment.",
  "Observer access is read-only.": "You are watching this game.",
  "This attached room has stopped and is read-only.": "This game is paused. You can still read the story.",
  "Adventure turns are unavailable. Publish the campaign and use an attached active room with a finalized participating character.":
    "This game cannot be played yet. It needs a finished campaign, an open room and a finished character.",
  "No controlled actor is available in this room. Review character finalization, room participants, and campaign control.":
    "You have no hero in this game yet.",
};

export const inPlayerWords = (message: string): string => PLAYER_WORDS[message] ?? message;

/** Words that open a name without being one: "Old Tam" is not called "Old". */
const TITLES = new Set([
  "the",
  "old",
  "young",
  "sir",
  "lady",
  "lord",
  "dame",
  "captain",
  "keeper",
  "brother",
  "sister",
]);

/** How the table would call somebody: "Brannoch" for "Brannoch Oake". */
export function callName(name: string): string {
  const [first = name] = name.trim().split(/\s+/u);
  return TITLES.has(first.toLowerCase()) ? name : first;
}

/** "Wren", "Wren and Tessel", "Wren, Tessel and Orra". */
export const listed = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** The line above the input: whose turn it is, and what the others are doing. */
export function tableStatus({
  watching,
  phase,
  preparing,
  blocked,
  hero,
  fight,
  acting,
  acted,
}: {
  watching: boolean;
  phase: "idle" | "streaming" | "awaiting-confirmation" | "ambiguous" | "terminal";
  /** The page is still finding out where things stand. */
  preparing: boolean;
  /** Something the player opened needs a decision first. */
  blocked: boolean;
  hero: string | null;
  fight: Pick<NonNullable<TableView["fight"]>, "turnOf" | "yourTurn"> | null;
  /** Other heroes working on a turn at this moment. */
  acting: readonly string[];
  /** Other heroes who have had a turn since the player's own. */
  acted: readonly string[];
}): { lead: string; rest: string } {
  const say = (lead: string, rest = "") => ({ lead, rest });
  if (watching) return say("You can read along.");
  if (phase === "streaming") return say("Your turn is being told.");
  if (phase === "awaiting-confirmation") return say("Your answer is needed.");
  if (phase === "ambiguous") return say("Check your last action first.");
  if (preparing) return say("Getting the table ready.");
  if (blocked) return say("Something else needs your decision first.");
  const others = acting.length
    ? `${listed(acting.map(callName))} ${acting.length === 1 ? "is" : "are"} acting now.`
    : acted.length
      ? `${listed(acted.map(callName))} ${acted.length === 1 ? "has" : "have"} acted.`
      : "";
  if (fight && !fight.yourTurn && fight.turnOf) return say(`It is ${fight.turnOf}'s turn.`, others);
  return say(hero ? `Your turn, ${callName(hero)}.` : "Your turn.", others);
}
