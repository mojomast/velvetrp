import { expect, test, type Page } from "@playwright/test";

/** The sentence builder in a real browser. What an editable element does is the browser's affair, so jsdom proves little. */
test.use({ permissions: ["clipboard-read", "clipboard-write"] });

const input = (page: Page) => page.getByRole("textbox", { name: "What do you do?" });
const beside = (page: Page) => page.getByRole("complementary", { name: "Beside the story" });
/** The sentence with its pieces in brackets. */
const sentence = (page: Page) =>
  input(page).evaluate((root) =>
    [...root.childNodes]
      .map((node) => (node instanceof HTMLElement && node.dataset.piece ? `[${node.textContent}]` : node.textContent))
      .join(""),
  );
const reads = (page: Page, words: string | RegExp) =>
  typeof words === "string"
    ? expect.poll(() => sentence(page)).toBe(words)
    : expect.poll(() => sentence(page)).toMatch(words);
const sent = async (page: Page) => JSON.parse((await page.getByTestId("sent").textContent()) || "null");

let errors: string[] = [];
async function open(page: Page, query = "") {
  errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`/intent-fixture.html?${query}`);
  await expect(input(page)).toBeVisible();
}
test.afterEach(() => expect(errors).toEqual([]));

/** "I nod at [Rennick Voss] slowly" with the caret at the end. */
async function writeWithPiece(page: Page) {
  await input(page).click();
  await page.keyboard.type("I nod at @ren");
  await page.keyboard.press("Enter");
  await page.keyboard.type("slowly");
  await reads(page, "I nod at [Rennick Voss] slowly");
}

test("a piece is moved over, deleted and brought back like a letter", async ({ page }) => {
  await open(page);
  await writeWithPiece(page);
  for (let step = 0; step < 7; step += 1) await page.keyboard.press("ArrowLeft");
  await expect(page.locator("form [role=status]")).toContainText("Rennick Voss, person, press Backspace to remove");
  await page.keyboard.type("!");
  await reads(page, "I nod at [Rennick Voss]! slowly");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await reads(page, "I nod at  slowly");
  await page.keyboard.press("Control+z");
  await reads(page, "I nod at [Rennick Voss] slowly");
  await page.keyboard.press("Control+Shift+z");
  await reads(page, "I nod at  slowly");
  await page.keyboard.press("Control+z");
  // One press goes over the whole piece.
  await page.keyboard.press("Home");
  for (let step = 0; step < 10; step += 1) await page.keyboard.press("ArrowRight");
  await page.keyboard.type(" once");
  await reads(page, "I nod at [Rennick Voss] once slowly");
  await page.keyboard.press("Home");
  for (let step = 0; step < 9; step += 1) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Delete");
  await reads(page, "I nod at  once slowly");
});

test("undo goes back by words, through typing and pieces, to the empty input", async ({ page }) => {
  await open(page);
  await writeWithPiece(page);
  await page.keyboard.type(" and turn away");
  for (let step = 0; step < 12; step += 1) await page.keyboard.press("Control+z");
  await reads(page, "");
  for (let step = 0; step < 12; step += 1) await page.keyboard.press("Control+y");
  await reads(page, "I nod at [Rennick Voss] slowly and turn away");
});

test("selects, replaces and breaks lines", async ({ page }) => {
  await open(page);
  await writeWithPiece(page);
  await page.keyboard.press("Shift+Home");
  await page.keyboard.type("We wait");
  await reads(page, "We wait");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Then we go");
  await reads(page, "We wait\nThen we go");
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Delete");
  await reads(page, "");
  await expect(input(page)).toHaveAttribute("data-empty", "true");
  await page.keyboard.type("Again");
  await reads(page, "Again");
});

test("copies and pastes plain text, and keeps the piece inside its own sentence", async ({ page }) => {
  await open(page);
  await writeWithPiece(page);
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+c");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("I nod at Rennick Voss slowly");
  await page.keyboard.press("Control+x");
  await reads(page, "");
  await page.keyboard.press("Control+v");
  await reads(page, "I nod at [Rennick Voss] slowly");
  await page.evaluate(async () => {
    const parts = {
      "text/html": new Blob(["<b>bold</b> <img src=x onerror=alert(1)>words"], { type: "text/html" }),
      "text/plain": new Blob([" bold words"], { type: "text/plain" }),
    };
    await navigator.clipboard.write([new ClipboardItem(parts)]);
  });
  await page.keyboard.press("Control+v");
  await reads(page, "I nod at [Rennick Voss] slowly bold words");
  expect(await input(page).locator("b,img").count()).toBe(0);
});

test("leaves foreign keyboards alone while a word is being composed", async ({ page }) => {
  await open(page);
  await writeWithPiece(page);
  const keys = await page.context().newCDPSession(page);
  for (const text of ["k", "か", "かt", "かた"])
    await keys.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  await reads(page, "I nod at [Rennick Voss] slowlyかた");
  await keys.send("Input.insertText", { text: "刀" });
  await reads(page, "I nod at [Rennick Voss] slowly刀");
  await page.keyboard.press("Control+z");
  await reads(page, "I nod at [Rennick Voss] slowly");
});

test("a whole act with the keyboard only: write, choose, step through the gaps, send", async ({ page }) => {
  await open(page);
  await input(page).focus();
  await page.keyboard.type("I say /");
  const list = page.getByRole("listbox", { name: "Choices" });
  await expect(list.getByRole("option").first()).toContainText("Shortsword");
  await page.keyboard.type("and/or 5/6");
  await expect(list).toHaveCount(0);
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Backspace");

  // Into the row under the input and along it with the arrows.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Talk", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("button", { name: "Trick", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(input(page)).toBeFocused();
  await reads(page, /^I (?:try to|move in to) \[trick\] \[Rennick Voss\]$/u);
  await expect(input(page)).toHaveAttribute("aria-activedescendant", /-0$/);
  await page.keyboard.press("ArrowDown");
  await expect(list.getByRole("option", { selected: true })).toContainText("trip");
  await page.keyboard.press("Enter");
  await reads(page, /^I (?:try to|move in to) trip \[Rennick Voss\] $/u);
  await page.keyboard.press("Control+Enter");
  await expect.poll(() => sent(page)).toMatchObject({ references: [{ section: "people", key: "Rennick Voss" }] });
  expect((await sent(page)).words).toMatch(/ trip Rennick Voss$/u);
  await reads(page, "");
});

test("Tab goes from gap to gap and then on, and typing fills a gap with the player's own words", async ({ page }) => {
  await open(page);
  await beside(page).getByRole("button", { name: "Shortsword" }).focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: /Shortsword/ });
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(beside(page).getByRole("button", { name: "Shortsword" })).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.type("d");
  await page.keyboard.press("Enter");
  await reads(page, /^I (?:use|bring up) my \[Shortsword\] to \[trick\] \[Rennick Voss\]$/u);
  await expect(input(page)).toBeFocused();
  await page.keyboard.type("pin");
  await reads(page, /to pin \[Rennick Voss\]$/u);
  await page.keyboard.press("Tab");
  await expect(input(page)).not.toBeFocused();
});

test("a press anywhere writes a beginning, joins what is there, and the next press fills the gap", async ({ page }) => {
  await open(page);
  await input(page).click();
  await page.keyboard.type("I step up to the rope");
  await beside(page).getByRole("button", { name: "Healing potion" }).click();
  await page.getByRole("menuitem", { name: "Give it away" }).click();
  await reads(page, /^I step up to the rope and (?:give|hand over) .*\[Healing potion\].*$/u);
  await expect(beside(page).getByRole("button", { name: "Carters at the rope" })).toHaveAttribute("data-fits", "true");
  await beside(page).getByRole("button", { name: "Carters at the rope" }).click();
  await reads(page, /^I step up to the rope and .*\[Carters at the rope\]/u);
  await expect(page.getByRole("menu")).toHaveCount(0);

  await page.keyboard.press("Control+a");
  await page.keyboard.press("Backspace");
  await page.getByRole("button", { name: "Rennick Voss", exact: true }).first().click();
  await page.getByRole("menuitem", { name: "Talk to them" }).click();
  await page.keyboard.type("Stay down");
  await reads(page, /\[Rennick Voss\]: "Stay down"$/u);
});

test("the row aims a spell, and one that reaches nobody loses its aim", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Magic", exact: true }).click();
  await reads(page, "I cast [a spell or gift] at [someone]");
  await page.keyboard.type("shi");
  await page.keyboard.press("Enter");
  await reads(page, /^I cast \[Shield\]/u);
  await expect.poll(() => sentence(page)).not.toContain("someone");
  await expect(page.locator(".known-line")).toContainText("1 of 2 level 1 slots left");
});

test("the words go on behind the last gap, wherever it stood", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Use a thing" }).click();
  await page.keyboard.type("heal");
  await page.keyboard.press("Enter");
  await page.keyboard.type("before he looks");
  await reads(page, /^I (?:use my \[Healing potion\]|take out my \[Healing potion\] and use it) before he looks$/u);
});

test("drops a thing where the pointer is, and moves a piece inside the sentence", async ({ page }) => {
  await open(page);
  await input(page).click();
  await page.keyboard.type("I hold it high");
  await beside(page)
    .getByRole("button", { name: "Shortsword" })
    .dragTo(input(page), { targetPosition: { x: 12, y: 20 } });
  await reads(page, /\[Shortsword\]/u);
  const before = await sentence(page);
  expect(
    before
      .replace(/ ?\[Shortsword\] ?/u, " ")
      .replace(/\s+/gu, " ")
      .trim(),
  ).toBe("I hold it high");
  await input(page)
    .locator("[data-piece]")
    .dragTo(input(page), { targetPosition: { x: 300, y: 20 } });
  await reads(page, /high\s*\[Shortsword\]$/u);
});

test("a gap or a lost thing is said before anything is sent", async ({ page }) => {
  await open(page);
  await beside(page).getByRole("button", { name: "Shortsword" }).click();
  await page.getByRole("menuitem", { name: /Attack someone/ }).click();
  await expect(page.locator(".known-line")).toHaveText("Shortsword +6 against Rennick Voss, reaches 5 feet.");
  await page.getByRole("button", { name: "Lose the weapons" }).click();
  await expect(page.locator(".known-line")).toContainText("Shortsword is no longer with you.");
  await page.getByRole("button", { name: "Take it out" }).click();
  await expect.poll(() => sentence(page)).not.toContain("Shortsword");

  await page.getByRole("button", { name: "Use a thing" }).click();
  await page.getByRole("button", { name: "Send action" }).click();
  expect(await sent(page)).toBeNull();
  await expect(page.getByRole("alert")).toContainText("Say who or what first");
  await page.getByRole("button", { name: "Leave this gap out" }).click();
  await expect.poll(() => sentence(page)).not.toContain("something");
});

test("a draft keeps its pieces through a reload, and an old one still loads", async ({ page }) => {
  await open(page);
  await writeWithPiece(page);
  await page.reload();
  await reads(page, "I nod at [Rennick Voss] slowly");
  await page.evaluate(() => {
    const scope = JSON.stringify(["fixture", "fixture", "wren"]);
    sessionStorage.clear();
    sessionStorage.setItem(
      `velvet.action-draft.v1:${scope}`,
      JSON.stringify({
        declaration: "I raise my shortsword",
        context: [
          { reference: { section: "inventory", key: "item:sword" }, label: "Shortsword", value: "in hand" },
          { reference: { section: "inventory", key: "item:potion" }, label: "Healing potion", value: "one" },
        ],
      }),
    );
  });
  await page.reload();
  await reads(page, "I raise my [Shortsword] [Healing potion] ");
});

test("offers the last act again in a fight", async ({ page }) => {
  await open(page, "fight");
  await expect(page.getByRole("toolbar").getByRole("button").first()).toHaveText("Attack");
  await page.getByRole("button", { name: "Attack", exact: true }).click();
  const first = await sentence(page);
  await page.getByRole("button", { name: "Send action" }).click();
  await page.getByRole("button", { name: /^Again/ }).click();
  await reads(page, first);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });

  test("everything is one tap after another, without raising the keyboard", async ({ page }) => {
    await open(page, "fight");
    await page.getByRole("button", { name: "Attack", exact: true }).tap();
    await expect(input(page)).not.toBeFocused();
    await input(page).locator('[data-kind="person"]').tap();
    await page.getByRole("option", { name: /Carters/ }).tap();
    await reads(page, /\[Carters at the rope\]/u);
    await page.getByRole("button", { name: "Use a thing" }).tap();
    await expect(page.getByRole("option").first()).toBeInViewport();
    await page.getByRole("option", { name: /Healing potion/ }).tap();
    await reads(page, /\[Healing potion\]/u);
    await page.getByRole("button", { name: "Send action" }).tap();
    expect((await sent(page)).references).toHaveLength(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    for (const button of await page.locator("form button:visible").all())
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  });

  test("typing by touch works like any text box", async ({ page }) => {
    await open(page);
    await input(page).tap();
    await expect(input(page)).toBeFocused();
    await page.keyboard.type("I give @or");
    await page.getByRole("option", { name: /Orra/ }).tap();
    await expect(input(page)).toBeFocused();
    await page.keyboard.type("a hand.");
    await reads(page, "I give [Orra Staple] a hand.");
  });
});
