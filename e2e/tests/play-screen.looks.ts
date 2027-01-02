// Pictures of the play screen for people to look at: the owner's first visit, inviting a friend, the friend joining
// and choosing a hero, and the story after a first turn. Each on a desktop and a phone, light and dark. The compiled
// server serves the built client on an empty data directory with the deterministic fake model provider.
import { quickAdventureCreateResponseSchema } from "@velvet/contracts";
import { expect, test, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const OUT = path.join(ROOT, "test-results", "looks");
const PORT = 18798;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const LOOKS = [
  { name: "desktop", width: 1366, height: 900 },
  { name: "phone", width: 390, height: 844 },
] as const;
const SCHEMES = ["light", "dark"] as const;

let server: ChildProcess | null = null;
let dataDir = "";
let output = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  for (const built of ["server/dist/index.js", "client/dist/index.html"])
    if (!existsSync(path.join(ROOT, built))) throw new Error(`run \`npm run build\` first (${built} is missing)`);
  mkdirSync(OUT, { recursive: true });
  dataDir = mkdtempSync(path.join(tmpdir(), "velvet-looks-"));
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
      // Lets a second person sign in with an invite.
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

/** One picture for each size and scheme; `ready` runs after each change and waits for what the picture is of. */
async function pictures(page: Page, name: string, ready: () => Promise<void>) {
  for (const look of LOOKS)
    for (const scheme of SCHEMES) {
      await page.setViewportSize({ width: look.width, height: look.height });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await ready();
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(OUT, `${name}-${look.name}-${scheme}.png`) });
    }
}

test("the play screen, for looking at", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const table = page.locator("[data-adventure-table]");
  await page.goto(`${ORIGIN}/`);
  const created = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname === "/api/rpg/v1/quick-adventures",
  );
  await page.getByRole("button", { name: "Start a quick adventure", exact: true }).click();
  const adventure = quickAdventureCreateResponseSchema.parse(await (await created).json());
  await page.getByRole("button", { name: "Enter adventure", exact: true }).click();
  await expect(table.getByRole("heading", { name: adventure.campaignName, level: 1 })).toBeVisible();

  // 1. The owner's first visit: the welcome and the first moves.
  const welcome = table.locator(".welcome-card");
  await pictures(page, "01-first-visit", async () => {
    await expect(welcome).toBeVisible({ timeout: 15_000 });
  });

  // 2. Inviting a friend, from Table tools.
  await page.setViewportSize({ width: 1366, height: 900 });
  await table.getByRole("button", { name: "Table tools", exact: true }).click();
  const menu = table.getByRole("dialog", { name: "Table tools", exact: true });
  await menu.getByRole("button", { name: "Invite a player", exact: true }).click();
  const invite = menu.getByRole("region", { name: "Invite a player" });
  await expect(invite.getByRole("button", { name: /copy/i })).toBeVisible({ timeout: 15_000 });
  await pictures(page, "02-invite", async () => {
    await expect(invite).toBeVisible();
  });
  await page.keyboard.press("Escape");

  // 3. The friend opens a link, gives a name and chooses a hero.
  const room = `${ORIGIN}/api/rpg/v1/campaigns/${adventure.campaignId}/rooms/${adventure.sessionId}`;
  const { expectedRevision } = (await (await page.request.get(`${room}/play-bootstrap`)).json()) as {
    expectedRevision: number;
  };
  const made = await page.request.post(`${ORIGIN}/api/rpg/v1/campaigns/${adventure.campaignId}/invites`, {
    data: { role: "player", expectedRevision, idempotencyKey: "looks-invite" },
  });
  expect(made.status(), await made.text()).toBe(200);
  const { token } = (await made.json()) as { token: string };
  const friend = await (await browser.newContext()).newPage();
  await friend.goto(`${ORIGIN}/#/join/${adventure.campaignId}/${adventure.sessionId}/${token}`);
  const name = friend.getByLabel("What should the others call you?");
  await pictures(friend, "03-join", async () => {
    await expect(name).toBeVisible();
  });
  await name.fill("Sam");
  await friend.getByRole("button", { name: "Join the game" }).click();
  await pictures(friend, "04-choose-a-hero", async () => {
    await expect(friend.getByRole("heading", { name: "Choose your hero" })).toBeVisible({ timeout: 20_000 });
  });
  await friend.close();

  // 4. The owner plays a first move, and the story answers.
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
  await welcome.getByRole("group", { name: "Ways to start" }).getByRole("button").first().click();
  await table.getByRole("button", { name: "Send action", exact: true }).click();
  const input = table.getByRole("textbox", { name: "What do you do?", exact: true });
  await expect(input).toBeEnabled({ timeout: 45_000 });
  await expect(page.getByRole("log", { name: "Adventure history" }).locator(".story-turn")).not.toHaveCount(0);
  await pictures(page, "05-after-a-turn", async () => {
    await expect(input).toBeVisible();
  });
});
