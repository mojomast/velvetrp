import {
  CHARACTER_BUILDER_STANDARD_ARRAY,
  MAX_CHARACTER_DRAFT_PRESETS,
  backgroundCatalogDefinitionSchema,
  classCatalogDefinitionSchema,
  raceCatalogDefinitionSchema,
  type CatalogDefinition,
  type CharacterDraftChange,
} from "@velvet/contracts";

type RaceDefinition = ReturnType<typeof raceCatalogDefinitionSchema.parse>;
type ClassDefinition = ReturnType<typeof classCatalogDefinitionSchema.parse>;
type BackgroundDefinition = ReturnType<typeof backgroundCatalogDefinitionSchema.parse>;

/** One quick-build suggestion before the preview checks it. */
export interface CharacterBuildPresetCandidate {
  id: string;
  name: string;
  pitch: string;
  change: CharacterDraftChange;
}

/**
 * Which SRD abilities come right after a class's main ability. The catalog names only one main
 * ability, so this keeps, for example, a wizard's Constitution ahead of its Strength.
 */
const SRD_FOLLOW_UP: Readonly<Record<string, readonly string[]>> = {
  barbarian: ["constitution", "dexterity"],
  bard: ["dexterity", "constitution"],
  cleric: ["constitution", "strength"],
  druid: ["constitution", "dexterity"],
  fighter: ["constitution", "dexterity"],
  monk: ["wisdom", "constitution"],
  paladin: ["strength", "constitution"],
  ranger: ["wisdom", "constitution"],
  rogue: ["constitution", "wisdom"],
  sorcerer: ["constitution", "dexterity"],
  warlock: ["constitution", "dexterity"],
  wizard: ["constitution", "dexterity"],
};

function slug(definitionId: string): string {
  return definitionId.split(":").pop() ?? definitionId;
}

function label(abilityId: string): string {
  return abilityId.charAt(0).toUpperCase() + abilityId.slice(1);
}

/** Abilities in the order a class wants them: main ability first, then its follow-ups, saves, then the rest. */
export function abilityPriority(klass: ClassDefinition, abilityIds: readonly string[]): string[] {
  const known = new Set(abilityIds);
  const order = [
    klass.mechanics.primaryAttribute,
    ...(SRD_FOLLOW_UP[slug(klass.reference.definitionId)] ?? []),
    ...klass.mechanics.savingAttributes,
    "constitution",
    "dexterity",
    ...abilityIds,
  ];
  return [...new Set(order.filter((id) => known.has(id)))];
}

/** The ancestry whose bonuses best fit the class's priorities; ties go to more bonus, then name. */
export function suggestedRace(races: readonly RaceDefinition[], priority: readonly string[]): RaceDefinition | null {
  const bonus = (race: RaceDefinition, id: string) =>
    (race.mechanics.attributeBonuses as Record<string, number | undefined>)[id] ?? 0;
  const total = (race: RaceDefinition) =>
    Object.values(race.mechanics.attributeBonuses as Record<string, number | undefined>).reduce<number>(
      (sum, value) => sum + (value ?? 0),
      0,
    );
  return (
    [...races].sort((left, right) => {
      for (const id of priority.slice(0, 3)) {
        const difference = bonus(right, id) - bonus(left, id);
        if (difference !== 0) return difference;
      }
      return total(right) - total(left) || left.name.localeCompare(right.name, "en");
    })[0] ?? null
  );
}

function suggestedBackground(backgrounds: readonly BackgroundDefinition[]): BackgroundDefinition | null {
  return (
    backgrounds.find((value) => slug(value.reference.definitionId) === "acolyte") ??
    [...backgrounds].sort((left, right) => left.name.localeCompare(right.name, "en"))[0] ??
    null
  );
}

/**
 * One quick build per class in the pinned catalog: the best-fitting ancestry, the standard array in
 * the class's order, the Acolyte background (or the only one there is) and the starting kit. Prepared
 * spells are left for the preview to fill, and the preview decides which candidates are complete.
 */
export function characterBuildPresetCandidates(
  definitions: readonly CatalogDefinition[],
  abilityIds: readonly string[],
): CharacterBuildPresetCandidate[] {
  const parse = <T>(schema: { safeParse(value: unknown): { success: boolean; data?: T } }, kind: string) =>
    definitions
      .filter((value) => value.reference.kind === kind)
      .map((value) => schema.safeParse(value))
      .filter((value): value is { success: true; data: T } => value.success)
      .map((value) => value.data);
  const races = parse<RaceDefinition>(raceCatalogDefinitionSchema, "race");
  const classes = parse<ClassDefinition>(classCatalogDefinitionSchema, "class").sort((left, right) =>
    left.name.localeCompare(right.name, "en"),
  );
  const background = suggestedBackground(parse<BackgroundDefinition>(backgroundCatalogDefinitionSchema, "background"));
  if (!background || abilityIds.length !== CHARACTER_BUILDER_STANDARD_ARRAY.length) return [];
  const presets: CharacterBuildPresetCandidate[] = [];
  for (const klass of classes.slice(0, MAX_CHARACTER_DRAFT_PRESETS)) {
    const priority = abilityPriority(klass, abilityIds);
    const race = suggestedRace(races, priority);
    if (!race || priority.length !== abilityIds.length) continue;
    const scores = Object.fromEntries(priority.map((id, index) => [id, CHARACTER_BUILDER_STANDARD_ARRAY[index]!]));
    const main = label(priority[0]!);
    const fits = ((race.mechanics.attributeBonuses as Record<string, number | undefined>)[priority[0]!] ?? 0) > 0;
    presets.push({
      id: `preset.${klass.reference.definitionId}`.slice(0, 128),
      name: `${race.name} ${klass.name}`.slice(0, 60).trim(),
      pitch: (fits
        ? `${main} comes first, and the ${race.name} ancestry adds to it. ${background.name} background with the starting kit.`
        : `${main} comes first. ${race.name} ancestry, ${background.name} background and the starting kit.`
      ).slice(0, 200),
      change: {
        selections: {
          race: race.reference,
          background: background.reference,
          class: klass.reference,
          starterGrant: "kit",
        },
        allocation: { method: "standard-array", scores: scores as never },
      },
    });
  }
  return presets;
}
