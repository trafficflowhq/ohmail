import { chromium, expect as browserExpect, type Browser, type Locator, type Page } from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import { openCalRestPage } from "../states/calrest-page-open.js";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
});

/**
 * Week with its Agenda open and an editable timed event's read card open, on a narrow window the frame
 * classifies as a fold. The states page's fold room is always under a finger; a pointer desktop the frame
 * classifies as a fold carries the same root signs the product stamps (see root-attributes), so the test
 * writes them itself.
 */
async function foldWeekPage(coarse: boolean): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 720, height: 480 }, reducedMotion: "reduce" });
  await openCalRestPage(page, "screen=week&day=2026-11-10&device=fold&open=ev-poster-review");
  await page.locator(".cw-week").waitFor();
  await page.evaluate((coarse) => {
    document.documentElement.setAttribute("data-device", "fold");
    document.documentElement.setAttribute("data-touch", coarse ? "1" : "0");
  }, coarse);
  if ((await page.locator(".cal-body-panel").count()) === 0) {
    const agenda = page.getByRole("button", { name: "Agenda", exact: true }).first();
    if (await agenda.isVisible().catch(() => false)) await agenda.click();
    else {
      await page.keyboard.press("g");
      await page.keyboard.press("a");
    }
  }
  await browserExpect.poll(() => page.locator(".cal-body-panel").count()).toBe(1);
  const card = page.getByRole("dialog", { name: "Poster review" });
  await browserExpect(card).toBeVisible();
  return page;
}

/** The card's boxes in the pane, once its words read whole after line breaks count as spaces. */
async function cardFacts(page: Page, card: Locator) {
  const words = card.locator(".oh-ecard-title-words");
  await expect
    .poll(async () => (await words.textContent())!.replace(/\s+/gu, " ").trim())
    .toBe("Poster review");
  const heading = card.locator("h3.oh-ecard-title");
  const pane = await page.locator(".cal-body-view").boundingBox();
  const box = await card.boundingBox();
  const title = await heading.boundingBox();
  const actions = card.locator(".oh-ecard-head-actions .oh-button");
  await browserExpect.poll(() => actions.count()).toBe(3);
  const firstAction = await actions.first().boundingBox();
  return { pane, box, title, firstAction };
}

it("reads the open card's title whole on a pointer desktop the frame classifies as a fold", async () => {
  const page = await foldWeekPage(false);
  try {
    const card = page.getByRole("dialog", { name: "Poster review" });
    // The widening lands before the placement hook re-seats the card; wait for the seat, then read it.
    await expect
      .poll(
        async () => {
          const pane = await page.locator(".cal-body-view").boundingBox();
          const box = await card.boundingBox();
          return !!pane && !!box && box.x >= pane.x - 1 && box.x + box.width <= pane.x + pane.width + 1;
        },
        { timeout: 20_000 },
      )
      .toBe(true);
    const { pane, box, title, firstAction } = await cardFacts(page, card);
    expect(pane).not.toBeNull();
    expect(box).not.toBeNull();
    // The card takes its own width inside the pane, not half of it.
    expect(box!.width).toBeGreaterThan(pane!.width / 2);
    expect(box!.x).toBeGreaterThanOrEqual(pane!.x - 1);
    expect(box!.x + box!.width).toBeLessThanOrEqual(pane!.x + pane!.width + 1);
    // The heading stays beside its actions, clear of them.
    expect(title).not.toBeNull();
    expect(firstAction).not.toBeNull();
    expect(Math.abs(title!.y - firstAction!.y)).toBeLessThan(8);
    expect(title!.x + title!.width).toBeLessThanOrEqual(firstAction!.x - 1);
  } finally {
    await page.close();
  }
  // The states page bundles on first use; a loaded machine can spend minutes on that.
}, 240_000);

it("keeps the half-pane limit for a touch fold", async () => {
  const page = await foldWeekPage(true);
  try {
    const card = page.getByRole("dialog", { name: "Poster review" });
    await browserExpect(card).toBeVisible();
    const pane = await page.locator(".cal-body-view").boundingBox();
    const box = await card.boundingBox();
    expect(pane).not.toBeNull();
    expect(box).not.toBeNull();
    expect(box!.width).toBeLessThanOrEqual(pane!.width / 2 - 14);
  } finally {
    await page.close();
  }
}, 90_000);

it("keeps the title beside its actions at a full desktop width", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: "reduce" });
  try {
    await openCalRestPage(page, "screen=week&day=2026-11-10&open=ev-poster-review");
    const card = page.getByRole("dialog", { name: "Poster review" });
    await browserExpect(card).toBeVisible();
    const { pane, box, title, firstAction } = await cardFacts(page, card);
    expect(pane).not.toBeNull();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(pane!.x - 1);
    expect(box!.x + box!.width).toBeLessThanOrEqual(pane!.x + pane!.width + 1);
    // The heading stays beside its actions, clear of them.
    expect(title).not.toBeNull();
    expect(firstAction).not.toBeNull();
    expect(Math.abs(title!.y - firstAction!.y)).toBeLessThan(8);
    expect(title!.x + title!.width).toBeLessThanOrEqual(firstAction!.x - 1);
  } finally {
    await page.close();
  }
}, 90_000);

/* Beside the card's buttons a phone has room for eight letters or so: a long word was cut there, in the one place that
   shows the whole event. */
it.each([
  { device: "phone", width: 360, height: 640 },
  { device: "phone", width: 412, height: 800 },
  { device: "desktop", width: 1280, height: 800 },
])(
  "says every word of the open event's title ($device, $width wide)",
  async ({ device, width, height }) => {
    const page = await browser.newPage({
      viewport: { width, height },
      hasTouch: device === "phone",
      reducedMotion: "reduce",
    });
    try {
      const stands = async (state: string, open: string, title: string, where: "beside" | "under") => {
        await openCalRestPage(
          page,
          `screen=day&day=2026-11-10&state=${state}&open=${open}&viewport&device=${device}`,
        );
        const card = page.getByRole("dialog", { name: title });
        await browserExpect(card).toBeVisible();
        const words = card.locator(".oh-ecard-title-words");
        await expect.poll(async () => (await words.textContent())!.replace(/\s+/gu, " ")).toBe(title);
        // Read in one go: the card is still being placed while the page opens.
        const read = () =>
          card.evaluate((el) => {
            const box = (part: Element) => part.getBoundingClientRect();
            const head = box(el.querySelector("h3.oh-ecard-title")!);
            const acts = box(el.querySelector(".oh-ecard-head-actions")!);
            if (head.right > box(el).right) return "outside";
            return head.right <= acts.left ? "beside" : head.top >= acts.bottom ? "under" : "over";
          });
        await expect.poll(read).toBe(where);
      };
      await stands("long-words", "long-word", "Werkstattvorbereitung im Gartenraum", "under");
      await stands("garden-guests", "garden-workshop", "Garden workshop", "beside");
    } finally {
      await page.close();
    }
  },
  240_000,
);
