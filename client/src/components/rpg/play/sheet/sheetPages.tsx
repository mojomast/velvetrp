import { useContext, useId, useState } from "react";
import type { PlaySheet, TableView } from "@velvet/contracts";
import { spokenName } from "../intent/pickables";
import { useIntent } from "../intent/useIntent";
import { sentence } from "../panelWords";
import { OpenRowContext, SheetRow, SheetRows, SheetSection, type RowWords } from "./SheetRow";
import {
  coinWords,
  countedThings,
  damageWords,
  featureLine,
  magicFirst,
  nameOf,
  plainSpell,
  signed,
  SKILL_USES,
  skillsInOrder,
  spellDetails,
  spellLine,
  thingDetails,
  thingLine,
  thingsToHand,
  TIE_WORDS,
  weaponDetails,
  weaponLine,
} from "./sheetWords";
import { keyOf, type SheetTab } from "./useSheetMarks";

type Entries<K extends "weapons" | "things" | "skills" | "features"> = PlaySheet[K];
const coinOf = (sheet: PlaySheet) => coinWords(sheet.money?.currency ?? "gold");

function Star() {
  return (
    <span className="sheet-star">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="m12 3 2.7 5.8 6.3.8-4.6 4.3 1.2 6.2L12 17l-5.6 3.1 1.2-6.2L3 9.6l6.3-.8Z" />
      </svg>
      <span className="sr-only">Important</span>
    </span>
  );
}
const weaponRows = (sheet: PlaySheet, weapons: Entries<"weapons">): RowWords[] =>
  weapons.map((weapon) => ({
    id: keyOf(weapon),
    mark: keyOf(weapon),
    name: nameOf(weapon),
    target: weapon,
    line: weaponLine(weapon),
    number: signed(weapon.attackBonus),
    note: damageWords(weapon),
    details: weaponDetails(weapon, coinOf(sheet)),
    quiet: weapon.notNow !== null,
  }));
const thingRows = (sheet: PlaySheet, things: Entries<"things">): RowWords[] =>
  things.map((thing) => ({
    id: keyOf(thing),
    mark: keyOf(thing),
    name: nameOf(thing),
    target: thing,
    line: thingLine(thing),
    note: thing.important ? <Star /> : undefined,
    details: thingDetails(thing, coinOf(sheet)),
  }));
const skillRows = (skills: Entries<"skills">): RowWords[] =>
  skills.map((skill) => ({
    id: keyOf(skill),
    name: skill.name,
    target: skill,
    line: [skill.hampered && "Harder now", SKILL_USES[skill.id]].filter(Boolean).join(". "),
    tone: skill.hampered ? "warn" : undefined,
    number: signed(skill.bonus),
    details: `${signed(skill.bonus)} goes on the die when you try. It rests on your ${skill.ability}${skill.trained ? ", and you are trained in it" : ""}.`,
  }));
const spellRows = (spells: NonNullable<PlaySheet["magic"]>["spells"]): RowWords[] =>
  spells.map((spell) => ({
    id: keyOf(spell),
    mark: keyOf(spell),
    name: spell.name,
    target: spell,
    line: spellLine(spell),
    note: spell.ready ? (spell.level ? "Ready" : undefined) : "Not now",
    details: spellDetails(spell),
    about: plainSpell(spell.about),
    quiet: !spell.ready,
  }));
const featureRows = (features: Entries<"features">): RowWords[] =>
  features.map((feature) => ({
    id: keyOf(feature),
    mark: keyOf(feature),
    name: feature.name,
    target: feature,
    line: featureLine(feature),
    about: feature.about,
    quiet: !feature.passive && !feature.ready,
  }));

function More({ children, tab, onTab }: { children: string; tab: SheetTab; onTab: (tab: SheetTab) => void }) {
  return (
    <button type="button" data-step className="sheet-all" onClick={() => onTab(tab)}>
      {children}
    </button>
  );
}

/** What to do next: the one page a new player needs. */
export function DoPage({ sheet, onTab }: { sheet: PlaySheet; onTab: (tab: SheetTab) => void }) {
  const best = skillsInOrder(sheet).slice(0, 5);
  const spells = sheet.magic?.spells.filter(({ ready }) => ready) ?? [];
  const gifts = sheet.features.filter(({ passive, ready }) => !passive && ready);
  const things = thingsToHand(sheet);
  const weapons = sheet.weapons.length > 0 && (
    <SheetSection key="weapons" title="Weapons">
      <SheetRows rows={weaponRows(sheet, sheet.weapons.slice(0, 5))} columns="damage" />
      {sheet.weapons.length > 5 && (
        <More tab="things" onTab={onTab}>
          All your weapons
        </More>
      )}
    </SheetSection>
  );
  const magic = spells.length > 0 && (
    <SheetSection key="magic" title="Magic you can use now">
      <SheetRows rows={spellRows(spells.slice(0, 5)).map((row) => ({ ...row, note: undefined }))} />
      <More tab="magic" onTab={onTab}>
        All your magic
      </More>
    </SheetSection>
  );
  return (
    <>
      {magicFirst(sheet) ? [magic, weapons] : [weapons, magic]}
      {gifts.length > 0 && (
        <SheetSection title="Gifts you can use now">
          <SheetRows rows={featureRows(gifts)} />
        </SheetSection>
      )}
      {best.length > 0 && (
        <SheetSection title="Good at">
          <SheetRows rows={skillRows(best)} />
          <More tab="skills" onTab={onTab}>
            Everything you can try
          </More>
        </SheetSection>
      )}
      {things.length > 0 && (
        <SheetSection title="To hand">
          <SheetRows rows={thingRows(sheet, things.slice(0, 5))} />
          <More tab="things" onTab={onTab}>
            Everything you carry
          </More>
        </SheetSection>
      )}
      {!weapons && !magic && !gifts.length && !best.length && (
        <p className="sheet-plain">
          You need nothing from this sheet to act. Write what you try in your own words, and the story answers.
        </p>
      )}
    </>
  );
}

export function SkillsPage({ sheet }: { sheet: PlaySheet }) {
  const skills = skillsInOrder(sheet);
  const trained = skills.filter((skill) => skill.trained);
  const others = skills.filter((skill) => !skill.trained);
  const counted = countedThings(sheet);
  return (
    <>
      {trained.length > 0 && (
        <SheetSection title="Trained">
          <SheetRows rows={skillRows(trained)} />
        </SheetSection>
      )}
      {others.length > 0 && (
        <SheetSection title={trained.length ? "Anybody can try" : "Skills"}>
          <SheetRows rows={skillRows(others)} />
        </SheetSection>
      )}
      {sheet.features.length > 0 && (
        <SheetSection title="Gifts">
          <SheetRows rows={featureRows(sheet.features)} />
        </SheetSection>
      )}
      {counted.length > 0 && (
        <SheetSection title="To spend">
          <SheetRows
            rows={counted.map((entry) => ({
              id: keyOf(entry),
              name: entry.name,
              target: entry,
              note: `${entry.left} of ${entry.max}`,
            }))}
          />
        </SheetSection>
      )}
    </>
  );
}

const SEARCH_FROM = 12;
const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function ThingsPage({ sheet }: { sheet: PlaySheet }) {
  const id = useId();
  const [query, setQuery] = useState("");
  const { marks } = useContext(OpenRowContext);
  const all = sheet.weapons.length + sheet.things.length;
  const found = ({ name, from }: { name: string; from: string | null }) =>
    plain(`${name} ${spokenName(name)} ${from ?? ""}`).includes(plain(query.trim()));
  const weapons = sheet.weapons.filter(found);
  const things = sheet.things.filter(found);
  const used = [
    ...weaponRows(
      sheet,
      weapons.filter(({ inHand }) => inHand),
    ),
    ...thingRows(
      sheet,
      things.filter(({ state }) => state !== "carried"),
    ),
  ];
  const carried = [
    ...weaponRows(
      sheet,
      weapons.filter(({ inHand }) => !inHand),
    ),
    ...thingRows(
      sheet,
      things.filter(({ state }) => state === "carried"),
    ),
  ];
  // Here the list is about having, not about hitting; the numbers are in the row's details.
  const having = (rows: RowWords[]) =>
    rows.map((row) => {
      const weapon = weapons.find((entry) => keyOf(entry) === row.id);
      return weapon ? { ...row, number: undefined, note: weapon.important ? <Star /> : undefined } : row;
    });
  return (
    <>
      {sheet.money && (
        <ul className="sheet-rows sheet-money">
          <SheetRow
            id="money"
            mark="money"
            name="Money"
            target={sheet.money}
            number={sheet.money.amount.toLocaleString("en")}
            note={coinWords(sheet.money.currency)}
          />
        </ul>
      )}
      {all > SEARCH_FROM && (
        <p className="sheet-search">
          <label htmlFor={id} className="sr-only">
            Find among your things
          </label>
          <input
            id={id}
            type="search"
            value={query}
            placeholder={`Find among ${all} things`}
            autoComplete="off"
            onChange={(event) => setQuery(event.target.value)}
          />
        </p>
      )}
      {used.length > 0 && (
        <SheetSection title="Worn and in hand">
          <SheetRows rows={having(used)} />
        </SheetSection>
      )}
      {carried.length > 0 && (
        <SheetSection title="Carried">
          {/* What has just arrived is seen without looking for it. */}
          <SheetRows rows={having(carried).sort((a, b) => Number(marks.has(b.id)) - Number(marks.has(a.id)))} />
        </SheetSection>
      )}
      {!used.length && !carried.length && (
        <p className="sheet-plain" role="status">
          {all ? `Nothing you have is called “${query.trim()}”.` : "You carry nothing but the clothes you stand in."}
        </p>
      )}
    </>
  );
}

function Slots({ level, left, max }: { level: number; left: number; max: number }) {
  const { marks } = useContext(OpenRowContext);
  const fresh = marks.get(`slot:${level}`);
  return (
    <span className="sheet-slots" data-fresh={fresh ? true : undefined}>
      {max <= 9 && (
        <span aria-hidden="true">
          {Array.from({ length: max }, (_, index) => (
            <i key={index} data-left={index < left} />
          ))}
        </span>
      )}
      {left} of {max} left
    </span>
  );
}

export function MagicPage({ magic }: { magic: NonNullable<PlaySheet["magic"]> }) {
  const levels = [...new Set([...magic.spells, ...magic.slots].map(({ level }) => level))].sort((a, b) => a - b);
  return (
    <>
      <p className="sheet-lead">
        Your spells hit with <b>{signed(magic.attackBonus)}</b>. To resist one, somebody has to roll{" "}
        <b>{magic.saveDc}</b> or more.
      </p>
      {levels.map((level) => {
        const slot = magic.slots.find((entry) => entry.level === level);
        const spells = magic.spells.filter((spell) => spell.level === level);
        return (
          <SheetSection
            key={level}
            title={level ? `Level ${level}` : "As often as you like"}
            aside={slot && <Slots {...slot} />}
          >
            {spells.length > 0 ? (
              <SheetRows rows={spellRows(spells)} />
            ) : (
              <p className="sheet-plain">No spell of this level yet. A lower one can be cast with more force.</p>
            )}
          </SheetSection>
        );
      })}
    </>
  );
}

export function StoryPage({ sheet, view }: { sheet: PlaySheet; view: TableView | null }) {
  const intent = useIntent();
  const { who } = sheet;
  const companions = [
    ...(view?.party ?? []).flatMap(({ you, name, companion }) =>
      companion && !you ? [{ name, feeling: companion.feeling, principles: companion.principles }] : [],
    ),
    ...(view?.followers ?? []),
  ];
  const { progress } = who;
  return (
    <>
      {sheet.aims.length > 0 && (
        <SheetSection title="Your aims">
          <ul className="sheet-rows">
            {sheet.aims.map((aim) => (
              <SheetRow key={keyOf(aim)} id={keyOf(aim)} name={aim.title} target={aim}>
                {aim.steps.length > 0 && (
                  <ul className="sheet-steps">
                    {aim.steps.map((step) => (
                      <li key={step.text} data-done={step.done}>
                        <span className="sr-only">{step.done ? "Done: " : "To do: "}</span>
                        {step.text}
                      </li>
                    ))}
                  </ul>
                )}
              </SheetRow>
            ))}
          </ul>
        </SheetSection>
      )}
      {sheet.ties.length > 0 && (
        <SheetSection title="What moves you">
          <div className="sheet-ties">
            <SheetRows
              rows={sheet.ties.map((tie) => ({
                id: keyOf(tie),
                name: TIE_WORDS[tie.kind],
                target: tie,
                line: tie.text,
              }))}
            />
          </div>
        </SheetSection>
      )}
      {companions.length > 0 && (
        <SheetSection title="At your side">
          <SheetRows
            rows={companions.map(({ name, feeling, principles }) => ({
              id: `with:${name}`,
              name,
              target: intent.person(name),
              line: principles[0] ?? sentence(feeling),
              note: principles[0] ? sentence(feeling) : undefined,
            }))}
          />
        </SheetSection>
      )}
      {(sheet.known.length > 0 || Boolean(view?.wanted.length)) && (
        <SheetSection title="What people say of you">
          <ul className="sheet-known">
            {view?.wanted.map((entry) => (
              <li key={entry.around} data-tone="bad">
                Wanted around {entry.around} for {entry.crimes}. The fine is {entry.fine}{" "}
                {coinWords(entry.currency ?? sheet.money?.currency ?? "")}.
              </li>
            ))}
            {sheet.known.map((words) => (
              <li key={words}>{words}</li>
            ))}
          </ul>
        </SheetSection>
      )}
      <SheetSection title="Who you are">
        <dl className="sheet-who">
          <div>
            <dt>People</dt>
            <dd>{who.ancestry}</dd>
          </div>
          <div>
            <dt>Before this</dt>
            <dd>{who.background}</dd>
          </div>
          {who.classes.length > 0 && (
            <div>
              <dt>Calling</dt>
              <dd>{who.classes.map(({ name }) => name).join(", ")}</dd>
            </div>
          )}
          <div>
            <dt>Level</dt>
            <dd>
              {who.level}
              {progress && progress.next > progress.from && (
                <>
                  <span className="sheet-bar" aria-hidden="true">
                    <i
                      style={{
                        width: `${Math.max(0, Math.min(100, ((progress.now - progress.from) / (progress.next - progress.from)) * 100))}%`,
                      }}
                    />
                  </span>
                  <small>
                    {progress.now >= progress.next
                      ? `Ready for level ${who.level + 1}`
                      : `${progress.next - progress.now} experience to level ${who.level + 1}`}
                  </small>
                </>
              )}
            </dd>
          </div>
        </dl>
      </SheetSection>
    </>
  );
}
