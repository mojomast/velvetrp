/** Every word the guide panel says itself. Plain and friendly, no system terms (see assistantWords.test.ts). */

export const SUGGESTED_QUESTIONS = [
  "What should I pick if I'm new?",
  "What does a Rogue do?",
  "Make my hero tougher",
  "Pick something for me",
  "What's the difference between Strength and Dexterity?",
] as const;

export const GUIDE_WORDS = {
  title: "Your guide",
  greeting: "Hi! I can explain any choice, or suggest changes to your hero. Ask me anything, or try one of these:",
  suggestionsLabel: "Questions to try",
  logLabel: "Talk with your guide",
  you: "You",
  guide: "Guide",
  composerLabel: "Ask your guide",
  composerPlaceholder: "Ask about a choice, or ask for help with your hero",
  composerHint: "Enter sends. Shift and Enter starts a new line.",
  send: "Send",
  thinking: "Your guide is thinking…",
  builtInNote:
    "These answers come from the built-in guide, because no AI helper is set up for this game. It knows the basics.",
  leftOut: (count: number) =>
    count === 1
      ? "Your guide had one more idea that doesn't fit your hero, so it's left out."
      : `Your guide had ${count} more ideas that don't fit your hero, so they're left out.`,
  changedAskAgain: "Your hero changed since you asked. Ask again and your guide will catch up.",
  askAgain: "Ask again",
  offline: "That didn't reach your guide. Check your connection and try again.",
  tryAgain: "Try again",
  somethingWrong: "Something went wrong on our side. Try again in a moment.",
  resting: (when: string) => `Your guide needs a short breather. You can ask again ${when}.`,
  clear: "Start over",
  clearLabel: "Clear this conversation",
} as const;

export const CARD_WORDS = {
  caption: "What changes",
  what: "What",
  now: "Now",
  after: "After",
  notChosen: "Not chosen yet",
  none: "None",
  apply: "Apply",
  applying: "Applying…",
  applied: "Applied — you can undo it.",
  dismiss: "Dismiss",
  dismissed: "You set this idea aside.",
  stale: "Your hero changed since — ask again.",
  failed: "That didn't work. Your hero is unchanged. Try again.",
  suggestion: "Suggestion",
} as const;

/** When the player can ask again, from a wait in seconds. */
export function waitWords(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return "in a minute or so";
  if (seconds < 60) {
    const rounded = Math.max(5, Math.ceil(seconds / 5) * 5);
    return rounded >= 60 ? "in about a minute" : `in about ${rounded} seconds`;
  }
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return minutes === 1 ? "in about a minute" : `in about ${minutes} minutes`;
  const hours = Math.ceil(minutes / 60);
  if (hours < 20) return hours === 1 ? "in about an hour" : `in about ${hours} hours`;
  return "tomorrow";
}

/** How many characters are left, shown only near the limit. */
export function lettersLeft(length: number, limit: number): string | null {
  const left = limit - length;
  if (left > 100) return null;
  if (left <= 0) return "That's as long as a question can be.";
  return left === 1 ? "1 character left" : `${left} characters left`;
}
