import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, expect, it } from "vitest";

// jsdom applies no stylesheet, so this reads the phone rule and tries its selectors on the play screen's own layout.
const here = path.dirname(new URL(import.meta.url).pathname);
const css = readFileSync(path.join(here, "start.css"), "utf8");
const phone = [...css.matchAll(/@media \(max-width: (\d+)px\) \{([\s\S]*?)\n\}/gu)].filter(
  (block) => Number(block[1]) >= 360,
);
const hidden = phone.flatMap((block) =>
  [...block[2]!.matchAll(/([^{}]+)\{\s*display: none;\s*\}/gu)].map((rule) =>
    rule[1]!.replace(/\/\*[\s\S]*?\*\//gu, "").trim(),
  ),
);

afterEach(() => {
  document.body.innerHTML = "";
});

/** What stands above the input: the welcome or the slim ideas, and the composer with its ways to begin. */
function layout({ welcome = false, ideas = false, row = true }) {
  document.body.innerHTML = `
    <div class="table-action">
      ${welcome ? '<section class="welcome-card"><div class="first-moves"><button>Look around</button></div></section>' : ""}
      <div class="table-action-status"><p>Your turn</p></div>
      ${ideas ? '<div class="first-moves" data-compact="true"><button>Look around</button></div>' : ""}
      <form class="table-composer">${row ? '<div class="intent-row"><button>Talk</button></div>' : ""}</form>
    </div>`;
}
/** The rows of suggestions a phone shows under that rule. */
const rowsShown = () =>
  [...document.querySelectorAll(".first-moves, .intent-row")].filter(
    (element) => !hidden.some((selector) => element.matches(selector)),
  ).length;

it("keeps a phone of 360 pixels to one row of suggestions at a time", () => {
  expect(hidden).toHaveLength(2);

  layout({ ideas: true });
  expect(rowsShown()).toBe(1);
  expect(document.querySelector(".intent-row")!.matches(hidden.join(", "))).toBe(false);

  layout({ welcome: true });
  expect(rowsShown()).toBe(1);

  // Put away, the ways to begin leave the slim ideas alone.
  layout({ ideas: true, row: false });
  expect(rowsShown()).toBe(1);
  layout({});
  expect(rowsShown()).toBe(1);
});
