import type { PlaceLook } from "@velvet/contracts";

/** Things a place's own words may put in its picture. */
export interface Details {
  furnace: boolean;
  bell: boolean;
  /** The bell hangs from a post in the open rather than in a tower. */
  post: boolean;
  bridge: boolean;
  tower: boolean;
  market: boolean;
  well: boolean;
  gate: boolean;
  ship: boolean;
  mine: boolean;
  /** Old diggings gave way and left a wide hollow in the middle of the place. */
  dish: boolean;
  /** Houses no longer stand quite straight. */
  aslant: boolean;
  /** Snow lies only where the words say that it is cold. */
  cold: boolean;
  dry: boolean;
  /** Below ground: dressed stone, or bare rock. Without either word, a timbered gallery. */
  vault: boolean;
  cave: boolean;
  /** Water stands on the floor down there. */
  flooded: boolean;
  /** What a room is for. Without a word, a plain living room. */
  books: boolean;
  drink: boolean;
  grand: boolean;
}

const has = (text: string, words: string) => new RegExp(`(?:^|[^\\p{L}])(?:${words})(?:$|[^\\p{L}])`, "iu").test(text);

const COLD = "snow\\p{L}*|frost\\p{L}*|frozen|freezing|winter\\p{L}*|glaciers?|blizzards?|arctic|tundra";
const DRY = "deserts?|dunes?|oasis|arid|parched|badlands|mesa";

/** Words that put a thing somewhere else, in another time or in somebody's mouth. */
const ABSENT =
  "not|never|once|former|formerly|gone|vanished|destroyed|burnt|burned|demolished|lost|missing|beyond|distant|distance|far|miles?|away|elsewhere|towards?|leads?|leading|road to|way to|used to|said|say|says|rumou?rs?|legends?|stories|tales?|dreams?|will|planned|unfinished|like|as if";
const NOTHING = /(?:^|[^\p{L}])(?:without|neither|nor|lacks?|no(?! longer))(?:$|[^\p{L}])/iu;

/** What a description says of the place itself, here and now. The rest of it cannot be painted without inventing. */
export function present(description: string): string {
  const kept: string[] = [];
  for (const sentence of description.split(/[.!?;:\n]+/u)) {
    const without = NOTHING.exec(sentence);
    for (const clause of sentence.slice(0, without?.index).split(/,|\s(?:and|but|where|while|though|although)\s/iu))
      if (!has(clause, ABSENT)) kept.push(clause);
  }
  return kept.join(". ");
}

/**
 * The name decides first. A longer description adds what it plainly says is there; its words are chosen more
 * narrowly, since a text may use the same word for something else.
 */
export function readDetails(name: string, description = ""): Details {
  const here = present(description);
  const either = (inName: string, inText: string) => has(name, inName) || has(here, inText);
  // A timbered gallery stays one, whatever its walls are compared to.
  const timbered = has(name, "mines?|gallery|galleries|shafts?|tunnels?");
  const kind = (words: string) => has(name, words) || (!timbered && has(here, words));
  return {
    furnace: either(
      "furnaces?|forges?|foundry|smelters?|smelting|kilns?|smithy|ironworks|steelworks|ovens?",
      "(?:blast )?furnaces?|foundry|smelters?|kilns?|ironworks",
    ),
    bell: either("bells?|belfry|bellhouse", "belfry|bell[- ]?(?:tower|house|post|frame)"),
    post: has(`${name}. ${here}`, "bell[- ]?(?:post|frame|pole)"),
    bridge: either(
      "bridges?|viaduct|crossing|causeway",
      "bridge(?=.*(?:river|water|stream|canal))|(?:river|water|stream|canal).* bridge",
    ),
    tower: either(
      "towers?|spires?|keep|castle|citadel|watchtower|lighthouse|beacon",
      "tower|watchtower|castle|citadel|lighthouse",
    ),
    market: either("markets?|bazaar|fair|exchange|stalls", "market|marketplace|bazaar|(?:market|trade|food) stalls"),
    well: either("wells?|fountains?|springs?", "(?:an?|the|old|stone|deep|village|town) well(?!-)|fountain"),
    gate: either(
      "gates?|gatehouse|walls?|portcullis",
      "gatehouse|portcullis|(?:town|city|curtain) walls?|(?:town|city|iron|main|great) gates?",
    ),
    ship: either(
      "ships?|shipyards?|docks?|wharf|wharves|harbou?rs?|ports?|quays?|boats?|ferry|landing",
      "shipyard|tall ships?|ships (?:lie|lying|ride|moored)|moored ships?",
    ),
    mine: either(
      "mines?|shafts?|pits?|pithead|quarry|quarries|colliery|diggings?|delvings?",
      "pithead|colliery|mineshafts?|headframe|winding (?:gear|tower|wheel)|(?:an?|the) mine",
    ),
    dish: has(`${name}. ${here}`, "subsidence|sinkhole|subsided"),
    aslant: has(here, "subsidence|subsided|crooked|askew|sagging|out of true"),
    // Ice and sand may be goods or a beach in a longer text, so there they do not count.
    cold: has(name, `${COLD}|ice|icy|icebound|iceberg`) || has(description, COLD),
    dry: has(name, `${DRY}|sands?|sandy`) || has(description, DRY),
    vault: kind("crypts?|tombs?|catacombs?|vaults?|cellars?|dungeons?|sewers?|undercroft|cistern|oubliette"),
    cave:
      has(name, "caves?|caverns?|grotto(?:es)?|hollows?|den|lair|warrens?|burrows?|chasm|abyss") ||
      (!timbered && has(here, "caves?|caverns?|grotto|stalactites?")),
    flooded: either(
      "drowned|flooded|sunken|cistern|sewers?|wet|weeping|pools?",
      "flooded|drowned|standing water|waist-deep",
    ),
    books: either(
      "library|archives?|study|office|school|academy|scriptorium|registry|reading",
      "library|archives?|bookshelves|scriptorium|shelves of (?:books|ledgers|scrolls)",
    ),
    drink: either(
      "inn|taverns?|taproom|alehouse|tankard|barrel|brewery|pub|bar|arms|lantern",
      "inn|tavern|taproom|alehouse|casks|kegs|barrels",
    ),
    grand: either("halls?|court|palace|throne|manor|guildhall|council|chamber", "banners|throne|great hall"),
  };
}

const GUESSES: readonly [PlaceLook, string][] = [
  [
    "underground",
    "mines?|gallery|galleries|shafts?|tunnels?|caves?|caverns?|grotto|crypts?|tombs?|catacombs?|vaults?|cellars?|dungeons?|sewers?|undercroft|underground|depths|warrens?",
  ],
  ["ruin", "ruins?|ruined|remains|fallen|broken|shattered|forsaken|abandoned|toppled"],
  [
    "sacred",
    "temples?|shrines?|chapels?|church|cathedral|abbey|monastery|priory|sanctum|sanctuary|altar|cloister|graveyard|cemetery",
  ],
  [
    "works",
    "furnaces?|forges?|foundry|smelters?|kilns?|smithy|ironworks|steelworks|works|mills?|quarry|factory|refinery|sawmill|yard|yards|manufactory|pithead|colliery",
  ],
  [
    "indoors",
    "inn|tavern|taproom|halls?|house|rooms?|chambers?|library|office|kitchen|cabin|cottage|parlou?r|lodge|barracks|guildhall|study|attic|shop|store|manor|hostel|archive|infirmary|court",
  ],
  [
    "water",
    "harbou?rs?|ports?|docks?|quays?|wharf|wharves|lakes?|sea|coast|shore|bay|beach|river|ferry|islands?|isle|lagoon|marsh|swamp|falls|canal|cove|landing|throttle|ford|pier",
  ],
  ["mountain", "mountains?|mount|peaks?|pass|summit|crags?|cliffs?|ridge|heights|glacier|scarp|fells?"],
  ["forest", "forest|woods?|woodland|grove|thicket|copse|jungle|firemoss|glade|wildwood|orchard|hollow|weald"],
  [
    "road",
    "roads?|way|trail|path|track|crossroads?|causeway|highway|bridge|milestone|moor|plains?|fields?|steppe|desert|dunes?",
  ],
];

/** A look for a place whose server does not say: read from its name, and a town where the name tells nothing. */
export const guessLook = (name: string): PlaceLook => GUESSES.find(([, words]) => has(name, words))?.[0] ?? "town";
