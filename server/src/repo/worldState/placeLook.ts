/** What a place's picture should look like, read from its own words: the name first, then the description. */
import type { PlaceLook } from "@velvet/contracts";

/** In order: the first kind with a word in the text wins. */
const WORDS: readonly [PlaceLook, string][] = [
  ["works", "forge|furnace|mill|factory|factories|foundry|smithy|workshop|kiln|works"],
  ["underground", "cellar|gallery|galleries|mine|cave|cavern|tunnel|crypt|sewer|catacomb|undercroft"],
  ["indoors", "hall|inn|shop|house|tavern|taproom|kitchen|chamber|room|library|office"],
  ["sacred", "temple|shrine|chapel|abbey|church|sanctuary"],
  ["water", "harbou?r|river|sluice|cistern|dock|quay|wharf|lake|ford|canal|shore|coast|ferry|weir"],
  ["road", "road|causeway|highway|track|crossroads"],
  ["mountain", "pass|ridge|plateau|mountain|peak|cliff|crag|summit"],
  ["forest", "wood|woods|grove|forest|thicket|copse"],
  ["ruin", "ruin|ruined|abandoned|derelict"],
];
const PATTERNS = WORDS.map(([look, words]) => [look, new RegExp(`\\b(?:${words})(?:s|es)?\\b`, "iu")] as const);

export function placeLook(name: string, description: string): PlaceLook {
  for (const text of [name, description]) {
    const found = PATTERNS.find(([, pattern]) => pattern.test(text));
    if (found) return found[0];
  }
  return "town";
}
