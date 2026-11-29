import { chromium, webkit, expect as browserExpect, type Locator } from "@playwright/test";
import { expect, it } from "vitest";
import { openCalRestPage } from "../states/calrest-page-open.js";

const browsers = process.env.TF_CALENDAR_WEBKIT === "1" ? [chromium, webkit] : [chromium];

function watchRange(month: Locator) {
  return month.evaluateHandle((element) => {
    const offsets = [element.scrollTop];
    const record = () => {
      if (element.scrollTop !== offsets.at(-1)) offsets.push(element.scrollTop);
    };
    element.addEventListener("scroll", record);
    return {
      finish() {
        element.removeEventListener("scroll", record);
        record();
        return offsets;
      },
    };
  });
}

export function calendarMonthRangeCases() {
  it.each(browsers.map((browser) => ({ name: browser.name(), browser })))(
    "keeps the visible Month still through a click, a drag and New event in $name",
    async ({ browser: engine }) => {
      const browser = await engine.launch();
      try {
        const page = await browser.newPage({ viewport: { width: 960, height: 560 } });
        const month = page.getByRole("region", { name: "Month", exact: true });
        const create = page.getByRole("button", { name: "New event", exact: true });
        const draft = page.getByRole("textbox", { name: "New event", exact: true });
        await openCalRestPage(page, "screen=month&viewport&day=2026-11-29&state=all");
        await browserExpect(month).toBeVisible();

        const { x, y, width, height } = (await month.boundingBox())!;
        if (engine === chromium) {
          // The Month can stop partway through a week. A native snap would send this small wheel
          // gesture back to the same row even in Chromium, where it does not start a second scroll.
          const offset = await month.evaluate((element) => element.scrollTop);
          await page.mouse.move(x + width / 2, y + height / 2);
          await page.mouse.wheel(0, 12);
          await page.waitForTimeout(350);
          expect(await month.evaluate((element) => element.scrollTop)).toBe(offset + 12);
        }
        const start = { x: x + width * 0.4, y: y + height * 0.61 };
        const gestures = [
          () => create.click(),
          () => page.mouse.click(start.x, start.y),
          async () => {
            await page.mouse.move(start.x, start.y);
            await page.mouse.down();
            await page.mouse.move(start.x + width * 0.2, start.y + height * 0.12, { steps: 6 });
            await page.mouse.up();
          },
          () => page.keyboard.press("c"),
        ];
        for (const gesture of gestures) {
          const range = await watchRange(month);
          await gesture();
          await browserExpect(draft).toBeVisible();
          await page.keyboard.press("Escape");
          await browserExpect(draft).toHaveCount(0);
          // Give the browser a chance to re-snap and dispatch any resulting scroll events.
          await page.waitForTimeout(350);
          const offsets = await range.evaluate((trace) => trace.finish());
          await range.dispose();
          expect(offsets.length, `Month offsets during one gesture: ${offsets.slice(0, 6).join(", ")}`).toBe(
            1,
          );
        }
      } finally {
        await browser.close();
      }
    },
  );
}
