import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "vite";

const file = (path: string) => fileURLToPath(new URL(`./src/${path}`, import.meta.url));
const NAME = "virtual:replay-page";
const ENTRY = file("components/rpg/play/ending/page/page.ts");
const STYLES = [file("theme/tokens.css"), file("components/rpg/play/ending/page/page.css")];

/**
 * The saved replay is one file that works from disk, so its script, the scene painter included, has to be a piece of
 * text that the app can write into it. This bundles it on its own and hands it over as that text.
 */
export function replayPagePlugin(): Plugin {
  return {
    name: "velvet-replay-page",
    resolveId: (id) => (id === NAME ? `\0${NAME}` : null),
    async load(id) {
      if (id !== `\0${NAME}`) return null;
      const result = await build({
        configFile: false,
        logLevel: "warn",
        build: {
          write: false,
          minify: "esbuild",
          target: "es2022",
          lib: { entry: ENTRY, formats: ["iife"], name: "replay" },
        },
      });
      const outputs = (Array.isArray(result) ? result : [result]).flatMap((one) => ("output" in one ? one.output : []));
      const script = outputs.flatMap((one) => (one.type === "chunk" ? [one.code] : [])).join("\n");
      for (const path of [ENTRY, ...STYLES]) this.addWatchFile(path);
      const style = STYLES.map((path) => readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//gu, ""))
        .join("\n")
        .replace(/\s*\n\s*/gu, "\n");
      return `export const script = ${JSON.stringify(script)};\nexport const style = ${JSON.stringify(style)};`;
    },
  };
}
