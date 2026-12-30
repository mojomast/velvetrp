import type { PlaceLook } from "@velvet/contracts";

/** Things a place's own words may put in its picture. */
export interface Details {
  furnace: boolean;
  bell: boolean;
  bridge: boolean;
  tower: boolean;
  market: boolean;
  well: boolean;
  gate: boolean;
  ship: boolean;
  mine: boolean;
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

/** Only the name decides what stands there: a description may speak of things that are far away or gone. */
export function readDetails(name: string, climate = ""): Details {
  return {
    furnace: has(name, "furnaces?|forges?|foundry|smelters?|smelting|kilns?|smithy|ironworks|steelworks|ovens?"),
    bell: has(name, "bells?|belfry|bellhouse"),
    bridge: has(name, "bridges?|viaduct|crossing|causeway"),
    tower: has(name, "towers?|spires?|keep|castle|citadel|watchtower|lighthouse|beacon"),
    market: has(name, "markets?|bazaar|fair|exchange|stalls"),
    well: has(name, "wells?|fountains?|springs?"),
    gate: has(name, "gates?|gatehouse|walls?|portcullis"),
    ship: has(name, "ships?|shipyards?|docks?|wharf|wharves|harbou?rs?|ports?|quays?|boats?|ferry|landing"),
    mine: has(name, "mines?|shafts?|pits?|pithead|quarry|quarries|colliery|diggings?|delvings?"),
    // Ice and sand may be goods or a beach in a longer text, so there they do not count.
    cold: has(name, `${COLD}|ice|icy|icebound|iceberg`) || has(climate, COLD),
    dry: has(name, `${DRY}|sands?|sandy`) || has(climate, DRY),
    vault: has(name, "crypts?|tombs?|catacombs?|vaults?|cellars?|dungeons?|sewers?|undercroft|cistern|oubliette"),
    cave: has(name, "caves?|caverns?|grotto(?:es)?|hollows?|den|lair|warrens?|burrows?|chasm|abyss"),
    flooded: has(name, "drowned|flooded|sunken|cistern|sewers?|wet|weeping|pools?"),
    books: has(name, "library|archives?|study|office|school|academy|scriptorium|registry|reading"),
    drink: has(name, "inn|taverns?|taproom|alehouse|tankard|barrel|brewery|pub|bar|arms|lantern"),
    grand: has(name, "halls?|court|palace|throne|manor|guildhall|council|chamber"),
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
