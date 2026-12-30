/**
 * The time of day, worked out from the minutes the world already counts. Nothing about it is stored, so a rewind
 * turns the sky back by itself. Minute 0 is eight in the morning of day 1.
 */
import type { AttemptCheckRequest, WorldTime } from "@velvet/contracts";

const DAY = 24 * 60;
const FIRST_MINUTE = 8 * 60;
type DayPhase = WorldTime["phase"];

const phaseAt = (hour: number): DayPhase =>
  hour >= 21 || hour < 5 ? "night" : hour < 7 ? "dawn" : hour < 18 ? "day" : "evening";

/** Each entry names the stretch that starts at that minute of the day. */
const STRETCHES: readonly [number, string][] = [
  [0, "the middle of the night"],
  [3 * 60, "the small hours"],
  [5 * 60, "dawn"],
  [7 * 60, "early morning"],
  [10 * 60, "late morning"],
  [12 * 60, "midday"],
  [14 * 60, "early afternoon"],
  [16 * 60, "late afternoon"],
  [18 * 60, "early evening"],
  [19 * 60 + 30, "late evening"],
  [21 * 60, "night"],
];

export function timeOfDay(minutes: number): WorldTime {
  const total = minutes + FIRST_MINUTE;
  const now = total % DAY;
  const quarter = now - (now % 15);
  const two = (value: number) => String(value).padStart(2, "0");
  return {
    day: Math.floor(total / DAY) + 1,
    clock: `${two(Math.floor(quarter / 60))}:${two(quarter % 60)}`,
    words: STRETCHES.filter(([from]) => from <= now).at(-1)![1],
    phase: phaseAt(Math.floor(now / 60)),
  };
}

const PHASE_LINES: Record<DayPhase, string> = {
  dawn: "Dawn breaks",
  day: "Daylight comes",
  evening: "Evening falls",
  night: "Night falls",
};
/** What to tell when time has carried the world into another part of the day. */
export function phaseLine(before: number, after: number): string | null {
  const { phase } = timeOfDay(after);
  return phase === timeOfDay(before).phase ? null : PHASE_LINES[phase];
}

const WAKING = 7 * 60;
const WAIT_TARGETS: Record<string, number> = {
  morning: WAKING,
  tomorrow: WAKING,
  daylight: WAKING,
  dawn: 5 * 60,
  daybreak: 5 * 60,
  sunrise: 5 * 60,
  "first light": 5 * 60,
  noon: 12 * 60,
  midday: 12 * 60,
  evening: 18 * 60,
  dusk: 18 * 60,
  sunset: 18 * 60,
  night: 21 * 60,
  nightfall: 21 * 60,
  dark: 21 * 60,
  midnight: 0,
};
/** Only the player's own waiting: "I tell him to wait until dawn" passes nobody's night. */
const WAITING = new RegExp(
  "(?:^|[.;!?,]\\s*|\\b(?:and|then)\\s+)" +
    "(?:(?:i|we)(?:['’]ll|\\s+will|\\s+(?:decide|want|plan|mean)\\s+to|(?:['’]m|\\s+am)\\s+going\\s+to)?\\s+)?(?:just\\s+)?" +
    "(?:wait|sleep|rest|nap|doze|camp|sit|stay|hide|lie low|keep watch|pass the time|bed down|settle(?: down| in)?)\\b" +
    "[^.;!?]{0,60}?\\b(?:(?:until|till|til)|(?<=\\bwait\\s)for|(?<=\\bsleep\\s)through)\\s+" +
    "(?:(?:the|it(?:['’]s| is| gets)|next|early|late|after)\\s+){0,3}" +
    `(${Object.keys(WAIT_TARGETS).join("|")})\\b`,
  "iu",
);

/** The minutes a declared wait lasts from now; null when the words declare none. */
export function waitMinutes(declaration: string, now: number): number | null {
  const said = declaration.replace(/["“][^"“”]*["”]/gu, " ").trim();
  const word = WAITING.exec(said)?.[1]?.toLowerCase();
  if (!word) return null;
  // "Through the night" ends in the morning.
  const target = /\bthrough\s+the\s+night\b/iu.test(said) ? WAKING : WAIT_TARGETS[word]!;
  return (target - ((now + FIRST_MINUTE) % DAY) + DAY) % DAY || DAY;
}

/** Inns, healers and guards, and whoever keeps them, are up at any hour. */
const NIGHT_TRADES =
  /\b(?:inn|innkeep(?:er)?|tavern(?:[\s-]?keeper)?|alehouse|taproom|public house|barkeep(?:er)?|bartender|publican|healer|physician|surgeon|infirmary|midwife|guard(?:sman|swoman|house|captain)?|watch(?:man|woman|house)|sentry|gatekeeper|jailer|gaoler|constable)\b/iu;
export const keepsNightHours = (...words: string[]): boolean => words.some((text) => NIGHT_TRADES.test(text));

const OPEN_OR_DARK =
  /\b(?:cellar|crypt|cave|cavern|tunnel|mine|sewer|catacombs?|dark|unlit|yard|courtyard|road|street|lane|alley|square|gate|market|docks?|wharf|quay|bridge|fields?|woods?|forest|path|garden|outside)\b/iu;
const LIT_INDOORS =
  /\b(?:inn|tavern|alehouse|taproom|room|hall|guildhall|house|shop|kitchen|parlou?r|chamber|office|library|temple|chapel|infirmary)\b/iu;

/** Whether night actually darkens a place. The name is trusted before the description. */
function isDark(place: readonly string[]): boolean {
  for (const text of place) {
    if (OPEN_OR_DARK.test(text)) return true;
    if (LIT_INDOORS.test(text)) return false;
  }
  return true;
}

const OTHER_SENSES = /\b(?:listen|hear|sound|smell|sniff|touch|feel|taste)/iu;

/** How darkness changes a check's mode: advantage and disadvantage cancel. Null when it does not bear on it. */
export function nightCheck(
  check: AttemptCheckRequest,
  declaration: string,
  place: readonly string[],
): { mode: AttemptCheckRequest["mode"]; note: string } | null {
  const skill = check.skill?.trim().toLowerCase();
  const hiding = skill === "stealth";
  if (!hiding && !(skill === "perception" && !OTHER_SENSES.test(declaration))) return null;
  if (!isDark(place)) return null;
  const given = hiding ? "advantage" : "disadvantage";
  return {
    mode: check.mode === "normal" || check.mode === given ? given : "normal",
    note: hiding ? "The darkness helps you hide" : "It is hard to see in the dark",
  };
}

/** Knocking up a shut shop costs half as much again. */
export const nightPrice = (price: number): number => Math.ceil((price * 3) / 2);
