import type { CharacterDerivedStats } from "@velvet/contracts";
import type { StudioController, StudioDraft, StudioPreviewEntry } from "./studioTypes";

/** A draft of the SRD starter book, for the studio's tests only. */
const PACK = { packId: "srd-5.1-starter", packVersion: "1.0.0" };
const ref = <Kind extends string>(kind: Kind, definitionId: string) => ({ ...PACK, kind, definitionId });
export const RACES = [
  ["srd-5.1:race:human", "Human"],
  ["srd-5.1:race:dwarf", "Dwarf"],
  ["srd-5.1:race:elf", "Elf"],
] as const;
export const CLASSES = [
  ["srd-5.1:class:fighter", "Fighter"],
  ["srd-5.1:class:cleric", "Cleric"],
  ["srd-5.1:class:rogue", "Rogue"],
] as const;
const option = <Kind extends string>(kind: Kind, [id, name]: readonly [string, string]) => ({
  reference: ref(kind, id),
  name,
  description: `${name} text from the book.`,
});
export const raceRef = (index: number) => ref("race", RACES[index]![0]);
export const classRef = (index: number) => ref("class", CLASSES[index]![0]);
export const ACOLYTE = ref("background", "srd-5.1:background:acolyte");
export const SPELLS = [ref("spell", "srd-5.1:spell:bless"), ref("spell", "srd-5.1:spell:cure-wounds")];

export function derived(maxHp: number, armorClass = 10): CharacterDerivedStats {
  return {
    maxHp,
    defenses: { guard: armorClass, evasion: 10, will: 10 },
    initiative: 0,
    speed: 30,
    carryingLimit: 150,
    spellAttack: 2,
    saveDc: 10,
    armorClass,
    proficiencyBonus: 2,
    abilityModifiers: { strength: 2, dexterity: 2, constitution: 1, intelligence: 1, wisdom: 0, charisma: -1 },
    explanations: [],
  } as CharacterDerivedStats;
}

type Selections = Partial<StudioDraft["selections"]>;
export function makeDraft(selections: Selections = {}, over: Partial<StudioDraft> = {}): StudioDraft {
  const chosen = {
    race: null,
    background: null,
    class: null,
    starterGrant: null,
    preparedSpells: [],
    ...selections,
  } as StudioDraft["selections"];
  const cleric = chosen.class?.definitionId === "srd-5.1:class:cleric";
  const issues: StudioDraft["completion"]["issues"] = [];
  if (!chosen.race) issues.push({ code: "missing-race", path: "selections.race", message: "Select one race." });
  if (!chosen.background)
    issues.push({ code: "missing-background", path: "selections.background", message: "Select one background." });
  if (!chosen.class) issues.push({ code: "missing-class", path: "selections.class", message: "Select one class." });
  if (!chosen.starterGrant)
    issues.push({ code: "missing-starter-grant", path: "selections.starterGrant", message: "Select one." });
  if (cleric && chosen.preparedSpells.length !== SPELLS.length)
    issues.push({ code: "missing-prepared-spells", path: "selections.preparedSpells", message: "Select each." });
  return {
    id: "draft-1",
    campaignId: "campaign-1",
    personaId: "persona-1",
    status: "active",
    durability: "durable",
    expiresAt: null,
    effectivelyExpired: false,
    revision: 3,
    rulesProfileId: "srd-5.1",
    rulesetId: "srd-5.1",
    rulesetVersion: "1",
    pins: [{ ...PACK, publicationDigest: "a".repeat(64) }],
    allocation: {
      method: "standard-array",
      scores: { strength: 15, dexterity: 14, constitution: 13, intelligence: 12, wisdom: 10, charisma: 8 },
    },
    selections: chosen,
    choiceGroups: [
      { id: "race", required: true, options: RACES.map((entry) => option("race", entry)) },
      { id: "background", required: true, options: [option("background", ["srd-5.1:background:acolyte", "Acolyte"])] },
      { id: "class", required: true, options: CLASSES.map((entry) => option("class", entry)) },
      { id: "starter-grant", required: true, options: ["kit", "currency"] },
      ...(cleric
        ? [
            {
              id: "prepared-spells" as const,
              required: true as const,
              options: [
                { reference: SPELLS[0]!, name: "Bless", description: "Catalog coverage marker only." },
                { reference: SPELLS[1]!, name: "Cure Wounds", description: "Catalog coverage marker only." },
              ],
            },
          ]
        : []),
    ],
    completion: { complete: issues.length === 0, issues },
    derivedPreview: chosen.race && chosen.class ? derived(10) : null,
    startingGrants: [],
    createdAt: "2027-01-02T10:00:00.000Z",
    updatedAt: "2027-01-02T10:00:00.000Z",
    ...over,
  } as StudioDraft;
}

export function entry(maxHp: number | null, finalScores: Record<string, number> | null = null): StudioPreviewEntry {
  return {
    valid: true,
    issues: [],
    normalizedChange: null,
    finalScores,
    derived: maxHp === null ? null : derived(maxHp),
    completion: { complete: false, issues: [] },
  };
}

export function controller(draft: StudioDraft, over: Partial<StudioController> = {}): StudioController {
  return {
    draft,
    saveState: "saved",
    apply: () => undefined,
    undo: () => undefined,
    redo: () => undefined,
    canUndo: false,
    canRedo: false,
    refresh: () => undefined,
    ...over,
  };
}
