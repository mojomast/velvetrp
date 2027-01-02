import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as words from "./studioWords";
import { entry } from "./studioFixture.testing";

const here = path.dirname(new URL(import.meta.url).pathname);
const content = path.resolve(here, "../../../../../../server/src/content/srdStarter");
const read = (file: string) => readFileSync(path.join(content, file), "utf8");

/** Every race, subrace and class id of the SRD starter book, read from its source. */
function srdIds() {
  const races = new Set(read("races.ts").match(/srd-5\.1:race:[a-z-]+/g));
  for (const [, id] of read("additionalAncestries.ts").matchAll(/composite\(\s*"[^"]+",\s*"([a-z-]+)"/g))
    races.add(`srd-5.1:race:${id}`);
  const classes = new Set<string>();
  for (const file of readdirSync(path.join(content, "classes"))) {
    const source = read(`classes/${file}`);
    for (const [, slug] of source.matchAll(/_SLUG = "([a-z]+)"|classRef\(refs, "([a-z]+)"\)/g))
      if (slug) classes.add(`srd-5.1:class:${slug}`);
    for (const [, slug] of source.matchAll(/classRef\(refs, "([a-z]+)"\)/g)) classes.add(`srd-5.1:class:${slug}`);
  }
  for (const id of read("references.ts").match(/srd-5\.1:class:[a-z-]+/g) ?? []) classes.add(id);
  const backgrounds = new Set(read("backgrounds.ts").match(/srd-5\.1:background:[a-z-]+/g));
  return { races: [...races], classes: [...classes], backgrounds: [...backgrounds] };
}

/** Every string the studio can say, with sample values for the ones that take some. */
function everything(): string[] {
  const out: string[] = [];
  const walk = (value: unknown) => {
    if (typeof value === "string") out.push(value);
    else if (typeof value === "function") {
      const sample = (value as (...args: unknown[]) => unknown)(
        { raceName: "Dwarf", className: "Cleric" },
        "2 hours ago",
      );
      if (typeof sample === "string") out.push(sample);
    } else if (value && typeof value === "object") Object.values(value).forEach(walk);
  };
  for (const [name, value] of Object.entries(words)) {
    if (
      [
        "agoWords",
        "chipsFor",
        "changeWords",
        "optionWords",
        "abilityName",
        "abilityUse",
        "issueWords",
        "spellLine",
      ].includes(name)
    )
      continue;
    walk(value);
  }
  out.push(...[1, 0, -3].map((left) => words.ABILITY_WORDS.pointsLeft(left)));
  out.push(words.SHELL_WORDS.progress(3, 8, "Ancestry"), words.REVIEW_WORDS.finished("Wren"));
  out.push(...words.chipsFor(entry(12, { constitution: 15 }), { constitution: 13 }).map((chip) => chip.text));
  out.push(words.changeWords("Dwarf", entry(12), entry(10)));
  return out;
}

describe("studioWords", () => {
  it("has a plain line and a 'good if you like' for every race, subrace, class and past of the SRD book", () => {
    const { races, classes, backgrounds } = srdIds();
    expect(races).toHaveLength(13);
    expect(classes).toHaveLength(12);
    for (const id of [...races, ...classes, ...backgrounds]) {
      const option = words.OPTION_WORDS[id];
      expect(option, id).toBeDefined();
      // One sentence, with no rules numbers in it.
      expect(option!.line, id).toMatch(/^[A-Z][^.!?]*\.$/u);
      expect(option!.line, id).not.toMatch(/\d/);
      expect(option!.goodIf.length, id).toBeGreaterThan(3);
      expect(option!.goodIf, id).not.toMatch(/\d|\.$/);
    }
  });

  it("uses no system words, and never a bare HP or DC", () => {
    const lines = everything();
    expect(lines.length).toBeGreaterThan(120);
    for (const line of lines) {
      expect(line).not.toMatch(
        /\b(authoritative|revision|server|commit|receipt|actor|persona|draft|definition|metadata|catalog|bounded|SRD|payload|idempotent)\b/iu,
      );
      expect(line).not.toMatch(/\b(HP|DC|AC)\b/u);
      expect(line).not.toMatch(/!/u);
    }
  });

  it("labels every number it shows", () => {
    expect(words.chipsFor(entry(12, { constitution: 15, wisdom: 10 }), { constitution: 13, wisdom: 10 })).toEqual([
      { id: "hp", text: "Hit points 12" },
      { id: "armour", text: "Armour 10" },
      { id: "speed", text: "Speed 30 ft" },
      { id: "bonus-constitution", text: "Constitution +2" },
    ]);
    expect(words.chipsFor({ ...entry(12), valid: false }, {})).toEqual([]);
    expect(words.changeWords("Elf", entry(9), entry(10))).toBe("Elf: Hit points 9, down 1. Armour 10. Speed 30.");
    expect(words.changeWords("Elf", { ...entry(9), valid: false })).toBe("Elf: not possible with your other choices.");
  });

  it("says how long ago, and sends each problem to its step", () => {
    const now = Date.parse("2027-01-02T12:00:00.000Z");
    expect(words.agoWords("2027-01-02T12:00:00.000Z", now)).toBe("just now");
    expect(words.agoWords("2027-01-02T11:55:00.000Z", now)).toBe("5 minutes ago");
    expect(words.agoWords("2027-01-02T10:00:00.000Z", now)).toBe("2 hours ago");
    expect(words.agoWords("2027-01-01T10:00:00.000Z", now)).toBe("yesterday");
    expect(words.issueWords("missing-class").step).toBe("calling");
    expect(words.issueWords("missing-prepared-spells").step).toBe("spells");
    expect(words.issueWords("something-new").line).toBe("Something still needs a look.");
    expect(words.abilityName("constitution")).toBe("Constitution");
    expect(words.abilityName("resolve")).toBe("Resolve");
    expect(words.abilityUse("resolve")).not.toBe("");
  });
});
