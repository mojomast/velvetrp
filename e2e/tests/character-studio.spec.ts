// The character studio, as an owner uses it: make a new character, choose an ancestry and a calling, change the
// ancestry and undo it, ask the guide to make the hero tougher and apply its suggestion, see the sheet move, and
// finish. The hero is then checked through the API.
import { expect, test, type Page, type Response } from "@playwright/test";
import {
  characterDraftHttpFinalizationResultSchema,
  characterDraftHttpMutationResultSchema,
  characterDraftHttpViewSchema,
  characterDraftListHttpResponseSchema,
  SRD_5_1_STARTER_IDENTITY,
} from "../../packages/contracts/src/index.js";

const runId = `studio-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const HERO = `Tamsin ${runId.slice(-6)}`;

const studio = (page: Page) => page.locator(".studio");
const stepHeading = (page: Page, name: string) => studio(page).getByRole("heading", { name, level: 2, exact: true });
const draftPath = /\/api\/rpg\/v1\/campaigns\/[^/]+\/character-drafts\/[^/]+$/;
/** The next save of the open draft. */
const saved = (page: Page) =>
  page.waitForResponse(
    (response) => response.request().method() === "PATCH" && draftPath.test(new URL(response.url()).pathname),
  );
async function expectSaved(response: Promise<Response>) {
  const done = await response;
  expect(done.status(), await done.text()).toBe(200);
  return characterDraftHttpMutationResultSchema.parse(await done.json()).draft;
}
/** Hit points as the sheet beside the steps shows them. */
const hitPoints = (page: Page) =>
  studio(page)
    .getByRole("complementary", { name: "Sheet", exact: true })
    .getByRole("region", { name: "Your hero's sheet" })
    .locator('[data-stat="hp"] .sheet-preview__value');
async function readHitPoints(page: Page): Promise<number> {
  await expect(hitPoints(page)).toHaveText(/^\d+$/, { timeout: 15_000 });
  return Number(await hitPoints(page).textContent());
}
async function sideTab(page: Page, name: "Sheet" | "Guide") {
  const tab = studio(page).getByRole("tablist").getByRole("tab", { name, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

test("an owner makes a hero in the studio with the guide's help", async ({ page, request }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
  const failedSaves: string[] = [];
  page.on("response", (response) => {
    if (response.url().includes("/character-drafts") && response.status() >= 400)
      failedSaves.push(`${response.request().method()} ${new URL(response.url()).pathname} ${response.status()}`);
  });

  // A campaign with the SRD starter rules, opened from the library.
  const name = `${runId} Lanterns`;
  const made = await request.post("/api/rpg/v1/campaigns", { data: { name } });
  expect(made.status(), await made.text()).toBe(201);
  const campaignId = ((await made.json()) as { campaign: { id: string } }).campaign.id;
  const setup = await request.put(`/api/rpg/v1/campaigns/${campaignId}/mechanics-starter-setup`, {
    data: { starterId: SRD_5_1_STARTER_IDENTITY.starterId },
  });
  expect(setup.status(), await setup.text()).toBe(200);
  await page.goto("/");
  await page.getByRole("button", { name: `Open campaign ${name}`, exact: true }).click();
  await page.getByRole("button", { name: "Build a character", exact: true }).click();
  await expect(stepHeading(page, "Who are you playing?")).toBeVisible({ timeout: 15_000 });

  // 1. Who: a new character, made right here. Picking it starts the hero.
  await studio(page).getByRole("button", { name: "Make a new character", exact: true }).click();
  await page.getByRole("textbox", { name: "Persona name", exact: true }).fill(HERO);
  await page.getByRole("spinbutton", { name: "Age (18+)", exact: true }).fill("31");
  await page.getByRole("textbox", { name: "Adventurer concept", exact: true }).fill("A ferry pilot who reads storms");
  await page.getByRole("textbox", { name: "Adventuring goal", exact: true }).fill("Bring the last ferry home");
  await page.getByRole("textbox", { name: "Boundaries and hard limits", exact: true }).fill("No body horror");
  await page
    .getByRole("checkbox", {
      name: "This character is fictional, 18 or older, and not based on a real person.",
      exact: true,
    })
    .check();
  const started = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `/api/rpg/v1/campaigns/${campaignId}/character-drafts`,
  );
  await page.getByRole("button", { name: "Create persona once", exact: true }).click();
  const startResponse = await started;
  expect(startResponse.status(), await startResponse.text()).toBe(201);
  const draftId = characterDraftHttpMutationResultSchema.parse(await startResponse.json()).draft.id;
  await expect(stepHeading(page, "How do you want to start?")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".studio-title__who")).toContainText(HERO);

  // 2. Build it myself: an ancestry, then a change of mind, undone.
  await studio(page)
    .getByRole("button", { name: /^Build it myself/ })
    .click();
  const ancestry = studio(page).getByRole("radiogroup", { name: "Where does your hero come from?", exact: true });
  const elf = ancestry.getByRole("radio", { name: "Elf", exact: true });
  const human = ancestry.getByRole("radio", { name: "Human", exact: true });
  let change = saved(page);
  await elf.click();
  await expectSaved(change);
  await expect(elf).toBeChecked();
  const undo = studio(page).getByRole("button", { name: "Undo", exact: true });
  // The first pick of a field has nothing to go back to.
  await expect(undo).toBeDisabled();
  change = saved(page);
  await human.click();
  await expectSaved(change);
  await expect(human).toBeChecked();
  await expect(undo).toBeEnabled();
  change = saved(page);
  await undo.click();
  const undone = await expectSaved(change);
  expect(undone.selections.race?.definitionId).toBe("srd-5.1:race:elf");
  await expect(elf).toBeChecked();
  await expect(human).not.toBeChecked();

  // 3. A calling, so the sheet has numbers.
  await studio(page).getByRole("button", { name: "Next: Calling", exact: true }).click();
  const calling = studio(page).getByRole("radiogroup", { name: "What does your hero do?", exact: true });
  change = saved(page);
  await calling.getByRole("radio", { name: "Fighter", exact: true }).click();
  await expectSaved(change);
  await page.mouse.move(1, 1);
  await sideTab(page, "Sheet");
  const before = await readHitPoints(page);

  // 4. Ask the guide to make the hero tougher, and apply what it suggests.
  await sideTab(page, "Guide");
  const asked = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname ===
        `/api/rpg/v1/campaigns/${campaignId}/character-drafts/${draftId}/assistant-messages`,
  );
  await studio(page).getByRole("textbox", { name: "Ask your guide", exact: true }).fill("Make me tougher");
  await studio(page).getByRole("button", { name: "Send", exact: true }).click();
  const answer = await asked;
  expect(answer.status(), await answer.text()).toBe(200);
  const card = studio(page)
    .getByRole("log", { name: "Talk with your guide" })
    .getByRole("article")
    .filter({ has: page.getByRole("button", { name: "Apply", exact: true }) })
    .first();
  await expect(card).toBeVisible({ timeout: 20_000 });
  change = saved(page);
  await card.getByRole("button", { name: "Apply", exact: true }).click();
  const applied = await expectSaved(change);
  expect(applied.selections.race?.definitionId).toMatch(/dwarf/);
  await expect(studio(page).getByText("Applied — you can undo it.")).toBeVisible();

  // 5. The sheet moved: a dwarf's Constitution means more hit points.
  await sideTab(page, "Sheet");
  await expect.poll(() => readHitPoints(page), { timeout: 15_000 }).toBeGreaterThan(before);
  const after = await readHitPoints(page);
  await expect(page.locator(".sheet-preview__who")).toContainText(/Dwarf/);

  // 6. Past and gear, the review, and Finish.
  await studio(page).getByRole("button", { name: "Next: Abilities", exact: true }).click();
  await studio(page).getByRole("button", { name: "Next: Past & gear", exact: true }).click();
  const gear = studio(page).getByRole("radiogroup", { name: "What do you carry?", exact: true });
  await gear.getByRole("radio", { name: "A ready pack", exact: true }).click();
  await expect(gear.getByRole("radio", { name: "A ready pack", exact: true })).toBeChecked();
  await expect
    .poll(
      async () => {
        const read = await request.get(`/api/rpg/v1/campaigns/${campaignId}/character-drafts/${draftId}`);
        if (read.status() !== 200) return false;
        return characterDraftHttpViewSchema.parse(await read.json()).completion.complete;
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  await studio(page).getByRole("button", { name: "Next: Finish", exact: true }).click();
  await expect(stepHeading(page, "Check and finish")).toBeVisible();
  await expect(studio(page).getByText("Your hero is ready.")).toBeVisible({ timeout: 15_000 });
  const finalized = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `/api/rpg/v1/campaigns/${campaignId}/character-drafts/${draftId}/finalize`,
  );
  const finish = studio(page).getByRole("button", { name: "Finish my hero", exact: true });
  await expect(finish).toBeEnabled();
  await finish.click();
  const finalResponse = await finalized;
  expect(finalResponse.status(), await finalResponse.text()).toBe(201);
  const result = characterDraftHttpFinalizationResultSchema.parse(await finalResponse.json());
  expect(result.receipt.derived.maxHp).toBe(after);
  await expect(studio(page).getByRole("heading", { name: `${HERO} is ready to play.`, exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await expect(studio(page).getByRole("button", { name: "Go to the table", exact: true })).toBeVisible();

  // 7. The hero exists: its workspace opens, and no unfinished draft is left for it.
  const workspace = await request.get(
    `/api/rpg/v1/campaigns/${campaignId}/characters/${result.character.id}/workspace`,
  );
  expect(workspace.status(), await workspace.text()).toBe(200);
  const list = await request.get(`/api/rpg/v1/campaigns/${campaignId}/character-drafts`);
  expect(list.status(), await list.text()).toBe(200);
  const { drafts } = characterDraftListHttpResponseSchema.parse(await list.json());
  expect(drafts.map((draft) => draft.id)).not.toContain(draftId);

  expect(failedSaves).toEqual([]);
  expect(errors).toEqual([]);
});
