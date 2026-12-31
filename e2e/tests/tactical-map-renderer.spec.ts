import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";

// Software WebGL2 for headless Chromium. Set here, not in the config, so that other specs run unchanged.
test.use({
  launchOptions: {
    args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
  },
});

const DESKTOP = { width: 1440, height: 1000 };
const LAPTOP = { width: 1280, height: 720 };
const MOBILE = { width: 390, height: 844 };

/** The painted scene above the map is a canvas too, so the map is always asked for by name. */
const MAP = "canvas.tactical-map-canvas";
const canvasOf = (page: Page) => page.locator(MAP);
/** The scene is painted beside the page after load; what is timed should not share the machine with it. */
const scenePainted = (page: Page) => expect(page.locator('.scene-picture[data-ready="false"]')).toHaveCount(0);

async function open(page: Page, query: string, renderer: "pixi" | "canvas2d" = "pixi") {
  await page.goto(`/map-fixture.html?${query}${renderer === "canvas2d" ? "&renderer=2d" : ""}`);
  await expect(canvasOf(page)).toHaveAttribute("data-renderer", renderer);
}

/** Total Pixi draws on the current canvas, exposed by the development build only. */
const frames = (page: Page) => canvasOf(page).evaluate((canvas) => Number(canvas.dataset.frameCount ?? 0));

/** Waits until no draw has happened for half a second, and returns the count. */
async function settled(page: Page): Promise<number> {
  let last = -1;
  await expect
    .poll(
      async () => {
        const previous = last;
        last = await frames(page);
        return last > 0 && last === previous;
      },
      { intervals: [500], timeout: 15_000 },
    )
    .toBe(true);
  return last;
}

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

/**
 * Puts the canvas on whole pixels, without its outline, corners or shadow. The panel places it at a fraction of a
 * pixel, so screenshots would otherwise be resampled and could not be compared exactly.
 */
async function pinCanvas(page: Page) {
  await page.addStyleTag({
    content:
      ".tactical-map-panel canvas.tactical-map-canvas { position: fixed; left: 780px; top: 0; width: 640px; height: 360px;" +
      " z-index: 10; outline: none; border-radius: 0; box-shadow: none; }",
  });
  await expect.poll(() => canvasOf(page).evaluate((canvas: HTMLCanvasElement) => canvas.width)).toBe(640);
}

/**
 * The colours inside each map cell of a zoom 100%, pan 0,0 view, from what is actually on screen. The outermost pixel
 * ring is left out: both renderers centre a present cell's 1px grid line on its edge, so half of it is antialiased
 * onto an absent neighbour.
 */
async function cellColours(page: Page, cells: readonly (readonly [number, number])[]): Promise<string[][]> {
  const png = (await canvasOf(page).screenshot()).toString("base64");
  return page.evaluate(
    async ({ png, cells }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const copy = document.createElement("canvas");
      copy.width = image.width;
      copy.height = image.height;
      const context = copy.getContext("2d")!;
      context.drawImage(image, 0, 0);
      return cells.map(([x, y]) => {
        const { data } = context.getImageData(x! * 40 + 1, y! * 40 + 1, 38, 38);
        const colours = new Set<string>();
        for (let i = 0; i < data.length; i += 4)
          colours.add(
            `#${[data[i]!, data[i + 1]!, data[i + 2]!].map((c) => c.toString(16).padStart(2, "0")).join("")}`,
          );
        return [...colours];
      });
    },
    { png, cells },
  );
}

async function tabOrder(page: Page, stops: number): Promise<string[]> {
  const order: string[] = [];
  for (let i = 0; i < stops; i += 1) {
    await page.keyboard.press("Tab");
    order.push(
      await page.evaluate(() => {
        const element = document.activeElement!;
        const name = element.getAttribute("aria-label") ?? element.textContent ?? "";
        return `${element.tagName} ${name.trim()}`;
      }),
    );
  }
  return order;
}

test.describe("tactical map renderer", () => {
  test.use({ viewport: DESKTOP });

  test("R-MAP-02 E1 draws with Pixi on the only canvas, without console errors", async ({ page }) => {
    const errors = watchErrors(page);
    await open(page, "scene=combat");
    await settled(page);
    await expect(page.locator(MAP)).toHaveCount(1);
    expect(errors).toEqual([]);
  });

  test("R-MAP-04 starts at 100% and one Zoom in gives 125%", async ({ page }) => {
    await open(page, "scene=idle");
    const camera = page.getByLabel("Map camera", { exact: true });
    await expect(camera).toContainText("Zoom: 100%. Pan: 0, 0 pixels.");
    await page.getByRole("button", { name: "Zoom in", exact: true }).click();
    await expect(camera).toContainText("Zoom: 125%.");
  });

  test("R-MAP-10 E2 an idle map and an identical refresh draw nothing", async ({ page }) => {
    await open(page, "scene=idle");
    const before = await settled(page);
    await page.waitForTimeout(2_000);
    expect(await frames(page)).toBe(before);
    await page.getByRole("button", { name: "Refresh tactical map", exact: true }).click();
    await page.waitForTimeout(500);
    expect(await frames(page)).toBe(before);
  });

  test("R-MAP-10 a pan draws", async ({ page }) => {
    await open(page, "scene=idle");
    const before = await settled(page);
    const box = (await canvasOf(page).boundingBox())!;
    await page.mouse.move(box.x + 100, box.y + 100);
    await page.mouse.down();
    await page.mouse.move(box.x + 160, box.y + 130, { steps: 3 });
    await page.mouse.up();
    await expect(page.getByLabel("Map camera", { exact: true })).toContainText("Pan: 60, 30 pixels.");
    expect(await settled(page)).toBeGreaterThan(before);
  });

  test("R-MAP-09 a confirmed move animates and then stops", async ({ page }) => {
    await open(page, "scene=move");
    const before = await settled(page);
    await page.getByRole("button", { name: "Confirm move", exact: true }).click();
    const after = await settled(page);
    // More than the single draw of a jump, then quiet.
    expect(after - before).toBeGreaterThan(3);
    await page.waitForTimeout(1_000);
    expect(await frames(page)).toBe(after);
  });

  test("R-MAP-09 reduced motion goes straight to the end of the move", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page, "scene=move");
    // The canvas is taller than the map pane here, so only a pinned one can be compared exactly.
    await pinCanvas(page);
    const before = await settled(page);
    await page.getByRole("button", { name: "Confirm move", exact: true }).click();
    await expect.poll(() => frames(page)).toBe(before + 1);
    const first = await canvasOf(page).screenshot();
    await page.waitForTimeout(1_200);
    expect(await frames(page)).toBe(before + 1);
    expect((await canvasOf(page).screenshot()).equals(first)).toBe(true);
  });

  test("R-MAP-03 E2 a context restored in time stays on Pixi and redraws the same picture", async ({ page }) => {
    await open(page, "scene=terrains");
    await pinCanvas(page);
    const before = await settled(page);
    const picture = await canvasOf(page).screenshot();
    const canvas = (await canvasOf(page).elementHandle())!;
    const context = await page.evaluateHandle(() =>
      document
        .querySelector<HTMLCanvasElement>("canvas.tactical-map-canvas")!
        .getContext("webgl2")!
        .getExtension("WEBGL_lose_context")!,
    );
    await context.evaluate((extension) => extension.loseContext());
    await page.waitForTimeout(500);
    await context.evaluate((extension) => extension.restoreContext());
    await expect.poll(() => frames(page)).toBeGreaterThan(before);
    // Past the deadline, to show that the fallback was called off.
    await page.waitForTimeout(3_500);
    await expect(canvasOf(page)).toHaveAttribute("data-renderer", "pixi");
    expect(await canvas.evaluate((element) => element.isConnected)).toBe(true);
    expect((await canvasOf(page).screenshot()).equals(picture)).toBe(true);
  });

  test("R-MAP-03 E2 a context not restored falls back to 2D on one new canvas", async ({ page }) => {
    await open(page, "scene=terrains");
    await settled(page);
    await page.getByRole("button", { name: "Zoom in", exact: true }).click();
    const canvas = (await canvasOf(page).elementHandle())!;
    await page.evaluate(() =>
      document
        .querySelector<HTMLCanvasElement>("canvas.tactical-map-canvas")!
        .getContext("webgl2")!
        .getExtension("WEBGL_lose_context")!
        .loseContext(),
    );
    await expect(canvasOf(page)).toHaveAttribute("data-renderer", "canvas2d", { timeout: 10_000 });
    await expect(page.locator(MAP)).toHaveCount(1);
    expect(await canvas.evaluate((element) => element.isConnected)).toBe(false);
    await expect(page.getByLabel("Map camera", { exact: true })).toContainText("Zoom: 125%.");
  });

  test("R-MAP-03 a blocked lazy chunk leaves a working 2D map", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    let blocked = 0;
    await page.route(/\/render\/pixi\/index\.ts/, (route) => {
      blocked += 1;
      return route.abort();
    });
    // Not through open(): WebGL2 is available here, and only the chunk is missing.
    await page.goto("/map-fixture.html?scene=terrains&theme=light");
    await expect(canvasOf(page)).toHaveAttribute("data-renderer", "canvas2d");
    expect(blocked).toBeGreaterThan(0);
    await expect(page.locator(MAP)).toHaveCount(1);
    await pinCanvas(page);
    const [floor] = await cellColours(page, [[0, 0]]);
    expect(floor).toContain("#b4a58e");
    await page.getByRole("button", { name: "Zoom in", exact: true }).click();
    await expect(page.getByLabel("Map camera", { exact: true })).toContainText("Zoom: 125%.");
    expect(errors).toEqual([]);
  });

  for (const viewport of [DESKTOP, LAPTOP, MOBILE]) {
    test(`R-MAP-11 canvas size and no horizontal overflow at ${viewport.width}px`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await open(page, "scene=path");
      await settled(page);
      const size = await canvasOf(page).evaluate((canvas: HTMLCanvasElement) => ({
        width: canvas.clientWidth,
        height: canvas.clientHeight,
        parent: canvas.parentElement!.clientWidth,
        backingWidth: canvas.width,
        backingHeight: canvas.height,
        document: document.documentElement.scrollWidth,
        viewport: document.documentElement.clientWidth,
      }));
      const [min, share, max] = viewport.width <= 720 ? [280, 0.52, 520] : [360, 0.62, 760];
      const height = Math.min(max, Math.max(min, viewport.height * share));
      expect(Math.abs(size.height - height)).toBeLessThanOrEqual(1);
      expect(size.width).toBe(size.parent);
      expect(size.backingWidth).toBe(size.width);
      expect(size.backingHeight).toBe(size.height);
      expect(size.document).toBeLessThanOrEqual(size.viewport);
    });
  }

  test.describe("at device pixel ratio 3", () => {
    test.use({ deviceScaleFactor: 3 });
    test("R-MAP-11 E1 Pixi clamps the backing ratio to 2", async ({ page }) => {
      await open(page, "scene=idle");
      await settled(page);
      const size = await canvasOf(page).evaluate((canvas: HTMLCanvasElement) => [
        canvas.width,
        canvas.clientWidth,
        canvas.height,
        canvas.clientHeight,
      ]);
      expect(size[0]).toBe(size[1]! * 2);
      expect(size[2]).toBe(size[3]! * 2);
    });
  });

  test("R-MAP-11 E2 hidden then shown keeps the same canvas and size, and draws once", async ({ page }) => {
    await open(page, "scene=idle");
    await pinCanvas(page);
    const before = await settled(page);
    const canvas = (await canvasOf(page).elementHandle())!;
    const size = () => canvas.evaluate((element: HTMLCanvasElement) => [element.width, element.height]);
    const shown = await size();
    const picture = await canvasOf(page).screenshot();
    await page.locator("main").evaluate((main: HTMLElement) => (main.hidden = true));
    await page.waitForTimeout(500);
    expect(await frames(page)).toBe(before);
    expect(await size()).toEqual(shown);
    await page.locator("main").evaluate((main: HTMLElement) => (main.hidden = false));
    await expect.poll(() => frames(page)).toBe(before + 1);
    expect(await canvas.evaluate((element) => element === document.querySelector("canvas.tactical-map-canvas"))).toBe(
      true,
    );
    expect(await size()).toEqual(shown);
    expect((await canvasOf(page).screenshot()).equals(picture)).toBe(true);
  });

  test("R-MAP-12 E2 tab order is unchanged and the same for both renderers", async ({ page }) => {
    const expected = [
      "BUTTON Zoom in",
      "BUTTON Zoom out",
      "BUTTON Fit map",
      "BUTTON Center controlled token",
      "DIV Tactical map controls",
      "SUMMARY Camera controls and movement help",
      "SUMMARY Map legend",
      "SUMMARY Accessible cells and tokens",
      "SUMMARY Movement allowance and map revisions",
      "BUTTON Refresh tactical map",
    ];
    for (const renderer of ["pixi", "canvas2d"] as const) {
      await open(page, "scene=idle", renderer);
      expect(await tabOrder(page, expected.length), renderer).toEqual(expected);
    }
  });

  for (const [renderer, theme, background] of [
    ["pixi", "light", "#11151a"],
    ["pixi", "dark", "#11151a"],
    ["pixi", "contrast", "#000000"],
    // The fallback keeps the original look. On a dark page the stylesheet turns the whole canvas down.
    ["canvas2d", "light", "#11151a"],
    ["canvas2d", "contrast", "#11151a"],
  ] as const) {
    test(`R-MAP-01 absent cells are exactly the background (${renderer}, ${theme})`, async ({ page }) => {
      await open(page, `scene=terrains&theme=${theme}`, renderer);
      await pinCanvas(page);
      if (renderer === "pixi") await settled(page);
      // A hole among visible cells beside the glowing token, then cells next to explored ones and in the open.
      const absent = [
        [3, 4],
        [7, 5],
        [5, 6],
        [6, 7],
      ] as const;
      const [present, ...colours] = await cellColours(page, [[0, 0], ...absent]);
      expect(present).not.toEqual([background]);
      expect(colours).toEqual(absent.map(() => [background]));
    });
  }
});

const confirmBar = (page: Page) => page.locator(".tactical-map-confirm");
const confirmButton = (page: Page) => page.getByRole("button", { name: "Confirm move", exact: true });

/** Previews a move as a player does: bring the destination (cell 4, 4) into view, then click it. */
async function previewMove(page: Page) {
  await canvasOf(page).evaluate((canvas) => canvas.scrollIntoView({ block: "center" }));
  const box = (await canvasOf(page).boundingBox())!;
  await page.mouse.click(box.x + 4 * 40 + 20, box.y + 4 * 40 + 20);
  await expect(confirmBar(page)).toBeAttached();
}

/** WCAG contrast between a button's text and its own background, plus that background. */
const paint = (button: Locator) =>
  button.evaluate((element) => {
    const style = getComputedStyle(element);
    const luminance = (colour: string) => {
      const [r, g, b] = colour
        .match(/[\d.]+/g)!
        .slice(0, 3)
        .map((value) => {
          const c = Number(value) / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const [dark, light] = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => a - b);
    return { background: style.backgroundColor, contrast: (light! + 0.05) / (dark! + 0.05) };
  });

test.describe("tactical map in the Adventure Table", () => {
  for (const viewport of [DESKTOP, LAPTOP, MOBILE]) {
    test.describe(`${viewport.width}px`, () => {
      test.use({ viewport });

      test(`R-MAP-12 Confirm is in view after a preview without scrolling (${viewport.width}px)`, async ({ page }) => {
        await open(page, "scene=preview");
        await previewMove(page);
        await expect(confirmButton(page)).toBeInViewport({ ratio: 1 });
      });

      test(`R-MAP-11 the Confirm bar is compact and every map row can be scrolled above it (${viewport.width}px)`, async ({
        page,
      }) => {
        await open(page, "scene=preview");
        await previewMove(page);
        const height = (await confirmBar(page).boundingBox())!.height;
        // A phone's bar wraps, and into how many lines depends on the font, so it gets a share of the screen instead.
        expect(height).toBeLessThanOrEqual(viewport === MOBILE ? viewport.height / 8 : 60);
        // The last row is the hardest one: ask the browser to bring the end of the map into view.
        await canvasOf(page).evaluate((canvas) => canvas.scrollIntoView({ block: "end" }));
        const map = (await canvasOf(page).boundingBox())!;
        expect((await confirmBar(page).boundingBox())!.y).toBeGreaterThanOrEqual(map.y + map.height - 1);
      });

      test(`R-MAP-12 the open cell table causes no horizontal overflow (${viewport.width}px)`, async ({ page }) => {
        await open(page, "scene=preview");
        await page.getByText("Accessible cells and tokens", { exact: true }).click();
        const widths = await page.evaluate(() =>
          [document.documentElement, document.querySelector("#table-map")!].map(
            (element) => element.scrollWidth - element.clientWidth,
          ),
        );
        expect(widths).toEqual([0, 0]);
      });
    });
  }

  test.describe("themes", () => {
    test.use({ viewport: DESKTOP });
    for (const [theme, scheme] of [
      ["light", "dark"],
      ["dark", "dark"],
      ["system", "light"],
      ["system", "dark"],
      ["contrast", "dark"],
    ] as const) {
      test(`R-MAP-12 Confirm is clearly primary (${theme}, ${scheme} system)`, async ({ page }) => {
        await page.emulateMedia({ colorScheme: scheme });
        await open(page, `scene=preview&theme=${theme}`);
        await previewMove(page);
        const confirm = confirmButton(page);
        const cancel = await paint(page.getByRole("button", { name: "Cancel preview", exact: true }));
        const rest = await paint(confirm);
        expect(rest.background).not.toBe(cancel.background);
        expect(rest.contrast).toBeGreaterThanOrEqual(4.5);
        await confirm.hover();
        const hover = await paint(confirm);
        expect(hover.background).not.toBe(cancel.background);
        expect(hover.contrast).toBeGreaterThanOrEqual(4.5);
        await page.mouse.move(0, 0);
        // Reached by keyboard, so that :focus-visible applies.
        await page.getByRole("button", { name: "Cancel preview", exact: true }).focus();
        await page.keyboard.press("Shift+Tab");
        await expect(confirm).toBeFocused();
        const focus = await paint(confirm);
        expect(focus.background).not.toBe(cancel.background);
        expect(focus.contrast).toBeGreaterThanOrEqual(4.5);
      });
    }
  });

  for (const renderer of ["pixi", "canvas2d"] as const) {
    test(`R-MAP-01 the first frame after being hidden shows nothing withheld meanwhile (${renderer})`, async ({
      page,
    }) => {
      await page.setViewportSize(DESKTOP);
      await open(page, "scene=conceal", renderer);
      await pinCanvas(page);
      if (renderer === "pixi") await settled(page);
      // The token, then visible door, water and rubble.
      const cells = [
        [1, 4],
        [4, 0],
        [6, 0],
        [0, 2],
      ] as const;
      const old = await cellColours(page, cells);
      const pane = page.locator("#table-map");
      await pane.evaluate((element: HTMLElement) => (element.hidden = true));
      await page.waitForTimeout(500);
      await page.getByText("Withhold map data").evaluate((button: HTMLElement) => button.click());
      await page.waitForTimeout(300);
      // Hold back animation frames, so that the screenshot is what gets painted before any scheduled redraw.
      await page.evaluate(() => {
        const held: FrameRequestCallback[] = [];
        const request = window.requestAnimationFrame.bind(window);
        window.requestAnimationFrame = (callback) => held.push(callback);
        (window as unknown as { __release: () => void }).__release = () => {
          window.requestAnimationFrame = request;
          held.splice(0).forEach((callback) => request(callback));
        };
      });
      await pane.evaluate((element: HTMLElement) => (element.hidden = false));
      await page.waitForTimeout(300);
      const first = await cellColours(page, cells);
      await page.evaluate(() => (window as unknown as { __release: () => void }).__release());
      await page.waitForTimeout(500);
      const current = await cellColours(page, cells);
      cells.forEach((cell, index) => {
        // Colours that only the old picture had. A cleared canvas is acceptable; any of these is a leak.
        const withheld = new Set(old[index]!.filter((colour) => !current[index]!.includes(colour)));
        expect(withheld.size, `${cell} changes`).toBeGreaterThan(0);
        expect(
          first[index]!.filter((colour) => withheld.has(colour)).length,
          `old colours still painted at ${cell}`,
        ).toBe(0);
      });
    });
  }
});

/** The part of the screen that shows the map pane, and how far each scroller is scrolled. */
const mapPane = (page: Page) =>
  page.evaluate(() => {
    const pane = document.querySelector("#table-map")!;
    const scrolls = getComputedStyle(pane).overflowY !== "visible";
    const { top, bottom } = pane.getBoundingClientRect();
    return {
      top: scrolls ? Math.max(0, top) : 0,
      bottom: scrolls ? Math.min(innerHeight, bottom) : innerHeight,
      scrolled: [pane.scrollTop, window.scrollY],
    };
  });

/** Scrolls whichever element scrolls the map at this size, and returns how far it went. */
const scrollMap = (page: Page, distance: number) =>
  page.evaluate((distance) => {
    const pane = document.querySelector("#table-map")!;
    const scroller = getComputedStyle(pane).overflowY !== "visible" ? pane : document.scrollingElement!;
    const before = scroller.scrollTop;
    scroller.scrollTop += distance;
    return scroller.scrollTop - before;
  }, distance);

/** Centres of the 8x8 combat map's cells that a pointer can reach now, at zoom 100%, pan 0,0. */
const pressableCells = (page: Page) =>
  page.evaluate(() => {
    const canvas = document.querySelector("canvas.tactical-map-canvas")!;
    const { left, top } = canvas.getBoundingClientRect();
    return Array.from({ length: 64 }, (_, index) => ({ x: index % 8, y: Math.floor(index / 8) }))
      .map((cell) => ({ ...cell, clientX: left + cell.x * 40 + 20, clientY: top + cell.y * 40 + 20 }))
      .filter(({ clientX, clientY }) => document.elementFromPoint(clientX, clientY) === canvas);
  });

test.describe("pressing a partly scrolled map", () => {
  for (const [viewport, touch] of [
    [DESKTOP, false],
    [LAPTOP, false],
    [MOBILE, false],
    [MOBILE, true],
  ] as const) {
    const name = `${viewport.width}px${touch ? ", touch" : ""}`;
    test.describe(name, () => {
      test.use({ viewport, hasTouch: touch, isMobile: touch });

      for (const cut of ["top", "bottom"] as const) {
        test(`R-MAP-04 selects exactly the pressed cell with the map's ${cut} out of view (${name})`, async ({
          page,
        }) => {
          await open(page, "scene=combat");
          /** Unfocused and partly out of view, as when a player has just scrolled to the map. */
          const arrange = async () => {
            await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
            const pane = await mapPane(page);
            const map = (await canvasOf(page).boundingBox())!;
            await scrollMap(page, cut === "top" ? map.y + 130 - pane.top : map.y + 130 - pane.bottom);
            const [now, area] = [(await canvasOf(page).boundingBox())!, await mapPane(page)];
            if (cut === "top") expect(now.y).toBeLessThan(area.top);
            else expect(now.y + now.height).toBeGreaterThan(area.bottom);
            return pressableCells(page);
          };
          const count = (await arrange()).length;
          expect(count).toBeGreaterThan(8);
          for (const share of [0, 0.35, 0.65, 0.99]) {
            const cell = (await arrange())[Math.floor(count * share)]!;
            if (touch) await page.touchscreen.tap(cell.clientX, cell.clientY);
            else await page.mouse.click(cell.clientX, cell.clientY);
            await expect(page.getByLabel("Selected cell details", { exact: true })).toContainText(
              `Cell ${cell.x + 1}, ${cell.y + 1}:`,
            );
          }
        });
      }
    });
  }
});

test.describe("a new preview and the Confirm bar", () => {
  /** The destination, cell (4, 4), on screen. The map is only ever panned vertically here. */
  const destination = async (page: Page) => {
    const map = (await canvasOf(page).boundingBox())!;
    const camera = await page.getByLabel("Map camera", { exact: true }).textContent();
    const pan = Number(/Pan: 0, (-?\d+)/.exec(camera!)![1]);
    return { left: map.x + 160, top: map.y + pan + 160, bottom: map.y + pan + 200 };
  };
  /** Moves the destination's top edge to a height on screen: by scrolling, then by panning if the page is at its end. */
  const placeDestination = async (page: Page, top: number) => {
    const distance = Math.round((await destination(page)).top - top);
    const rest = distance - Math.round(await scrollMap(page, distance));
    if (Math.abs(rest) >= 4) {
      const map = (await canvasOf(page).boundingBox())!;
      const [x, y] = [map.x + 300, Math.max(map.y, (await mapPane(page)).top) + 60];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y - rest);
      await page.mouse.up();
    }
    expect(Math.abs((await destination(page)).top - top)).toBeLessThan(4);
  };
  const clickDestination = async (page: Page) => {
    const { left, top } = await destination(page);
    await page.mouse.click(left + 20, top + 20);
    await expect(confirmBar(page)).toBeVisible();
  };
  const expectClear = async (page: Page) => {
    const [cell, pane, bar] = [await destination(page), await mapPane(page), (await confirmBar(page).boundingBox())!];
    expect(cell.top).toBeGreaterThanOrEqual(pane.top);
    expect(cell.bottom).toBeLessThanOrEqual(pane.bottom);
    expect(cell.bottom).toBeLessThanOrEqual(bar.y);
  };

  // Letter spacing widens the text whichever fonts are installed.
  const WIDE_FONT =
    ".adventure-table * { font-family: 'DejaVu Sans', Verdana, sans-serif !important; letter-spacing: 0.04em; }";
  const LARGE_TEXT = ".tactical-map-panel .tactical-map-confirm :is(p, button) { font-size: calc(0.85rem * 1.3); }";
  /** The end of the map, the hardest part of it, can be scrolled above the bar without going much further. */
  const expectMapEndClear = async (page: Page) => {
    await canvasOf(page).evaluate((canvas) => canvas.scrollIntoView({ block: "end" }));
    const map = (await canvasOf(page).boundingBox())!;
    const space = (await confirmBar(page).boundingBox())!.y - (map.y + map.height);
    expect(space).toBeGreaterThanOrEqual(-1);
    expect(space).toBeLessThanOrEqual(3);
  };
  for (const viewport of [LAPTOP, MOBILE]) {
    for (const [name, content] of [
      ["a wider font", WIDE_FONT],
      ["130% bar text", LARGE_TEXT],
      ["a wider font and 130% bar text", WIDE_FONT + LARGE_TEXT],
    ] as const) {
      test(`R-MAP-12 the bar covers neither destination nor focus with ${name} (${viewport.width}px)`, async ({
        page,
      }) => {
        await page.setViewportSize(viewport);
        await open(page, "scene=preview");
        await page.addStyleTag({ content });
        await placeDestination(page, (await mapPane(page)).bottom - 44);
        await clickDestination(page);
        // More than the stylesheet's default for phones, 88px with the gap, could clear.
        if (viewport === MOBILE) expect((await confirmBar(page).boundingBox())!.height).toBeGreaterThan(84);
        await expectClear(page);
        await tabTo(page, page.locator("summary", { hasText: "Accessible cells and tokens" }));
        const summary = (await page.locator("summary:focus").boundingBox())!;
        expect(summary.y + summary.height).toBeLessThanOrEqual((await confirmBar(page).boundingBox())!.y);
        const before = (await mapPane(page)).scrolled;
        await page.keyboard.press("Tab");
        await expect(confirmButton(page)).toBeFocused();
        expect((await mapPane(page)).scrolled).toEqual(before);
        await expectMapEndClear(page);
      });
    }
  }

  test("R-MAP-12 the clearance follows a bar that grows while the preview is open (390px)", async ({ page }) => {
    await page.setViewportSize(MOBILE);
    await open(page, "scene=preview");
    await previewMove(page);
    const height = (await confirmBar(page).boundingBox())!.height;
    // As when a web font arrives late, or the player enlarges the text.
    await page.addStyleTag({ content: WIDE_FONT + LARGE_TEXT });
    await expect.poll(async () => (await confirmBar(page).boundingBox())!.height).toBeGreaterThan(height + 10);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expectMapEndClear(page);
  });

  for (const viewport of [DESKTOP, LAPTOP, MOBILE]) {
    test.describe(`${viewport.width}px`, () => {
      test.use({ viewport });

      test(`R-MAP-04 a destination at the bottom edge is brought clear of the bar (${viewport.width}px)`, async ({
        page,
      }) => {
        await open(page, "scene=preview");
        await placeDestination(page, (await mapPane(page)).bottom - 44);
        const before = (await mapPane(page)).scrolled;
        await clickDestination(page);
        await expectClear(page);
        expect((await mapPane(page)).scrolled).not.toEqual(before);
        await expect(page.getByRole("group", { name: "Tactical map controls", exact: true })).toBeFocused();
        await expect(page.locator(MAP)).toHaveCount(1);
        // Neither a refresh nor a cancel moves the page back to it.
        await scrollMap(page, -30);
        const moved = (await mapPane(page)).scrolled;
        for (const name of ["Refresh tactical map", "Cancel preview"]) {
          await page.getByRole("button", { name, exact: true }).evaluate((button: HTMLButtonElement) => button.click());
          await page.waitForTimeout(200);
          expect((await mapPane(page)).scrolled, name).toEqual(moved);
        }
      });

      test(`R-MAP-04 a destination already clear of the bar scrolls nothing (${viewport.width}px)`, async ({
        page,
      }) => {
        await open(page, "scene=preview");
        await placeDestination(page, (await mapPane(page)).top + 20);
        const before = (await mapPane(page)).scrolled;
        await clickDestination(page);
        await page.waitForTimeout(200);
        expect((await mapPane(page)).scrolled).toEqual(before);
        await expectClear(page);
      });
    });
  }
});

/** Presses Tab until the button has the focus. */
async function tabTo(page: Page, button: Locator) {
  for (let i = 0; i < 12; i += 1) {
    await page.keyboard.press("Tab");
    if (await button.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error("The button is not reachable with Tab.");
}

test.describe("keyboard focus and the Confirm bar", () => {
  const cancelButton = (page: Page) => page.getByRole("button", { name: "Cancel preview", exact: true });
  /** The focused element is on screen, and the bar does not cover it. */
  const focusIsClear = async (page: Page) => {
    const pane = await mapPane(page);
    const bar = (await confirmBar(page).boundingBox())!;
    const focused = await page.evaluate(() => {
      const { top, bottom } = document.activeElement!.getBoundingClientRect();
      return { top, bottom };
    });
    expect(focused.top).toBeGreaterThanOrEqual(pane.top);
    expect(focused.bottom).toBeLessThanOrEqual(Math.min(pane.bottom, bar.y));
  };

  for (const viewport of [DESKTOP, LAPTOP, MOBILE]) {
    test.describe(`${viewport.width}px`, () => {
      test.use({ viewport });

      test(`R-MAP-12 focusing the visible Confirm bar scrolls nothing (${viewport.width}px)`, async ({ page }) => {
        await open(page, "scene=preview");
        await previewMove(page);
        // Straight from the map, as a pointer or screen reader user gets there.
        await expect(confirmButton(page)).toBeInViewport({ ratio: 1 });
        const start = (await mapPane(page)).scrolled;
        await confirmButton(page).focus();
        expect((await mapPane(page)).scrolled, "straight to Confirm").toEqual(start);

        // By Tab from the map: what lies between may need to scroll, but the bar's own buttons may not.
        await page.getByRole("group", { name: "Tactical map controls", exact: true }).focus();
        await tabTo(page, page.locator("summary", { hasText: "Accessible cells and tokens" }));
        await focusIsClear(page);
        await expect(confirmButton(page)).toBeInViewport({ ratio: 1 });
        const before = (await mapPane(page)).scrolled;
        for (const [key, button] of [
          ["Tab", confirmButton(page)],
          ["Tab", cancelButton(page)],
          ["Shift+Tab", confirmButton(page)],
        ] as const) {
          await page.keyboard.press(key);
          await expect(button).toBeFocused();
          expect((await mapPane(page)).scrolled, key).toEqual(before);
        }
        await page.keyboard.press("Shift+Tab");
        await focusIsClear(page);
      });
    });
  }
});

test.describe("a player's own turn in a short window", () => {
  test("R-MAP-12 Confirm is in view after a preview in a very low window (1280x600)", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    await open(page, "scene=preview");
    await previewMove(page);
    await expect(confirmButton(page)).toBeInViewport({ ratio: 1 });
  });

  for (const viewport of [LAPTOP, { width: 1366, height: 768 }, { width: 1280, height: 900 }, DESKTOP]) {
    const name = `${viewport.width}x${viewport.height}`;
    test.describe(name, () => {
      test.use({ viewport });

      test(`R-MAP-11 the combat bar and action list leave a usable map (${name})`, async ({ page }) => {
        await open(page, "scene=preview&turn=own");
        const shown = await page.locator("#table-map").evaluate((pane) => {
          const { top, bottom } = pane.getBoundingClientRect();
          return Math.min(innerHeight, bottom) - top;
        });
        expect(shown, "height of the map pane on screen before any scrolling").toBeGreaterThanOrEqual(300);
        await previewMove(page);
        await expect(confirmButton(page)).toBeInViewport({ ratio: 1 });
        const area = await mapPane(page);
        // Really on top, and not only inside the window: a clipping ancestor or the composer could hide them.
        for (const label of ["Confirm move", "Cancel preview"]) {
          const covered = await page.getByRole("button", { name: label, exact: true }).evaluate((button) => {
            const { left, right, top, bottom } = button.getBoundingClientRect();
            return [top + 2, bottom - 2].some(
              (y) => document.elementFromPoint((left + right) / 2, y)?.closest("button") !== button,
            );
          });
          expect(covered, label).toBe(false);
        }
        const map = (await canvasOf(page).boundingBox())!;
        expect(map.y + 160).toBeGreaterThanOrEqual(area.top);
        expect(map.y + 200).toBeLessThanOrEqual((await confirmBar(page).boundingBox())!.y);
        expect((await pressableCells(page)).filter(({ x, y }) => x === 4 && y === 4)).toHaveLength(1);
      });

      test(`R-MAP-11 one scroller reaches everything around the map (${name})`, async ({ page }) => {
        await open(page, "scene=preview&turn=own");
        const layout = await page.evaluate(() => ({
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          nested: [".table-stage", ".table-notices", ".table-map", ".table-action", ".table-companion"].filter(
            (selector) => {
              const element = document.querySelector(selector)!;
              return element.scrollHeight > element.clientHeight + 1 && getComputedStyle(element).overflowY === "auto";
            },
          ),
        }));
        expect(layout).toEqual({ overflow: 0, nested: [] });
        for (const label of ["End turn", "Open combat", "Send action"]) {
          const button = page.getByRole("button", { name: label, exact: true }).first();
          await button.scrollIntoViewIfNeeded();
          await expect(button).toBeInViewport({ ratio: 1 });
        }
        const text = page.getByRole("textbox", { name: "What do you do?" });
        await text.focus();
        await expect(text).toBeInViewport({ ratio: 1 });
      });
    });
  }
});

interface DrawLog {
  __draws: number[];
}

/** Times every animation-frame callback that drew, from outside the app, so production code carries no hook. */
async function timeDraws(page: Page) {
  await page.addInitScript(() => {
    const log = window as unknown as DrawLog;
    log.__draws = [];
    const request = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) =>
      request((now) => {
        const canvas = document.querySelector<HTMLCanvasElement>("canvas.tactical-map-canvas");
        const before = canvas?.dataset.frameCount;
        const start = performance.now();
        callback(now);
        const elapsed = performance.now() - start;
        if (canvas && canvas.dataset.frameCount !== before) log.__draws.push(elapsed);
      });
  });
}

const percentile = (values: readonly number[], share: number) =>
  [...values].sort((a, b) => a - b)[Math.ceil(values.length * share) - 1]!;
const summary = (values: readonly number[]) =>
  `n=${values.length} median=${percentile(values, 0.5).toFixed(1)} p95=${percentile(values, 0.95).toFixed(1)} ` +
  `max=${Math.max(...values).toFixed(1)} ms`;

function report(testInfo: TestInfo, line: string) {
  testInfo.annotations.push({ type: "timing", description: line });
  console.log(`\n[tactical-map timing] ${line}`);
}

test.describe("tactical map timing, 64x64 cells and 64 tokens", () => {
  test.use({ viewport: DESKTOP });
  test.setTimeout(120_000);

  for (const view of ["zoom 100%", "whole map"]) {
    test(`R-MAP-10 p95 draw over 200 pans is within 16 ms (${view})`, async ({ page }, testInfo) => {
      await timeDraws(page);
      await open(page, "scene=large");
      await scenePainted(page);
      await settled(page);
      if (view === "whole map") {
        await page.getByRole("button", { name: "Fit map", exact: true }).click();
        await settled(page);
      }
      const draws = await page.evaluate(async () => {
        const log = window as unknown as DrawLog;
        const buttons = [...document.querySelectorAll("button")];
        const left = buttons.find((button) => button.textContent === "Pan left")!;
        const right = buttons.find((button) => button.textContent === "Pan right")!;
        const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
        log.__draws = [];
        for (let pan = 0; pan < 200; pan += 1) {
          (pan % 20 < 10 ? left : right).click();
          await nextFrame();
          await nextFrame();
        }
        return log.__draws;
      });
      report(testInfo, `pan draw, ${view}: ${summary(draws)}`);
      expect(draws.length).toBeGreaterThanOrEqual(200);
      expect(percentile(draws, 0.95)).toBeLessThanOrEqual(16);
    });
  }

  test("R-MAP-10 a full frame rebuild is within 150 ms", async ({ page }, testInfo) => {
    await timeDraws(page);
    await open(page, "scene=large");
    await scenePainted(page);
    await settled(page);
    report(
      testInfo,
      `first draw after load: ${(await page.evaluate(() => (window as never as DrawLog).__draws))[0]} ms`,
    );
    const result = await page.evaluate(async () => {
      const log = window as unknown as DrawLog;
      // Served by the dev server. The variables keep TypeScript from resolving the paths itself.
      const [frameUrl, sceneUrl] = ["/src/components/rpg/map/render/frame.ts", "/src/dev/mapFixtureScenes.ts"];
      const { buildMapFrame } = await import(/* @vite-ignore */ frameUrl!);
      const { buildScene } = await import(/* @vite-ignore */ sceneUrl!);
      const { projection } = buildScene("large");
      const change = [...document.querySelectorAll("button")].find((b) => b.textContent === "Change one tile")!;
      const builds: number[] = [];
      const draws: number[] = [];
      const updates: number[] = [];
      for (let run = 0; run < 10; run += 1) {
        let start = performance.now();
        buildMapFrame(projection, "t0");
        builds.push(performance.now() - start);
        log.__draws = [];
        start = performance.now();
        change.click();
        while (log.__draws.length === 0) await new Promise((resolve) => requestAnimationFrame(resolve));
        updates.push(performance.now() - start);
        draws.push(log.__draws[0]!);
      }
      return { builds, draws, updates };
    });
    const rebuilds = result.draws.map((draw, run) => draw + result.builds[run]!);
    report(testInfo, `buildMapFrame: ${summary(result.builds)}`);
    report(testInfo, `rebuild draw: ${summary(result.draws)}`);
    report(testInfo, `rebuild (frame + draw): ${summary(rebuilds)}`);
    // Includes React and the 4096-row text table, which are outside the renderer's budget.
    report(testInfo, `click to drawn, whole component: ${summary(result.updates)}`);
    expect(Math.max(...rebuilds)).toBeLessThanOrEqual(150);
  });
});

// Review pictures, written only on request: TACTICAL_SHOTS_DIR=<dir> npx playwright test <this file> -g screenshots
const shots = process.env.TACTICAL_SHOTS_DIR;
if (shots) {
  test.describe("tactical map screenshots", () => {
    test.setTimeout(120_000);
    for (const viewport of [DESKTOP, LAPTOP, MOBILE]) {
      test.describe(`${viewport.width}px`, () => {
        test.use({ viewport });
        const file = (name: string) => path.join(shots, `${viewport.width}x${viewport.height}-${name}.png`);
        // The table's short map pane shows only a slice of the map, so it is released for the pictures of the renderer.
        const release = (page: Page) =>
          page.addStyleTag({
            content:
              ".adventure-table { height: auto !important; } .table-map { overflow: visible !important; }" +
              // A full-page capture would otherwise paint the stuck bar over the middle of the map.
              " .tactical-map-confirm { position: static !important; }",
          });
        // Pressing Confirm scrolls it into view; the picture is of the map.
        const toTop = (page: Page) => page.evaluate(() => window.scrollTo(0, 0));
        const fit = async (page: Page) => {
          await page.getByRole("button", { name: "Fit map", exact: true }).click();
          await page.waitForTimeout(600);
        };

        for (const [name, query, renderer] of [
          ["exploration", "scene=idle", "pixi"],
          ["path", "scene=path", "pixi"],
          ["combat", "scene=combat", "pixi"],
          ["contrast", "scene=combat&theme=contrast", "pixi"],
          ["contrast-path", "scene=path&theme=contrast", "pixi"],
          ["2d", "scene=combat", "canvas2d"],
          ["2d-path", "scene=path", "canvas2d"],
          ["terrains", "scene=terrains", "pixi"],
          ["large", "scene=large", "pixi"],
        ] as const) {
          test(`screenshot ${name}`, async ({ page }) => {
            mkdirSync(shots, { recursive: true });
            await open(page, query, renderer);
            await release(page);
            await page.waitForTimeout(500);
            const picture = (suffix: string) => page.screenshot({ path: file(suffix), fullPage: true });
            // As first shown, then fitted, so that both label states are seen.
            if (name === "exploration" || name === "large") await picture(`${name}-100`);
            await fit(page);
            await picture(name);
            if (name === "combat" || name === "terrains") {
              await page.addStyleTag({ content: "html { filter: grayscale(1); }" });
              await picture(`${name}-grey`);
            }
          });
        }

        // The real layout: what a player sees right after choosing a destination.
        for (const theme of ["dark", "light", "contrast"]) {
          test(`screenshot preview ${theme}`, async ({ page }) => {
            mkdirSync(shots, { recursive: true });
            await open(page, `scene=preview&theme=${theme}`);
            await previewMove(page);
            await page.waitForTimeout(600);
            await page.screenshot({ path: file(`preview-${theme}`) });
          });
        }

        test("screenshot mid-move", async ({ page }) => {
          mkdirSync(shots, { recursive: true });
          await page.clock.install();
          await open(page, "scene=move");
          await release(page);
          await page.waitForTimeout(1_000);
          await fit(page);
          await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
          await page.getByRole("button", { name: "Confirm move", exact: true }).click();
          await page.clock.runFor(32);
          await page.clock.runFor(420);
          await toTop(page);
          await page.screenshot({ path: file("move-middle"), fullPage: true });
        });

        test("screenshot reduced-motion end", async ({ page }) => {
          mkdirSync(shots, { recursive: true });
          await page.emulateMedia({ reducedMotion: "reduce" });
          await open(page, "scene=move");
          await release(page);
          await page.waitForTimeout(500);
          await fit(page);
          await page.getByRole("button", { name: "Confirm move", exact: true }).click();
          await page.waitForTimeout(500);
          await toTop(page);
          await page.screenshot({ path: file("move-reduced-end"), fullPage: true });
        });
      });
    }
  });
}
