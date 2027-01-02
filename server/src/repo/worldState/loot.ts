/**
 * What an improvised find really is. "A silver dagger" becomes the catalogue's dagger, which can be worn,
 * sold and lost like any other. Whatever the catalogue does not know stays a plain keepsake: a public fact
 * on its owner, with no use of its own beyond being handed over, sold for a coin, or lost.
 */
import type DatabaseDriver from "better-sqlite3";
import { itemCatalogDefinitionSchema } from "@velvet/contracts";
import { foldName } from "../foldName.js";

/** Gold a ruling may hand over in goods: little for the asking, more for a won roll. */
export const FREE_FIND_GOLD = 10;
export const EARNED_FIND_GOLD = 50;

export interface OrdinaryItem {
  reference: { kind: "item"; packId: string; packVersion: string; definitionId: string };
  name: string;
  stackable: boolean;
  /** How many single pieces the price is for. */
  bundle: number;
  /** The label speaks of a whole bundle rather than one piece. */
  plural: boolean;
  /** Price in the catalogue, in whole gold; below one is zero. */
  gold: number;
}

/** Everyday words for things the catalogue lists under a longer or different name. */
const ALIASES: Record<string, string> = {
  sword: "shortsword",
  "short sword": "shortsword",
  "long sword": "longsword",
  "great sword": "greatsword",
  knife: "dagger",
  "throwing knife": "dagger",
  axe: "handaxe",
  hatchet: "handaxe",
  "hand axe": "handaxe",
  "battle axe": "battleaxe",
  staff: "quarterstaff",
  cudgel: "club",
  bow: "shortbow",
  "short bow": "shortbow",
  "long bow": "longbow",
  crossbow: "light crossbow",
  rope: "hempen rope",
  lantern: "hooded lantern",
  mirror: "steel mirror",
  bottle: "glass bottle",
  mug: "flask or tankard",
  tankard: "flask or tankard",
  flask: "flask or tankard",
  jug: "jug or pitcher",
  pitcher: "jug or pitcher",
  clothes: "common clothes",
  pickaxe: "miner's pick",
  sledgehammer: "sledge hammer",
  handcuff: "manacles",
  shackle: "manacles",
  quill: "ink pen",
  pen: "ink pen",
  spade: "shovel",
  tent: "two-person tent",
  "plate armor": "plate",
  "plate mail": "plate",
  "splint armor": "splint",
  "splint mail": "splint",
  "iron chain": "chain",
  padlock: "lock",
};
/** Catalogue names that mean something else in ordinary talk: a dinner plate, a gold chain, a lock of hair. */
const AMBIGUOUS = new Set(["plate", "splint", "chain", "lock", "book"]);
/** Words that make a thing no longer the thing it is named after. */
const NOT_REALLY =
  /\b(?:broken|toy|fake|false|snapped|shattered|ruined|miniature|tiny|painted|model|drawing|picture|sketch|map|recipe|receipt|key|half|piece|shard|fragment|hilt|handle|sheath|scabbard|wooden (?:sword|dagger|knife|axe))\b/u;

function singular(word: string): string {
  if (word === "knives") return "knife";
  if (word.length <= 3) return word;
  return word.replace(/(ch|sh|x)es$/u, "$1").replace(/([^s'u])s$/u, "$1");
}

/** Lower-case words without accents, articles, owners ("the guard's") or plural endings. */
function normal(text: string): string {
  return foldName(text)
    .replace(/[\u2018\u2019]/gu, "'")
    .replace(/[^a-z0-9' -]+/gu, " ")
    .split(/\s+/u)
    .filter((word) => word && !["a", "an", "the", "some", "his", "her", "their", "my"].includes(word))
    .map(singular)
    .join(" ");
}

/** "Clothes, Common" and "Rope, Hempen (50 feet)" as people say them. */
function spoken(name: string): string {
  const [head, detail] = name.replace(/\([^)]*\)/gu, "").split(",");
  return normal(detail ? `${detail} ${head}` : head!);
}

export const goldOf = (
  db: DatabaseDriver.Database,
  price: { amount: number; currency: Record<string, unknown> },
): number => {
  const row = db
    .prepare(
      `SELECT json_extract(definition_json,'$.mechanics.minorPerMajor') minor FROM rpg_catalog_definitions
      WHERE pack_id=? AND pack_version=? AND kind='currency' AND definition_id=?`,
    )
    .get(price.currency.packId, price.currency.packVersion, price.currency.definitionId) as
    { minor: number | null } | undefined;
  return Math.floor(price.amount / (row?.minor || 1));
};

/** The ordinary catalogue item a label names, or null. Magic is never matched: nobody stumbles on it by words. */
export function ordinaryItem(db: DatabaseDriver.Database, campaignId: string, label: string): OrdinaryItem | null {
  if (NOT_REALLY.test(foldName(label))) return null;
  const rows = db
    .prepare(
      `SELECT definition.pack_id packId,definition.pack_version packVersion,definition.definition_id definitionId,
        definition.definition_json json FROM campaign_catalog_current_pins pin
      JOIN rpg_catalog_definitions definition ON definition.pack_id=pin.pack_id AND definition.pack_version=pin.pack_version
      WHERE pin.campaign_id=? AND definition.kind='item'
        AND json_extract(definition.definition_json,'$.mechanics.magic') IS NULL
      ORDER BY pin.position,definition.definition_id`,
    )
    .all(campaignId) as { packId: string; packVersion: string; definitionId: string; json: string }[];
  const byName = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const name = spoken((JSON.parse(row.json) as { name: string }).name);
    if (!byName.has(name)) byName.set(name, row);
  }
  // Where it came from or what is on it says nothing: "ring from the chest" is a ring.
  const said = normal(label).split(/ (?:from|with|in|on|for) /u)[0]!;
  // "Coil of rope" and "vial of perfume" are about what follows, "dagger of the guard" about what comes before.
  const [before, after] = said.split(" of ");
  const named = (name: string) =>
    (AMBIGUOUS.has(name) ? undefined : byName.get(name)) ?? byName.get(normal(ALIASES[name] ?? ""));
  let found = named(said);
  for (const phrase of [after, before]) {
    const words = phrase?.split(" ") ?? [];
    // The last words say what it is; the ones before only describe it.
    for (let from = 0; from < words.length && !found; from += 1) {
      const name = words.slice(from).join(" ");
      found = named(name);
    }
  }
  if (!found) return null;
  const definition = itemCatalogDefinitionSchema.parse(JSON.parse(found.json));
  if (!definition.mechanics.price) return null;
  // Packs count single arrows, while the price is for the bundle the name gives.
  const bundle = Number(/\((?:bag of )?([\d,]{2,})\)/u.exec(definition.name)?.[1]!.replace(/,/gu, "") ?? 1);
  // "Quiver of arrows" is a bundle; "arrow" is one.
  const plural = bundle > 1 && new RegExp(`${spoken(definition.name).split(" ").at(-1)!}s`, "u").test(foldName(label));
  return {
    reference: {
      kind: "item",
      packId: found.packId,
      packVersion: found.packVersion,
      definitionId: found.definitionId,
    },
    name: definition.name,
    stackable: definition.mechanics.stackable,
    bundle,
    plural,
    gold: goldOf(db, definition.mechanics.price as { amount: number; currency: Record<string, unknown> }),
  };
}

const CARRIED = "carried:";
const PREDICATE = "carries-";
export interface Keepsake {
  /** Stands in for an inventory entry id in rulings. */
  id: string;
  factId: string;
  predicate: string;
  label: string;
  quantity: number;
}

export const keepsakePredicate = (slug: string) => `${PREDICATE}${slug}`;
/** What a character carries is counted by item effects; a loose fact about it would mint or rename things. */
export const isKeepsakeFact = (fact: { subjectKind: string; predicate: string }) =>
  fact.subjectKind === "actor" && /^carr(?:ies|ying|ied)-/u.test(fact.predicate);
export const isKeepsakeId = (itemId: string) => itemId.startsWith(CARRIED);
export const keepsakeText = (label: string, quantity: number) => (quantity > 1 ? `${label} (x${quantity})` : label);

/** The plain things a character carries that no catalogue describes. */
export function keepsakesOf(db: DatabaseDriver.Database, campaignId: string, actorId: string): Keepsake[] {
  const rows = db
    .prepare(
      `SELECT fact_id factId,predicate,value_text value FROM world_facts WHERE campaign_id=? AND subject_kind='actor'
        AND subject_id=? AND predicate LIKE 'carries-%' AND superseded_at IS NULL ORDER BY rowid DESC LIMIT 20`,
    )
    .all(campaignId, actorId) as { factId: string; predicate: string; value: string }[];
  return rows.map(({ factId, predicate, value }) => {
    const count = / \(x(\d+)\)$/u.exec(value);
    return {
      id: `${CARRIED}${predicate.slice(PREDICATE.length)}`,
      factId,
      predicate,
      label: count ? value.slice(0, count.index) : value,
      quantity: count ? Number(count[1]) : 1,
    };
  });
}

/** What that many pieces cost new, in whole gold. */
export const worthOf = (item: Pick<OrdinaryItem, "gold" | "bundle"> | null, quantity: number): number =>
  item ? Math.floor((item.gold * quantity) / item.bundle) : 0;

/** A buyer pays half of what a thing costs new, and a coin for a lot worth less than that. */
export const salePrice = (worth: number): number => Math.max(1, Math.floor(worth / 2));

/** Whether somebody's words name this thing, so a costly sale is their own idea. */
export function namesItem(declaration: string, item: string): boolean {
  const said = ` ${normal(declaration)} `;
  const heads = [spoken(item), ...Object.keys(ALIASES).filter((word) => normal(ALIASES[word]!) === spoken(item))];
  return heads.some((head) => said.includes(` ${normal(head)} `) || said.includes(` ${head.split(" ").at(-1)} `));
}
