import { useEffect, useRef, useState } from "react";
import { signed } from "../../play/sheet/sheetWords";
import { refKey } from "./studioSteps";
import type { StudioDraft, StudioPreviewEntry } from "./studioTypes";
import { abilityName } from "./studioWords";
import "./sheetPreview.css";

/** Everything the sheet preview says. Words only: every number comes from the game's own preview. */
export const SHEET_PREVIEW_WORDS = {
  heading: "Your hero's sheet",
  unnamed: "Your hero",
  nothingYet: "Pick an ancestry and a calling to see your numbers.",
  abilities: "Abilities",
  looking: "If you pick this",
  notPossible: "That one does not fit your other choices.",
  ready: "Ready to play",
  left: (count: number) => (count === 1 ? "1 thing left to choose" : `${count} things left to choose`),
  up: (by: number) => `up ${by}`,
  down: (by: number) => `down ${by}`,
  stats: {
    hp: "Hit points",
    armour: "Armour",
    speed: "Speed",
    quickness: "Quickness",
    training: "Training bonus",
    spellBonus: "Spell bonus",
    spellResist: "To resist your spells",
  },
  feet: (speed: number) => `${speed} ft`,
} as const;

export interface SheetPreviewProps {
  draft: StudioDraft;
  /** What to show: an option being looked at, or the draft as it is. */
  entry: StudioPreviewEntry | undefined;
  /** The draft as it is, to mark what the looked-at option would change. */
  current?: StudioPreviewEntry | undefined;
  /** True while `entry` is an option being looked at. */
  highlight?: boolean;
  placement?: "side" | "sheet" | "review";
  heroName?: string;
  /** Say saved changes out loud (polite). Off where another copy of the sheet already does. */
  announce?: boolean;
}

interface Stat {
  id: string;
  label: string;
  value: number;
  text: string;
}

const casts = (draft: StudioDraft, entry: StudioPreviewEntry | undefined, highlight: boolean) => {
  const spells = highlight ? entry?.normalizedChange?.selections?.preparedSpells : undefined;
  if (spells) return spells.length > 0;
  if (highlight && entry?.normalizedChange?.selections?.class) return false;
  return (
    (draft.selections.preparedSpells?.length ?? 0) > 0 ||
    draft.choiceGroups.some((group) => group.id === "prepared-spells")
  );
};

/** The numbers of one preview entry, in the order the sheet shows them. */
export function statsOf(entry: StudioPreviewEntry | undefined, spells: boolean): Stat[] {
  const derived = entry?.derived;
  if (!derived) return [];
  const words = SHEET_PREVIEW_WORDS.stats;
  const stats: Stat[] = [{ id: "hp", label: words.hp, value: derived.maxHp, text: String(derived.maxHp) }];
  if (derived.armorClass !== undefined)
    stats.push({ id: "armour", label: words.armour, value: derived.armorClass, text: String(derived.armorClass) });
  stats.push(
    { id: "speed", label: words.speed, value: derived.speed, text: SHEET_PREVIEW_WORDS.feet(derived.speed) },
    { id: "quickness", label: words.quickness, value: derived.initiative, text: signed(derived.initiative) },
  );
  if (derived.proficiencyBonus !== undefined)
    stats.push({
      id: "training",
      label: words.training,
      value: derived.proficiencyBonus,
      text: signed(derived.proficiencyBonus),
    });
  if (spells)
    stats.push(
      { id: "spell-bonus", label: words.spellBonus, value: derived.spellAttack, text: signed(derived.spellAttack) },
      { id: "spell-resist", label: words.spellResist, value: derived.saveDc, text: String(derived.saveDc) },
    );
  return stats;
}

const deltaWords = (after: number, before: number | undefined) =>
  before === undefined || before === after
    ? ""
    : after > before
      ? SHEET_PREVIEW_WORDS.up(after - before)
      : SHEET_PREVIEW_WORDS.down(before - after);

/** "Hit points 13, up 1. Armour 12, down 1." for the numbers that moved between two entries. */
export function movedWords(before: ReadonlyArray<Stat>, after: ReadonlyArray<Stat>): string {
  const was = new Map(before.map((stat) => [stat.id, stat.value]));
  const parts = after.flatMap((stat) => {
    const delta = deltaWords(stat.value, was.get(stat.id));
    return delta ? [`${stat.label} ${stat.text}, ${delta}`] : [];
  });
  return parts.length ? `${parts.join(". ")}.` : "";
}

function nameOf(draft: StudioDraft, group: "race" | "class", reference: unknown): string | null {
  if (!reference || typeof reference !== "object") return null;
  const key = refKey(reference as Parameters<typeof refKey>[0]);
  const found = draft.choiceGroups.find((item) => item.id === group);
  if (!found || !("options" in found)) return null;
  for (const option of found.options as ReadonlyArray<unknown>)
    if (typeof option === "object" && option && "reference" in option && "name" in option)
      if (refKey((option as { reference: Parameters<typeof refKey>[0] }).reference) === key)
        return String((option as { name: unknown }).name);
  return null;
}

/**
 * The hero's sheet as the game works it out: hit points, armour, speed and the rest, and the six abilities. When an
 * option is being looked at, what it would change is marked ("Hit points 12, up 1"). Nothing is worked out here.
 */
export function SheetPreview({
  draft,
  entry,
  current,
  highlight = false,
  placement = "side",
  heroName,
  announce = true,
}: SheetPreviewProps) {
  const looking = highlight && entry !== undefined && entry !== current;
  const shown = entry ?? current;
  const spells = casts(draft, shown, looking);
  const stats = statsOf(shown, spells);
  const baseline = looking ? statsOf(current, casts(draft, current, false)) : [];
  const was = new Map(baseline.map((stat) => [stat.id, stat.value]));

  const picked = looking ? shown?.normalizedChange?.selections : undefined;
  const race = nameOf(draft, "race", picked?.race ?? draft.selections.race);
  const calling = nameOf(draft, "class", picked?.class ?? draft.selections.class);
  const who = [race, calling].filter(Boolean).join(" ");

  const saved = draft.allocation.scores as Readonly<Record<string, number>>;
  const ids = Object.keys(saved);
  const scores = shown?.finalScores ?? null;
  const baseScores = looking ? (current?.finalScores ?? null) : null;
  const modifiers = shown?.derived?.abilityModifiers;

  // Say what a save changed, once, politely. Looking at options is said by the studio itself.
  const [said, setSaid] = useState("");
  const heard = useRef<Stat[] | null>(null);
  const currentStats = statsOf(current, casts(draft, current, false));
  const currentKey = JSON.stringify(currentStats);
  useEffect(() => {
    const next = JSON.parse(currentKey) as Stat[];
    const before = heard.current;
    heard.current = next;
    if (!announce || !before || next.length === 0) return;
    const words = movedWords(before, next);
    if (words) setSaid(words);
  }, [currentKey, announce]);

  const issues = shown?.completion.issues.length ?? 0;
  return (
    <section
      className="sheet-preview"
      data-placement={placement}
      data-looking={looking ? "true" : undefined}
      aria-label={SHEET_PREVIEW_WORDS.heading}
    >
      <header className="sheet-preview__top">
        <p className="sheet-preview__name">{heroName || SHEET_PREVIEW_WORDS.unnamed}</p>
        {who ? <p className="sheet-preview__who">{who}</p> : null}
        {looking ? <p className="sheet-preview__looking">{SHEET_PREVIEW_WORDS.looking}</p> : null}
      </header>
      {shown && !shown.valid ? <p className="sheet-preview__note">{SHEET_PREVIEW_WORDS.notPossible}</p> : null}
      {stats.length === 0 ? (
        <p className="sheet-preview__note">{SHEET_PREVIEW_WORDS.nothingYet}</p>
      ) : (
        <ul className="sheet-preview__stats">
          {stats.map((stat) => {
            const delta = looking ? deltaWords(stat.value, was.get(stat.id)) : "";
            return (
              <li
                key={stat.id}
                className="sheet-preview__stat"
                data-stat={stat.id}
                data-moved={delta ? (stat.value > (was.get(stat.id) ?? 0) ? "up" : "down") : undefined}
              >
                <span className="sheet-preview__label">{stat.label}</span>{" "}
                <strong className="sheet-preview__value">{stat.text}</strong>
                {delta ? (
                  <>
                    <span className="sr-only">,</span> <span className="sheet-preview__delta">{delta}</span>
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {ids.length > 0 ? (
        <div className="sheet-preview__abilities-block">
          <h3 className="sheet-preview__subheading">{SHEET_PREVIEW_WORDS.abilities}</h3>
          <ul className="sheet-preview__abilities">
            {ids.map((id) => {
              const score = scores?.[id] ?? saved[id]!;
              const before = baseScores?.[id];
              const delta = looking ? deltaWords(score, before) : "";
              const modifier = modifiers?.[id];
              return (
                <li
                  key={id}
                  className="sheet-preview__ability"
                  data-ability={id}
                  data-moved={delta ? (score > (before ?? 0) ? "up" : "down") : undefined}
                >
                  <span className="sheet-preview__label">{abilityName(id)}</span>{" "}
                  <strong className="sheet-preview__value">{score}</strong>
                  {modifier !== undefined ? (
                    <>
                      {" "}
                      <span className="sheet-preview__modifier">({signed(modifier)})</span>
                    </>
                  ) : null}
                  {delta ? (
                    <>
                      <span className="sr-only">,</span> <span className="sheet-preview__delta">{delta}</span>
                    </>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      {shown && placement !== "review" && (shown.completion.complete || issues > 0) ? (
        <p className="sheet-preview__left" data-ready={shown.completion.complete ? "true" : undefined}>
          {shown.completion.complete ? SHEET_PREVIEW_WORDS.ready : SHEET_PREVIEW_WORDS.left(issues)}
        </p>
      ) : null}
      <p className="sr-only" aria-live="polite">
        {said}
      </p>
    </section>
  );
}
