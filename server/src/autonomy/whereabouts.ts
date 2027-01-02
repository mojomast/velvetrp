/**
 * Where an act leaves the hero. The ruling names the place in `scene.endsAt`, but it can forget that the hero went along
 * with somebody, or call a bell-post a place. What the player said and what the map knows settle that here, so the story
 * and the record stay in one place.
 */
import type DatabaseDriver from "better-sqlite3";
import type { AttemptRuling, WorldEffect } from "@velvet/contracts";
import { foldName } from "../repo/foldName.js";
import { knownPlace, wayTo } from "../repo/worldState/partyTravel.js";
import { refSlug } from "../repo/worldState/worldEffects.js";
import { publicNameOf } from "../repo/worldState/worldStateNames.js";

type Named = { id: string; name: string };
type Room = { db: DatabaseDriver.Database; campaignId: string; here: Named };

/** Things one stands beside, not places one goes to. */
const FURNITURE =
  /(?:^|-)(?:post|cart|wagon|bench|table|counter|desk|chair|stool|bed|crate|barrel|wall|window|corner|hearth|fireplace|railing|ledge|edge|pillar|doorway)$/u;
/** These are a corner only when nothing says which one: "the gate", but not "Cold Glass gate". */
const THRESHOLD = /^(?:gate|gates|door|doors|stairs|steps|stairway|threshold|entrance|exit|rim|lip|side|middle)$/u;
const BESIDE = /\s+(?:by|at|in|near|beside|behind|under|on|against|outside|before|next to)\s+.*$/iu;

/** Whether a name is only a spot within some place: "the cart by the rim", "bell-post", "the gate". */
export function isCorner(name: string): boolean {
  const spot = name.trim().replace(BESIDE, "");
  const slug = refSlug(spot);
  if (THRESHOLD.test(slug)) return true;
  const words = spot.replace(/^(?:the|an?)\s+/iu, "").split(/\s+/u);
  // "The Leaning Post" with capitals is what somebody calls a place, such as an inn.
  return FURNITURE.test(slug) && (words.length === 1 || (words.length === 2 && !/\p{Lu}/u.test(words.join(""))));
}

/** "The far side of Slake-Head" and "Slake-Head, by the grate" are still Slake-Head. */
function isStill(name: string, here: string): boolean {
  const [wanted, place] = [refSlug(name), refSlug(here)];
  return (
    wanted === place ||
    refSlug(name.split(",")[0]!) === place ||
    refSlug(name.replace(BESIDE, "")) === place ||
    new RegExp(`^(?:[a-z]+-)?(?:side|end|edge|middle|centre|center|mouth|part|corner)-of-(?:the-)?${place}$`, "u").test(
      wanted,
    )
  );
}

const plain = (text: string) =>
  ` ${foldName(text)
    .replace(/[^\p{L}\p{N}']+/gu, " ")
    .trim()} `;

/** The other place that is known for this corner; null when none is, several are, or it is here as well. */
function placeOfCorner({ db, campaignId, here }: Room, corner: string): string | null {
  const wanted = plain(refSlug(corner));
  if (wanted.trim().split(" ").length < 2) return null;
  const mentions = (id: string, name: string, about: string) =>
    [
      name,
      about,
      ...(
        db
          .prepare(
            `SELECT predicate||' '||value_text text FROM world_facts WHERE campaign_id=? AND subject_kind='location'
            AND subject_id=? AND visibility='public' AND superseded_at IS NULL`,
          )
          .all(campaignId, id) as { text: string }[]
      ).map(({ text }) => text),
    ].some((text) => plain(text).includes(wanted));
  const known = (
    db
      .prepare(
        "SELECT location_id id,public_name name,public_description about FROM campaign_locations_v28 WHERE campaign_id=?",
      )
      .all(campaignId) as (Named & { about: string })[]
  ).filter(({ id, name, about }) => mentions(id, name, about));
  if (known.some(({ id }) => id === here.id)) return null;
  const near = known.filter(({ id }) => canWalk({ db, campaignId, here }, id, 1));
  return near.length === 1 ? near[0]!.name : null;
}

function canWalk({ db, campaignId, here }: Room, placeId: string, legs = Infinity): boolean {
  if (publicNameOf(db, campaignId, "location", placeId)?.hidden !== false) return false;
  const way = wayTo(db, campaignId, here.id, placeId);
  return way !== null && way.length <= legs;
}

type Journey = { name: string; near: boolean };

/** What a named place comes to: somewhere to go, or null for the present place and its corners. */
function destination(room: Room, { name, near }: Journey): Journey | null {
  if (isStill(name, room.here.name)) return null;
  if (!isCorner(name) || knownPlace(room.db, room.campaignId, room.here.id, name)) return { name, near };
  const elsewhere = placeOfCorner(room, name);
  return elsewhere ? { name: elsewhere, near: true } : null;
}

const ALONG =
  /(?<!\b(?:not|never|nobody|don['’]t|won['’]t|can['’]t)\s)\b(?:come|walk|go|climb|ride|run|head|step)\s+(?:(?:on|up|down|back|out|in|over|away|along|inside|outside|across|through)\s+){0,2}with\s+(?:me|us|you|him|her|them)\b|(?<!\b(?:not|never|don['’]t)\s)\bfollow\s+(?:me|us)\b/iu;

/** Whether the hero and this person go together, in the player's words or the ruling's summary. */
function goTogether(declaration: string, summary: string, person: string): boolean {
  if (ALONG.test(declaration) || ALONG.test(summary)) return true;
  const whom = `(?:him|her|them|(?:the\\s+)?${person.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")})`;
  // "I tell her to bring him up" is somebody else's walk.
  const taken = new RegExp(
    `\\bI(?:['’]ll|\\s+will)?\\b(?:(?!\\b(?:tell|ask|order|send|have|let|get|want|watch)\\b)[^.!?;"“”])*?\\b(?:(?:lead|escort|guide|walk|carry|drag|haul|march|bring|accompany|follow)\\s+${whom}\\b|take\\s+${whom}\\s+(?:up|down|back|to|into|out|over|across|home|with)\\b)`,
    "iu",
  );
  return taken.test(declaration);
}

/** What the player says aloud says nothing about where they stand, and neither does a question. */
const ownWords = (declaration: string) =>
  declaration
    .replace(/["“][^"”]*["”]/gu, " ")
    .split(/(?<=[.!?;])\s+/u)
    .filter((sentence) => !sentence.trim().endsWith("?"));
const STANDING =
  /\b(?:(?<!\b(?:look|glance|stare|gaze|shout|call|point|nod|wave|think|gesture|way|road)\s)back\s+(?:at|in|on|to|against)|(?:stand|sit|wait|lean|rest|stay|am|settle)\s+(?:(?!to\b)[a-z]+\s+){0,2}?(?:at|in|on|by|beside|against))\s+(?:the\s+)?([\p{L}\p{N}'’-]+(?:\s+[\p{L}\p{N}'’-]+){0,3})/giu;
const NOT_YET =
  /\b(?:want|need|plan|mean|hope|before|until|till|if|when|once|tell|ask|send|could|should|would|remember|instead|rather|not|never)\b|n['’]t\b/iu;

/** The next-door place the player speaks from: by its own name, or by something only it has ("back at the bell-post"). */
function spokenPlace(room: Room, declaration: string): Journey | null {
  for (const sentence of ownWords(declaration))
    for (const match of sentence.matchAll(STANDING)) {
      if (NOT_YET.test(sentence.slice(0, match.index))) continue;
      const words = match[1]!.split(/\s+/u);
      for (let length = words.length; length > 0; length -= 1) {
        const said = words.slice(0, length).join(" ");
        const place = knownPlace(room.db, room.campaignId, room.here.id, said);
        if (place && refSlug(place.name) === refSlug(said))
          return canWalk(room, place.id, 1) ? { name: place.name, near: true } : null;
        // Any place may have a wooden bench; only a name of its own tells one from another.
        const corner = said.includes("-") ? placeOfCorner(room, said) : null;
        if (corner) return { name: corner, near: true };
      }
    }
  return null;
}

/**
 * The ruled effects of an act that worked, with the hero's own journey among them. Whoever goes along with the hero
 * arrives with them, and nobody goes ahead on a road the hero cannot take.
 */
export function withWhereabouts(
  room: Omit<Room, "here"> & { here: Named | null },
  act: {
    ruling: AttemptRuling;
    declaration: string;
    effects: readonly WorldEffect[];
    /** People here who are free to come and do not travel with the hero already. */
    free: readonly Named[];
    /** A captive gets away by escaping, not by a turn of phrase. */
    held: boolean;
    /** A won plea already makes the person join. */
    recruiting: boolean;
  },
): WorldEffect[] {
  const { here } = room;
  const { ruling, declaration } = act;
  const effects = [...act.effects];
  if (!here || effects.some((effect) => effect.kind === "encounter.start")) return effects;
  const scene: Room = { ...room, here };
  const travel = effects.find((effect) => effect.kind === "party.travel");
  if (travel && !isCorner(travel.destination)) return effects;
  const others = effects.filter((effect) => effect !== travel);
  const nameOfPlace = (id: string): string | null => {
    const place = publicNameOf(room.db, room.campaignId, "location", id);
    if (place) return place.hidden ? null : place.name;
    const made = others.find((effect) => effect.kind === "place.introduce" && refSlug(effect.name) === refSlug(id));
    if (made?.kind === "place.introduce") return made.name;
    const found = knownPlace(room.db, room.campaignId, here.id, id);
    return found && !found.hidden ? found.name : null;
  };
  // Somebody the ruling moved, when the hero went with them.
  const taken = act.held
    ? []
    : others.flatMap((effect) => {
        if (effect.kind !== "npc.move" || !effect.locationId) return [];
        const person =
          publicNameOf(room.db, room.campaignId, "npc", effect.npcId)?.name ?? effect.npcId.replaceAll("-", " ");
        const name = nameOfPlace(effect.locationId);
        return name && !isStill(name, here.name) && goTogether(declaration, ruling.summary, person)
          ? [{ effect, name }]
          : [];
      });
  const named = travel ? { name: travel.destination, near: travel.near ?? true } : (ruling.scene?.endsAt ?? null);
  const journey =
    (named && destination(scene, named)) ??
    (taken[0] ? { name: taken[0].name, near: true } : null) ??
    (act.held ? null : spokenPlace(scene, declaration));
  if (!journey) return others;
  const known = knownPlace(room.db, room.campaignId, here.id, journey.name);
  const open = !known || canWalk(scene, known.id);
  const going: WorldEffect = { kind: "party.travel", destination: journey.name, near: journey.near };
  if (!open) return [going, ...others.filter((effect) => !taken.some((entry) => entry.effect === effect))];
  const settled = others.some((effect) => effect.kind === "npc.join" || effect.kind === "npc.move");
  const asked = !settled && !act.recruiting && ALONG.test(declaration) ? act.free : [];
  const said = plain(declaration);
  const called = asked.filter(({ name }) => said.includes(plain(name)));
  const along = called.length ? called : asked.length === 1 ? asked : [];
  return [
    going,
    ...others,
    ...along.map((person): WorldEffect => ({
      kind: "npc.move",
      npcId: person.id,
      locationId: refSlug(journey.name),
    })),
  ];
}

const GOES =
  "come|climb|step|walk|emerge|arrive|return|go|get|pass|cross|slip|duck|ride|run|surface|make\\s+(?:your|it|the)";
const ARRIVES = new RegExp(
  `\\b(?:you|the\\s+\\w+\\s+of\\s+you)\\b(?:[^.!?;]*?(?:,|\\band\\b|\\bthen\\b))?(?:\\s+(?:both|all|then|finally|now|\\w+ly))*\\s+(?:(?:${GOES})\\b[^.!?;,]{0,60}?\\b(?:at|in|into|to|onto|on|inside)|reach|enter|(?:are|stand|sit|wait)\\s+(?:back\\s+)?(?:at|in|on|inside))\\s+(?:the\\s+)?$`,
  "iu",
);
/** Words that make it a wish, a view, a sign or somebody else's walk. */
const NOT_THERE =
  /\b(?:not|never|before|until|if|would|could|might|should|cannot|want|ready|about|toward|towards|from|watch|see|hear|send|tell|ask|let|look|think|remember|almost|nearly)\b|n['’]t\b|\b(?:road|way|path|route|lane|track|turning)\s+(?:back\s+|down\s+|up\s+)?to\s+(?:the\s+)?$/iu;

/**
 * The known place the prose has walked the hero to although the record left them here, or null. Only a plain arrival at
 * a place by its name counts, the last one told, and only where a road leads.
 */
export function placeInProse(room: Room, narration: string): string | null {
  const places = (
    room.db
      .prepare("SELECT location_id id,public_name name FROM campaign_locations_v28 WHERE campaign_id=?")
      .all(room.campaignId) as Named[]
  ).filter(({ id }) => id === room.here.id || canWalk(room, id));
  let last: Named | null = null;
  for (const sentence of narration.replace(/["“][^"”]*["”]/gu, " ").split(/[.!?;\n]+/u)) {
    let at = -1;
    for (const place of places) {
      const bare = place.name.replace(/^the\s+/iu, "").replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
      for (const match of sentence.matchAll(
        new RegExp(`(?<![\\p{L}\\p{N}-])${bare}(?![\\p{L}\\p{N}-]|['’]s)`, "giu"),
      )) {
        const before = sentence.slice(0, match.index);
        if (match.index > at && ARRIVES.test(before) && !NOT_THERE.test(before)) {
          at = match.index;
          last = place;
        }
      }
    }
  }
  return last && last.id !== room.here.id ? last.name : null;
}
