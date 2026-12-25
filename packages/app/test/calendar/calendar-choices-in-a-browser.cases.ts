import { expect as browserExpect, type Browser, type Locator, type Page } from "@playwright/test";
import { expect, it } from "vitest";
import { openCalRestPage } from "../states/calrest-page-open.js";

async function newEventChoices(
  browser: Browser,
  width: number,
  height: number,
  device: "desktop" | "phone",
  check: (menu: Locator, trigger: Locator, page: Page) => Promise<void>,
) {
  const page = await browser.newPage({
    viewport: { width, height },
    hasTouch: device === "phone",
    reducedMotion: "reduce",
  });
  try {
    await openCalRestPage(page, `screen=week&viewport&state=calendar-choices&device=${device}`);
    await page.getByRole("button", { name: "New event", exact: true }).click();
    const trigger = page.getByRole("dialog", { name: "New event" }).getByRole("button", { name: "Calendar" });
    await trigger.click();
    await check(page.getByRole("menu", { name: "Calendar" }), trigger, page);
  } finally {
    await page.close();
  }
}

export function calendarChoiceCases(browser: () => Browser) {
  it("keeps a short provider name together beside a long calendar name on a phone", async () => {
    const page = await browser().newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      reducedMotion: "reduce",
    });
    try {
      await openCalRestPage(page, "screen=week&viewport&state=long-calendar&device=phone");
      await page.getByRole("button", { name: "New event", exact: true }).click();
      await page.getByRole("dialog", { name: "New event" }).getByRole("button", { name: "Calendar" }).click();
      const row = page.getByRole("menuitemradio", { name: /Orchard planning/ });
      const provider = row.getByText("Google", { exact: true });
      await browserExpect(provider).toBeVisible();
      const lines = await provider.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return new Set([...range.getClientRects()].map((rect) => rect.top)).size;
      });
      expect(lines).toBe(1);
    } finally {
      await page.close();
    }
  });

  it.each([
    [1024, 440, "desktop"],
    [390, 440, "phone"],
  ] as const)(
    "cuts through a calendar row and fades the scrolling edge at %i × %i",
    (width, height, device) =>
      newEventChoices(browser(), width, height, device, async (menu, trigger) => {
        const rows = menu.getByRole("menuitemradio");
        await browserExpect(rows).toHaveCount(9);
        const bounds = (await menu.boundingBox())!;
        const boxes = await Promise.all((await rows.all()).map((row) => row.boundingBox()));
        const anchor = (await trigger.boundingBox())!;
        expect.soft(bounds.y + bounds.height <= anchor.y || bounds.y >= anchor.y + anchor.height).toBe(true);
        expect.soft(bounds.y).toBeGreaterThanOrEqual(0);
        expect.soft(bounds.y + bounds.height).toBeLessThanOrEqual(height);
        expect
          .soft(boxes.some((box) => box && Math.abs(box.y + box.height / 2 - bounds.y - bounds.height) < 2))
          .toBe(true);
        const fade = menu.locator("[data-scroll-after]");
        await browserExpect(fade).toHaveCSS("mask-image", /linear-gradient/);
        if (device === "desktop") {
          await rows.first().press("ArrowUp");
          await browserExpect(rows.last()).toBeFocused();
          await browserExpect(rows.last()).toBeInViewport({ ratio: 0.99 });
          await browserExpect(menu.locator("[data-scroll-before]")).toHaveCSS(
            "mask-image",
            /linear-gradient/,
          );
          await browserExpect(fade).toHaveCount(0);
        }
      }),
  );

  it("shows all calendar groups when the edit picker has room", async () => {
    const page = await browser().newPage({
      viewport: { width: 1440, height: 1250 },
      reducedMotion: "reduce",
    });
    try {
      await openCalRestPage(page, "screen=week&viewport&record-times&state=calendar-choices&day=2026-11-12");
      await page.getByRole("button", { name: /^(?!Resize).*Dentist/ }).click({ timeout: 4000 });
      await page.getByRole("button", { name: "Edit", exact: true }).click({ timeout: 4000 });
      await page
        .getByRole("dialog", { name: "Edit event" })
        .getByRole("button", { name: "Calendar" })
        .click({ timeout: 4000 });
      const menu = page.getByRole("menu", { name: "Move to another calendar" });
      const rows = menu.getByRole("menuitemradio");
      await browserExpect(rows).toHaveCount(9);
      for (const row of await rows.all()) await browserExpect(row).toBeInViewport({ ratio: 0.99 });
      await browserExpect(menu.locator("[data-scroll-before], [data-scroll-after]")).toHaveCount(0);
    } finally {
      await page.close();
    }
  });

  it("reveals the selected calendar on reopening the picker", () =>
    newEventChoices(browser(), 390, 440, "phone", async (menu, trigger) => {
      await menu.getByRole("menuitemradio", { name: /Riverside 3/ }).click();
      await trigger.click();
      const selected = menu.getByRole("menuitemradio", { name: /Riverside 3/, checked: true });
      await browserExpect(selected).toBeInViewport({ ratio: 0.99 });
      await browserExpect(menu.locator("[data-scroll-before]")).toHaveCSS("mask-image", /linear-gradient/);
    }));
  it.each([
    [1024, "desktop"],
    [390, "phone"],
  ] as const)("keeps the focused calendar visible when the %i px window shrinks", (width, device) =>
    newEventChoices(browser(), width, 1250, device, async (menu, trigger, page) => {
      await menu.getByRole("menuitemradio", { name: /Riverside 3/ }).click();
      await trigger.click();
      const selected = menu.getByRole("menuitemradio", { name: /Riverside 3/, checked: true });
      await browserExpect(selected).toBeFocused();
      await browserExpect(selected).toBeInViewport({ ratio: 0.99 });
      await page.setViewportSize({ width, height: 440 });
      await browserExpect(selected).toBeFocused();
      await browserExpect(selected).toBeInViewport({ ratio: 0.99 });
    }),
  );

  it("keeps a different calendar in view when keyboard focus has moved to it before resizing", () =>
    newEventChoices(browser(), 1024, 1250, "desktop", async (menu, _trigger, page) => {
      const selected = menu.getByRole("menuitemradio", { checked: true });
      const last = menu.getByRole("menuitemradio").last();
      await browserExpect(selected).toBeFocused();
      await page.keyboard.press("End");
      await browserExpect(last).toHaveAttribute("aria-checked", "false");
      await browserExpect(last).toBeFocused();
      await browserExpect(last).toBeInViewport({ ratio: 0.99 });
      await page.setViewportSize({ width: 1024, height: 440 });
      await browserExpect(last).toBeFocused();
      await browserExpect(last).toBeInViewport({ ratio: 0.99 });
    }));
}
