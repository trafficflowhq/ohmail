import type { Browser, Page } from "@playwright/test";
import { expect, it } from "vitest";
import { openCalRestPage } from "../states/calrest-page-open.js";

type Point = { x: number; y: number };

/** A finger down on a point, held, and up again. */
async function press(page: Page, { x, y }: Point, ms: number): Promise<void> {
  if (ms === 0) return page.touchscreen.tap(x, y);
  const touch = await page.context().newCDPSession(page);
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await page.waitForTimeout(ms);
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

const freeAt = (page: Page, point: Point, cell: string) =>
  page.evaluate(({ x, y, cell }) => document.elementFromPoint(x, y)?.matches(cell), { ...point, cell });

/** Scrolls the hours, from the evening up, until the one under the point is free. */
async function freeHourAt(page: Page, point: Point): Promise<void> {
  const hours = page.locator(".oh-tg-scroll");
  await hours.evaluate((box) => box.scrollTo(0, box.scrollHeight));
  await expect
    .poll(
      async () => {
        if (await freeAt(page, point, ".oh-tg-in")) return true;
        await hours.evaluate((box) => box.scrollBy(0, -30));
        return false;
      },
      { message: "a free hour under the finger" },
    )
    .toBe(true);
}

/** One touch opens one thing: the click that ends it does not press what has opened under the finger. */
export function onePressOneActCases(browser: () => Browser): void {
  const phone = async (state: string, run: (page: Page) => Promise<void>) => {
    const page = await browser().newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    try {
      await openCalRestPage(page, `${state}&device=phone&viewport`);
      await run(page);
    } finally {
      await page.close();
    }
  };

  it.each([
    ["Time zone", 0],
    ["All day", 0],
    ["Cancel", 0],
    ["All day", 470],
  ])(
    "a free hour pressed where the form puts %s opens the form alone (held %i ms)",
    async (name, ms) => {
      await phone("screen=day&day=2026-11-14", async (page) => {
        const form = page.getByRole("dialog", { name: "New event" });
        const control = form
          .getByRole(name === "All day" ? "switch" : "button", { name })
          .or(form.getByRole("combobox", { name }))
          .first();
        const allDay = form.getByRole("switch", { name: "All day" });
        const first = { x: 200, y: 300 };
        await freeHourAt(page, first);
        await press(page, first, 0);
        await form.waitFor();
        await page.waitForTimeout(400);
        const box = (await control.boundingBox())!;
        const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        await page.keyboard.press("Escape");
        await form.waitFor({ state: "hidden" });
        await freeHourAt(page, point);

        await press(page, point, ms);
        await form.waitFor();
        await page.waitForTimeout(400);
        expect(await form.isVisible(), "the form stays").toBe(true);
        expect(await allDay.getAttribute("aria-checked"), "the time pressed stands").toBe("false");
        expect(await page.locator('[role="listbox"], [role="menu"]').count(), "no list opened").toBe(0);

        // The next press is its own.
        await press(page, point, 0);
        if (name === "Cancel") await form.waitFor({ state: "hidden" });
        else if (name === "All day")
          await expect.poll(() => allDay.getAttribute("aria-checked")).toBe("true");
        else await page.locator('[role="listbox"], [role="menu"]').first().waitFor();
      });
    },
    30_000,
  );

  it("a held day of the month keeps the menu it opens, and the next press closes it", async () => {
    await phone("screen=month", async (page) => {
      const point = { x: 200, y: 300 };
      await expect.poll(() => freeAt(page, point, ".oh-mo-cell")).toBe(true);
      await press(page, point, 470);
      const menu = page.getByRole("menu");
      await menu.waitFor();
      await page.waitForTimeout(400);
      expect(await menu.isVisible()).toBe(true);
      await press(page, { x: 30, y: 800 }, 0);
      await menu.waitFor({ state: "hidden" });
    });
  }, 30_000);
}
