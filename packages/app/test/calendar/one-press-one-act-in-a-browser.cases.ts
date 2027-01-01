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

/** One press of a finger or a pen opens one thing: the click that ends it does not press what has opened under the finger. */
export function onePressOneActCases(browser: () => Browser): void {
  const phone = async (state: string, run: (page: Page) => Promise<void>, pen = false) => {
    const page = await browser().newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    if (pen)
      await page.addInitScript(() =>
        Object.defineProperty(PointerEvent.prototype, "pointerType", { get: () => "pen" }),
      );
    try {
      await openCalRestPage(page, `${state}&device=phone&viewport`);
      await run(page);
    } finally {
      await page.close();
    }
  };

  it.each([
    ["Time zone", 0, "finger"],
    ["All day", 0, "finger"],
    ["Cancel", 0, "finger"],
    ["All day", 470, "finger"],
    ["All day", 0, "pen"],
    ["Cancel", 0, "pen"],
  ])(
    "a free hour pressed where the form puts %s opens the form alone (held %i ms, %s)",
    async (name, ms, by) => {
      await phone(
        "screen=day&day=2026-11-14",
        async (page) => {
          const form = page.getByRole("dialog", { name: "New event" });
          const control = form
            .getByRole(name === "All day" ? "switch" : "button", { name })
            .or(form.getByRole("combobox", { name }))
            .first();
          const allDay = form.getByRole("switch", { name: "All day" });
          await page.getByRole("button", { name: "New event" }).first().click();
          await form.waitFor();
          await page.waitForTimeout(400);
          const box = (await control.boundingBox())!;
          const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
          await page.keyboard.press("Escape");
          await form.waitFor({ state: "hidden" });
          await freeHourAt(page, point);

          await press(page, point, ms);
          await page.waitForTimeout(600);
          expect(await form.isVisible(), "the form stays").toBe(true);
          expect(await allDay.getAttribute("aria-checked"), "the time pressed stands").toBe("false");
          expect(await page.locator('[role="listbox"], [role="menu"]').count(), "no list opened").toBe(0);

          // The next press is its own.
          await press(page, point, 0);
          if (name === "Cancel") await form.waitFor({ state: "hidden" });
          else if (name === "All day")
            await expect.poll(() => allDay.getAttribute("aria-checked")).toBe("true");
          else await page.locator('[role="listbox"], [role="menu"]').first().waitFor();
        },
        by === "pen",
      );
    },
    30_000,
  );

  it("after a pen that sends no touch, the next press of a finger opens the event it is on", async () => {
    const page = await browser().newPage({ viewport: { width: 1280, height: 900 }, hasTouch: true });
    try {
      await openCalRestPage(page, "screen=week&device=desktop&viewport&day=2026-11-10");
      const event = page.locator('.oh-tg-in[data-cal-drop-day="2026-11-10"]').getByRole("button").first();
      await event.scrollIntoViewIfNeeded();
      const on = (await event.boundingBox())!;
      const point = { x: on.x + on.width / 2, y: on.y + on.height / 2 };
      const free = { x: point.x, y: on.y - 40 };
      await expect.poll(() => freeAt(page, free, ".oh-tg-in")).toBe(true);
      const pen = await page.context().newCDPSession(page);
      const mark = { ...free, pointerType: "pen", button: "left", clickCount: 1 } as const;
      await pen.send("Input.dispatchMouseEvent", { ...mark, type: "mousePressed", buttons: 1 });
      await pen.send("Input.dispatchMouseEvent", { ...mark, type: "mouseReleased", buttons: 0 });
      const form = page.getByRole("dialog", { name: "New event" });
      await form.waitFor();
      await page.keyboard.press("Escape");
      await form.waitFor({ state: "hidden" });
      await press(page, point, 0);
      await page.getByRole("dialog", { name: "Poster review" }).waitFor();
    } finally {
      await page.close();
    }
  }, 30_000);

  it("a held day of the month keeps the menu it opens, and the next press closes it", async () => {
    await phone("screen=month", async (page) => {
      const point = { x: 200, y: 300 };
      await expect.poll(() => freeAt(page, point, ".oh-mo-cell")).toBe(true);
      await press(page, point, 470);
      const menu = page.getByRole("menu");
      await menu.waitFor();
      await page.waitForTimeout(400);
      expect(await menu.isVisible()).toBe(true);
      // Beside the menu, which stands at the foot.
      await press(page, { x: 30, y: 80 }, 0);
      await menu.waitFor({ state: "hidden" });
    });
  }, 30_000);
}
