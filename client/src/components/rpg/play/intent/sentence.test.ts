import { MAX_SHEET_REFERENCES, personReference } from "@velvet/contracts";
import { describe, expect, it } from "vitest";
import {
  entriesOf,
  insertSpaced,
  insertStart,
  joinSentences,
  pieceSentence,
  plainSentence,
  readSentence,
  removePieceAt,
  spliceSentence,
  withEntries,
  wordsOf,
  type FilledPiece,
  type Sentence,
} from "./sentence";
import { ALL_STARTS, renderStart, startFor } from "./sentenceStarts";
import { kindOfReference } from "./pickables";

const person = (name: string): FilledPiece => ({
  kind: "person",
  name,
  entry: { reference: personReference(name), label: name, value: "a person here" },
});
const at = (start: number, end = start) => ({ start, end });
const written = (sentence: Sentence, start: Sentence, from = sentence.text.length) =>
  wordsOf(insertStart(sentence, at(from), start).sentence);
const swing = joinSentences("I swing my axe at ", pieceSentence(person("Voss")));

describe("a sentence with pieces", () => {
  it("is sent as plain words with each reference once and no more than the server takes", () => {
    const sentence = joinSentences(pieceSentence(person("Voss")), " and ", pieceSentence(person("Voss")));
    expect(wordsOf(sentence)).toBe("Voss and Voss");
    expect(entriesOf(sentence)).toHaveLength(1);
    const crowd = joinSentences(...Array.from({ length: 30 }, (_, index) => pieceSentence(person(`P${index}`))));
    expect(entriesOf(crowd)).toHaveLength(MAX_SHEET_REFERENCES);
    expect(entriesOf(crowd)[0]!.label).toBe("P0");
  });

  it("keeps each piece with its place when the words around it change", () => {
    const two = joinSentences("a ", pieceSentence(person("One")), " b ", pieceSentence(person("Two")));
    expect(wordsOf(spliceSentence(two, at(0, 3), ""))).toBe(" b Two");
    expect(wordsOf(spliceSentence(two, at(3, 6), pieceSentence(person("Three"))))).toBe("a OneThreeTwo");
    expect(wordsOf(removePieceAt(two, 2).sentence)).toBe("a b Two");
  });

  it("spaces a piece as a word", () => {
    const put = (words: string, position = words.length) =>
      wordsOf(insertSpaced(plainSentence(words), at(position), pieceSentence(person("Voss"))).sentence);
    expect(put("")).toBe("Voss ");
    expect(put("I nod at")).toBe("I nod at Voss ");
    expect(put('I say "', 7)).toBe('I say "Voss ');
    expect(put("I nod at , once", 9)).toBe("I nod at Voss, once");
    expect(put("I nod once", 6)).toBe("I nod Voss once");
  });

  it("joins a beginning to what is there without changing it", () => {
    expect(written(plainSentence(""), swing)).toBe("I swing my axe at Voss");
    expect(written(plainSentence("I step up"), swing)).toBe("I step up and swing my axe at Voss");
    expect(written(plainSentence("I step up, "), swing)).toBe("I step up, then swing my axe at Voss");
    expect(written(plainSentence("I step up and"), swing)).toBe("I step up and swing my axe at Voss");
    expect(written(plainSentence("I step up."), swing)).toBe("I step up. I swing my axe at Voss");
    expect(written(plainSentence('I say "Enough"'), swing)).toBe('I say "Enough" I swing my axe at Voss');
    expect(written(plainSentence("Quickly , before he runs"), swing, 8)).toBe(
      "Quickly and swing my axe at Voss, before he runs",
    );
  });

  it("reads an old draft, and refuses what is no draft", () => {
    const sword = { reference: { section: "inventory" as const, key: "item:1" }, label: "Sword", value: "in hand" };
    const old = withEntries(plainSentence("I raise my sword"), [sword, person("Voss").entry!], kindOfReference);
    expect(wordsOf(old)).toBe("I raise my Sword Voss ");
    expect(old.pieces.map(({ kind }) => kind)).toEqual(["thing", "person"]);
    expect(readSentence(JSON.parse(JSON.stringify(old)))).toEqual(old);
    expect(readSentence({ text: "\uFFFC", pieces: [] })).toBeNull();
    expect(readSentence({ text: "\uFFFC", pieces: [{ kind: "person", name: "Voss", entry: { key: 1 } }] })).toBeNull();
  });
});

describe("beginnings", () => {
  it("are whole sentences, each with a place to go on", () => {
    for (const template of ALL_STARTS) {
      expect(template).toMatch(/^(?:I|With) /u);
      const { sentence, caret } = renderStart(template, {});
      expect(caret).toBeLessThanOrEqual(sentence.text.length);
      expect(wordsOf(sentence)).not.toMatch(/[{}|]|undefined/u);
    }
  });

  it("take turns", () => {
    const said = Array.from({ length: 4 }, () => wordsOf(startFor(person("Voss"), "talk")!.sentence));
    expect(new Set(said).size).toBe(3);
    expect(said[3]).toBe(said[0]);
  });
});
