import { chromium, webkit, expect as browserExpect, type Browser, type Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openCalRestPage } from "../states/calrest-page-open.js";

/*
 * AN EVENT EDITED ABOVE A PHONE'S KEYBOARD. What the keys leave of the window is lower than the form: the sheet stands
 * on the keys and scrolls as a whole, the line being written stands in view with nothing over it, and every field,
 * Save and the event's own verbs are reached by scrolling.
 */
const DAY = "screen=day&viewport&device=phone&state=own-notes&day=2026-11-12&motion=reduce";

/** Whether the field with the focus, its middle and its last line, is what a finger would hit. */
function writtenInTheOpen(page: Page): Promise<string> {
  return page.evaluate(() => {
    const field = document.activeElement!;
    const box = field.getBoundingClientRect();
    const covered = [(box.top + box.bottom) / 2, box.bottom - 4].filter(
      (y) => document.elementFromPoint(box.left + box.width / 2, y) !== field,
    );
    return covered.length ? `${field.getAttribute("aria-label")}: covered at ${covered.join(", ")}` : "";
  });
}

describe.each([
  ["Chromium", chromium],
  ["WebKit", webkit],
] as const)("%s", (_name, engine) => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await engine.launch();
  }, 60_000);
  afterAll(async () => {
    await browser.close();
  });

  async function edit(height: number, width = 390, more = "") {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: true });
    await openCalRestPage(page, DAY + more);
    await page.getByRole("button", { name: /^(?!Resize).*Dentist/ }).tap();
    await page.getByRole("button", { name: "Edit", exact: true }).tap();
    const sheet = page.locator('.oh-ecard[data-frame="sheet"][data-editing]');
    await browserExpect(sheet).toBeVisible();
    return { page, sheet };
  }

  it.each([
    [390, 844, 508],
    [390, 664, 364],
    [360, 640, 340],
  ])(
    "a window of %i by %i that ends above the keys",
    async (width, height, left) => {
      const { page, sheet } = await edit(height, width);
      try {
        await sheet.getByRole("textbox", { name: "Event title" }).focus();
        await page.setViewportSize({ width, height: left });
        expect(await writtenInTheOpen(page)).toBe("");
        const notes = sheet.locator("textarea").last();
        await notes.focus();
        await notes.scrollIntoViewIfNeeded();
        expect(await writtenInTheOpen(page)).toBe("");
        for (const name of ["Event date", "Show as"]) {
          await sheet.getByRole("button", { name, exact: true }).tap({ trial: true, timeout: 3000 });
        }
        await sheet.getByRole("button", { name: "Save", exact: true }).scrollIntoViewIfNeeded();
        const save = (await sheet.getByRole("button", { name: "Save", exact: true }).boundingBox())!;
        expect(save.y + save.height).toBeLessThanOrEqual(left + 1);
        await sheet.getByRole("button", { name: "Delete", exact: true }).tap({ trial: true, timeout: 3000 });
      } finally {
        await page.close();
      }
    },
    60_000,
  );

  it.each([
    [390, 664, 364],
    [360, 640, 340],
  ])(
    "a field tapped before the keys come stays in view, and a form scrolled away from it stays there: %i by %i",
    async (width, height, left) => {
      const { page, sheet } = await edit(height, width, "&keys");
      const keys = async (to: number) => {
        await page.evaluate(
          (up) => (window as unknown as { tellKeys(height: number): void }).tellKeys(up),
          height - to,
        );
        await page.setViewportSize({ width, height: to });
        await page.waitForTimeout(150);
      };
      try {
        const notes = sheet.locator("textarea").last();
        await notes.tap();
        await page.waitForTimeout(100);
        await keys(left);
        expect(await writtenInTheOpen(page)).toBe("");
        /* A row of suggestions comes over the keys while the person looks at the title. */
        await sheet.evaluate((card) => (card.scrollTop = 0));
        await page.waitForTimeout(100);
        await keys(left - 40);
        expect(await sheet.evaluate((card) => card.scrollTop)).toBe(0);
      } finally {
        await page.close();
      }
    },
    60_000,
  );

  it.each([
    [390, 844, 508],
    [390, 664, 364],
    [360, 640, 340],
  ])(
    "a field stays in view where the window ends above the keys before they are told: %i by %i",
    async (width, height, left) => {
      const { page, sheet } = await edit(height, width, "&keys");
      try {
        await sheet.locator("textarea").last().tap();
        await page.waitForTimeout(100);
        await page.setViewportSize({ width, height: left });
        await page.waitForTimeout(100);
        expect(await writtenInTheOpen(page), "the window is lower").toBe("");
        await page.evaluate(
          (up) => (window as unknown as { tellKeys(height: number): void }).tellKeys(up),
          height - left,
        );
        await page.waitForTimeout(150);
        expect(await writtenInTheOpen(page), "and the keys are told").toBe("");
      } finally {
        await page.close();
      }
    },
    60_000,
  );

  it("a field tapped in the moment the keys come stands above them", async () => {
    const { page, sheet } = await edit(664, 390, "&keys");
    try {
      await sheet
        .locator("textarea")
        .last()
        .evaluate((notes: HTMLElement) => {
          notes.focus();
          (window as unknown as { tellKeys(height: number): void }).tellKeys(300);
        });
      await page.waitForTimeout(150);
      expect(await writtenInTheOpen(page)).toBe("");
      const box = (await sheet.locator("textarea").last().boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(364);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("a window that runs on under the keys: the sheet stands on them", async () => {
    const { page, sheet } = await edit(844);
    try {
      await page.evaluate(() => {
        document.documentElement.setAttribute("data-keys-up", "");
        document.documentElement.style.setProperty("--kb", "336px");
      });
      const box = (await sheet.boundingBox())!;
      expect(Math.round(box.y + box.height)).toBe(844 - 336);
      expect(box.y).toBeGreaterThanOrEqual(0);
      const notes = sheet.locator("textarea").last();
      await notes.focus();
      await notes.scrollIntoViewIfNeeded();
      expect(await writtenInTheOpen(page)).toBe("");
    } finally {
      await page.close();
    }
  }, 60_000);
});
