import type { Browser } from "@playwright/test";
import { beforeAll, it, expect } from "vitest";
import { statesPage } from "./build-states.mjs";

/** Filtering and clearing in a real list and reading column, including the card-only phone layout. */
export function filterScenarios(browser: () => Browser) {
  let html: string;
  beforeAll(async () => {
    html = await statesPage("packages/app/test/states/filter-page.tsx");
  });
  async function open(place: string, width: number) {
    const page = await browser().newPage({
      viewport: { width, height: 860 },
      isMobile: width === 390,
      hasTouch: width === 390,
    });
    await page.route("**/*", (r) => r.fulfill({ contentType: "text/html", body: html }));
    await page.goto("https://lists.states.invalid/?place=" + place);
    await page.evaluate(() => document.fonts.ready);
    const field = page.locator(".pl-quick input");
    if (place !== "screened") await field.waitFor({ timeout: 5000 });
    return { page, field };
  }
  for (const place of ["news", "receipts"]) {
    it.each([1280, 390])(
      "returns to the same visible " + place + " card and offset at %i",
      async (width) => {
        const { page, field } = await open(place + "&long", width);
        try {
          const port = page.locator(".fr-reading .oh-sheet-scroll, .st-phone-list .oh-sheet-scroll").first();
          const position = () =>
            port.evaluate((el) => {
              const top = el.getBoundingClientRect().top;
              const first = Array.from(el.querySelectorAll<HTMLElement>("[data-stream-item]")).find(
                (c) => c.getBoundingClientRect().bottom > top,
              );
              return {
                id: first?.dataset.streamItem,
                offset: Math.round((first?.getBoundingClientRect().top ?? 0) - top),
              };
            });
          await page.waitForTimeout(950);
          await port.evaluate((el, phone) => {
            el.scrollTop = phone ? 1140 : el.scrollTop - 108;
          }, width === 390);
          await page.waitForTimeout(600);
          const before = await position();
          expect(before.id).toBeTruthy();
          await field.fill("Glaze");
          await page.waitForTimeout(400);
          await field.press("Escape");
          await page.waitForTimeout(1100);
          expect(await position()).toEqual(before);
        } finally {
          await page.close();
        }
      },
      20000,
    );
    it("steps from the focused " + place + " match when both cards fit", async () => {
      const { page, field } = await open(place, 1280);
      try {
        await field.fill("Glaze");
        const rows = page.locator(".fr-list .oh-row-open");
        await expect.poll(() => rows.count()).toBe(2);
        await page.waitForTimeout(500);
        await field.press("ArrowDown");
        expect(await rows.first().evaluate((el) => el === document.activeElement)).toBe(true);
        await page.keyboard.press("j");
        await expect.poll(() => rows.last().getAttribute("aria-current")).toBe("true");
        await page.keyboard.press("ArrowUp");
        await expect.poll(() => rows.first().getAttribute("aria-current")).toBe("true");
      } finally {
        await page.close();
      }
    });
    it.each([1280, 390])("distinguishes no matches from all read in " + place + " at %i", async (width) => {
      const { page, field } = await open(place, width);
      try {
        await field.fill("absent");
        await page.waitForTimeout(400);
        const visible = await page.locator("main").first().innerText();
        expect(visible).not.toContain("All read");
        expect(visible).toContain("matches “absent”");
      } finally {
        await page.close();
      }
    });
  }
  it("keeps the German Later heading and filter on separate lines without a pile switch", async () => {
    const { page, field } = await open("later", 390);
    try {
      await field.fill("Glaze");
      const head = page.locator(".oh-listhead");
      expect(await head.locator(".oh-seg").count()).toBe(0);
      const title = await head.getByRole("heading", { level: 1, name: "Später", exact: true }).boundingBox();
      const box = await field.boundingBox();
      expect(box!.y).toBeGreaterThanOrEqual(title!.y + title!.height);
      expect(box!.x + box!.width).toBeLessThan(390);
    } finally {
      await page.close();
    }
  });
  it("keeps the German allow caption on one line in a narrow reader", async () => {
    const { page } = await open("screened", 1024);
    try {
      const lines = await page
        .locator(".oh-actionpanel-note")
        .filter({ hasText: "Zulassen" })
        .first()
        .evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return new Set(Array.from(range.getClientRects(), (r) => r.top)).size;
        });
      expect(lines).toBe(1);
    } finally {
      await page.close();
    }
  });
}
