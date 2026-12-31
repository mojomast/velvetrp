// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const files = readdirSync(src, { recursive: true, encoding: "utf8" }).map((file) => file.replaceAll(path.sep, "/"));

/** Pictures with paints of their own: the scene, the sky of the strip above the story, map tiles and dice. */
const PAINTERS = [
  "components/rpg/play/scene/",
  "components/rpg/play/sceneStrip.css",
  "components/rpg/play/dice/",
  "components/rpg/map/render/",
  "dev/",
];
const read = (file: string) =>
  readFileSync(path.join(src, file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "))
    .replace(/url\([^)]*\)/g, "url()");

const NAMES =
  "white|black|red|green|blue|yellow|orange|purple|gray|grey|silver|gold|brown|pink|navy|teal|maroon|olive|cyan|magenta|beige|ivory|crimson|tomato";
const VALUE = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\((?!from var\()/i;
const NAMED = new RegExp(`(?<![\\w-])(?:${NAMES})(?![\\w-])`, "i");

/** Fixed colours in the declarations of a stylesheet, as "line: text". Selectors such as `#fff-list` do not count. */
export function fixedColoursInCss(css: string): string[] {
  let declaration = false;
  return css.split("\n").flatMap((line, index) => {
    const start = /^\s*[\w-]+\s*:(?!:)/.test(line) && !/[{,]\s*$/.test(line.replace(/\([^)]*$/, ""));
    if (start || /^\s*[\w-]+:\s*$/.test(line)) declaration = true;
    const value = declaration ? line.replace(/^\s*[\w-]+\s*:/, "").replace(/--[\w-]+/g, "") : "";
    if (/[;}]\s*$/.test(line)) declaration = false;
    return VALUE.test(value) || NAMED.test(value) ? [`${index + 1}: ${line.trim()}`] : [];
  });
}
/** Fixed colours in strings of a component: inline styles and SVG paint. */
const fixedColoursInCode = (code: string): string[] =>
  code
    .split("\n")
    .flatMap((line, index) =>
      /["'`]#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})["'`]|["'`][^"'`]*\b(?:rgba?|hsla?|oklch)\((?!from var\()/i.test(
        line,
      )
        ? [`${index + 1}: ${line.trim()}`]
        : [],
    );

const tokens = read("theme/tokens.css");
const known = new Set([...tokens.matchAll(/^\s*(--[\w-]+)\s*:/gm)].map(([, name]) => name));
known.add("--scene-tint");

describe("colours have a value in theme/tokens.css only", () => {
  const painted = (file: string) => PAINTERS.some((painter) => file.startsWith(painter));

  it("finds a fixed colour", () => {
    expect(fixedColoursInCss("a {\n  color: #fff;\n}")).toHaveLength(1);
    expect(fixedColoursInCss("a {\n  background: rgb(0 0 0 / 50%);\n}")).toHaveLength(1);
    expect(fixedColoursInCss("a {\n  border: 1px solid white;\n}")).toHaveLength(1);
    expect(fixedColoursInCss("a {\n  box-shadow:\n    0 0 1px #000,\n    0 0 2px var(--shadow);\n}")).toHaveLength(1);
    expect(fixedColoursInCss("#add:hover {\n  color: var(--gold);\n}")).toEqual([]);
    expect(fixedColoursInCode('const paint = { color: "#ff0000" };')).toHaveLength(1);
  });

  it("holds in every stylesheet", () => {
    const found = files
      .filter((file) => file.endsWith(".css") && file !== "theme/tokens.css" && !painted(file))
      .flatMap((file) => fixedColoursInCss(read(file)).map((line) => `${file}:${line}`));
    expect(found).toEqual([]);
  });

  it("holds in every component", () => {
    const found = files
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && !painted(file))
      .flatMap((file) => fixedColoursInCode(read(file)).map((line) => `${file}:${line}`));
    expect(found).toEqual([]);
  });

  it("asks the theme by the names it has", () => {
    // High contrast is data-contrast="more" beside data-theme="light" or "dark"; it was once a theme of its own.
    const found = files.filter(
      (file) =>
        /\.(?:css|tsx?)$/.test(file) &&
        !/\.test\.tsx?$/.test(file) &&
        /data-theme="?(?:contrast|system)|dataset\.theme === "(?:contrast|system)"/.test(read(file)),
    );
    expect(found).toEqual([]);
  });

  it("gives high contrast a value for every word, line and sign", () => {
    const contrast = tokens.slice(tokens.indexOf('[data-contrast="more"]'));
    for (const name of [...known].filter((token) =>
      /^--(?:text|muted|line|accent|good|bad|warn|info|focus|hero-\d)$/.test(token!),
    ))
      expect(contrast).toMatch(new RegExp(`^\\s*${name}: light-dark\\(`, "m"));
  });
});
