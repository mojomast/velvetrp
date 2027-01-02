// Pictures of the character studio for people to look at: whose hero it is, how to start, the ancestry and calling
// cards with their numbers, abilities, the guide's suggestion, the review and the finished hero. Each on a desktop and
// a phone, light and dark, and on a phone also the Sheet and Ask sheets. The compiled server serves the built client on
// an empty data directory with the deterministic fake model provider. Not a test of behaviour:
// character-studio.spec.ts covers that. Needs `npm run build` first.
import { quickAdventureCreateResponseSchema } from "@velvet/contracts";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const OUT = path.join(ROOT, "test-results", "looks");
const PORT = 18799;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const DESKTOP = { name: "desktop", width: 1366, height: 900 } as const;
const PHONE = { name: "phone", width: 390, height: 844 } as const;
type Look = typeof DESKTOP | typeof PHONE;
const LOOKS: ReadonlyArray<Look> = [DESKTOP, PHONE];
const SCHEMES = ["light", "dark"] as const;
const HERO = "Wren Ashdown";

let server: ChildProcess | null = null;
let dataDir = "";
let output = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  for (const built of ["server/dist/index.js", "client/dist/index.html"])
    if (!existsSync(path.join(ROOT, built))) throw new Error(`run \`npm run build\` first (${built} is missing)`);
  mkdirSync(OUT, { recursive: true });
  dataDir = mkdtempSync(path.join(tmpdir(), "velvet-studio-looks-"));
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        !name.startsWith("OPENROUTER_") &&
        !name.startsWith("OPENAI_") &&
        !name.startsWith("FEATURE_RPG_") &&
        !name.startsWith("VELVET_"),
    ),
  );
  server = spawn(process.execPath, ["server/dist/index.js"], {
    cwd: ROOT,
    env: {
      ...inherited,
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      PORT: String(PORT),
      VELVET_DATA_DIR: dataDir,
      VELVET_ENV_FILE: path.join(dataDir, "no-such.env"),
      VELVET_SESSION_SECRET: "a-secret-for-these-pictures-only",
      OPENAI_BASE_URL: "http://127.0.0.1:18788/v1",
      OPENAI_MODEL: "velvet-e2e-model",
      OPENAI_API_KEY: "local-e2e-placeholder",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout?.on("data", (chunk) => (output += chunk.toString("utf8")));
  server.stderr?.on("data", (chunk) => (output += chunk.toString("utf8")));
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`server exited early:\n${output}`);
    try {
      if ((await fetch(`${ORIGIN}/api/health`)).ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`server did not become healthy:\n${output}`);
});

test.afterAll(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server!.once("exit", resolve));
    server.kill("SIGTERM");
    await exited;
  }
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

/**
 * One picture for each size and scheme (or only the sizes given); `ready` runs after each change, gets the size, and
 * waits for what the picture is of. The pointer is moved off the cards so no option shows as looked at.
 */
async function pictures(
  page: Page,
  name: string,
  ready: (look: Look) => Promise<void>,
  looks: ReadonlyArray<Look> = LOOKS,
) {
  for (const look of looks)
    for (const scheme of SCHEMES) {
      await page.setViewportSize({ width: look.width, height: look.height });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await page.mouse.move(1, 1);
      await ready(look);
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(OUT, `studio-${name}-${look.name}-${scheme}.png`) });
    }
  await desktop(page);
}

/** Back to the wide layout in light, where the flow itself is driven. */
async function desktop(page: Page) {
  await page.setViewportSize({ width: DESKTOP.width, height: DESKTOP.height });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
}

const studio = (page: Page) => page.locator(".studio");
const stepHeading = (page: Page, name: string) => studio(page).getByRole("heading", { name, level: 2, exact: true });
const saved = (page: Page) =>
  page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" && /\/character-drafts\/[^/]+$/.test(new URL(response.url()).pathname),
  );
/** The side panel's tab on a wide screen. */
async function sideTab(page: Page, name: "Sheet" | "Guide") {
  const tab = studio(page).getByRole("tablist").getByRole("tab", { name, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}
/** On a phone: opens the Sheet or Ask bottom sheet; its dialog is named Sheet or Guide. */
async function openPhoneSheet(page: Page, which: "Sheet" | "Ask") {
  const dialog = page.getByRole("dialog", { name: which === "Ask" ? "Guide" : "Sheet", exact: true });
  if (!(await dialog.isVisible())) {
    await studio(page)
      .getByRole("navigation", { name: "Steps", exact: true })
      .getByRole("button", { name: which, exact: true })
      .click();
  }
  await expect(dialog).toBeVisible();
  return dialog;
}
async function closePhoneSheet(page: Page) {
  await page.setViewportSize({ width: PHONE.width, height: PHONE.height });
  const dialog = page.locator(".studio-sheet");
  if (await dialog.isVisible()) await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toBeHidden();
  await desktop(page);
}

test("the character studio, for looking at", async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto(`${ORIGIN}/`);
  // A character of the owner's own to make a hero for.
  const persona = await page.request.post(`${ORIGIN}/api/characters`, {
    data: {
      name: HERO,
      age: 27,
      archetype: "A lamplighter who walks the old roads at night",
      boundaries: "Fictional pictures only",
      fictionalConfirmed: true,
    },
  });
  expect(persona.status(), await persona.text()).toBe(201);
  await page.reload();
  await desktop(page);

  // The path an owner takes: start a quick adventure, open Characters, and build a hero from the party roster.
  const created = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname === "/api/rpg/v1/quick-adventures",
  );
  await page.getByRole("button", { name: "Start a quick adventure", exact: true }).click();
  quickAdventureCreateResponseSchema.parse(await (await created).json());
  // The adventure opens on its rooms; the party and its hero maker are under Characters.
  await page
    .getByRole("navigation", { name: "Campaign destinations", exact: true })
    .getByRole("button", { name: "Characters workspace", exact: true })
    .click();
  const build = page.getByRole("button", { name: "Build a character", exact: true });
  await expect(build).toBeVisible({ timeout: 30_000 });
  await build.click();

  // 1. Who: the owner's characters.
  const who = studio(page).getByRole("button", { name: HERO, exact: true });
  await pictures(page, "01-who", async () => {
    await expect(stepHeading(page, "Who are you playing?")).toBeVisible({ timeout: 15_000 });
    await expect(who).toBeVisible();
  });

  // 2. How to start, with the ready-made heroes open.
  await who.click();
  await expect(stepHeading(page, "How do you want to start?")).toBeVisible({ timeout: 15_000 });
  await studio(page)
    .getByRole("button", { name: /^Quick build/ })
    .click();
  await pictures(page, "02-start", async () => {
    await expect(
      studio(page)
        .getByRole("button", { name: /^Use this hero: / })
        .first(),
    ).toBeVisible({
      timeout: 15_000,
    });
  });

  // 3. Ancestry, then the calling: cards with the numbers the game works out for each.
  await studio(page)
    .getByRole("button", { name: /^Build it myself/ })
    .click();
  const ancestry = studio(page).getByRole("radiogroup", { name: "Where does your hero come from?", exact: true });
  await expect(ancestry).toBeVisible();
  let change = saved(page);
  await ancestry.getByRole("radio", { name: "Elf", exact: true }).click();
  await change;
  await studio(page).getByRole("button", { name: "Next: Calling", exact: true }).click();
  const calling = studio(page).getByRole("radiogroup", { name: "What does your hero do?", exact: true });
  await expect(calling).toBeVisible();
  change = saved(page);
  await calling.getByRole("radio", { name: "Fighter", exact: true }).click();
  await change;
  await pictures(page, "04-calling", async () => {
    await expect(calling.getByRole("radio", { name: "Fighter", exact: true })).toBeChecked();
    await expect(calling.locator(".studio-chip").first()).toBeVisible({ timeout: 15_000 });
  });
  // With a calling chosen, every ancestry card shows hit points, armour and speed too.
  await studio(page).getByRole("button", { name: "Back", exact: true }).click();
  await pictures(page, "03-ancestry", async () => {
    await expect(ancestry.getByRole("radio", { name: "Elf", exact: true })).toBeChecked();
    await expect(ancestry.locator(".studio-chip", { hasText: /^Hit points \d+$/ }).first()).toBeVisible({
      timeout: 15_000,
    });
  });

  // 4. Abilities.
  await studio(page).getByRole("button", { name: "Next: Calling", exact: true }).click();
  await studio(page).getByRole("button", { name: "Next: Abilities", exact: true }).click();
  await pictures(page, "05-abilities", async () => {
    await expect(stepHeading(page, "What is your hero good at?")).toBeVisible();
  });

  // 5. The guide, after asking to make the hero tougher: its suggestion, ready to apply.
  await sideTab(page, "Guide");
  const asked = page.waitForResponse(
    (response) => response.request().method() === "POST" && response.url().endsWith("/assistant-messages"),
  );
  await studio(page)
    .getByRole("list", { name: "Questions to try", exact: true })
    .getByRole("button", { name: "Make my hero tougher", exact: true })
    .click();
  expect((await asked).status()).toBe(200);
  const proposal = (scope: Locator) =>
    scope.getByRole("article").filter({ has: page.getByRole("button", { name: "Apply", exact: true }) });
  await pictures(
    page,
    "06-guide",
    async () => {
      await expect(proposal(studio(page).getByRole("log", { name: "Talk with your guide" }))).toBeVisible({
        timeout: 20_000,
      });
    },
    [DESKTOP],
  );
  await pictures(
    page,
    "06-guide-ask",
    async () => {
      const dialog = await openPhoneSheet(page, "Ask");
      await expect(proposal(dialog)).toBeVisible({ timeout: 20_000 });
    },
    [PHONE],
  );
  await closePhoneSheet(page);
  await sideTab(page, "Guide");
  change = saved(page);
  await proposal(studio(page)).getByRole("button", { name: "Apply", exact: true }).click();
  await change;
  await expect(studio(page).getByText("Applied — you can undo it.")).toBeVisible();
  await sideTab(page, "Sheet");

  // 6. The sheet on a phone, in its bottom sheet.
  await pictures(
    page,
    "07-sheet",
    async () => {
      const dialog = await openPhoneSheet(page, "Sheet");
      await expect(dialog.getByRole("region", { name: "Your hero's sheet" })).toBeVisible();
    },
    [PHONE],
  );
  await closePhoneSheet(page);

  // 7. Past and gear, then the review.
  await studio(page).getByRole("button", { name: "Next: Past & gear", exact: true }).click();
  const gear = studio(page).getByRole("radiogroup", { name: "What do you carry?", exact: true });
  await expect(gear).toBeVisible();
  // The one past of this game is chosen by itself; the pack is a press.
  await gear.getByRole("radio", { name: "A ready pack", exact: true }).click();
  await expect(gear.getByRole("radio", { name: "A ready pack", exact: true })).toBeChecked();
  const toReview = studio(page).getByRole("button", { name: "Next: Finish", exact: true });
  await expect(toReview).toBeEnabled({ timeout: 15_000 });
  await toReview.click();
  const finish = studio(page).getByRole("button", { name: "Finish my hero", exact: true });
  await pictures(page, "08-review", async () => {
    await expect(stepHeading(page, "Check and finish")).toBeVisible();
    await expect(finish).toBeVisible();
  });

  // 8. The finished hero.
  await expect(finish).toBeEnabled({ timeout: 15_000 });
  await finish.click();
  const done = studio(page).getByRole("heading", { name: `${HERO} is ready to play.`, exact: true });
  await pictures(page, "09-finished", async () => {
    await expect(done).toBeVisible({ timeout: 20_000 });
  });
});
