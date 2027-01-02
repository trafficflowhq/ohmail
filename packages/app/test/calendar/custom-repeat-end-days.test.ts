import { chromium, expect, type Browser, type Locator } from "@playwright/test";
import { afterAll, beforeAll, it } from "vitest";
import { openCalRestPage } from "../states/calrest-page-open.js";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ timeout: 10_000 });
});
afterAll(async () => {
  await browser?.close();
});

async function editRepeat(phone: boolean) {
  const page = await browser.newPage({
    viewport: phone ? { width: 390, height: 844 } : { width: 720, height: 480 },
    hasTouch: phone,
    isMobile: phone,
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(5_000);
  page.setDefaultNavigationTimeout(8_000);
  try {
    await openCalRestPage(
      page,
      `screen=${phone ? "month" : "day"}&device=${phone ? "phone" : "desktop"}&viewport&record-times&day=2027-01-28&state=repeat-end-date`,
    );
    await page
      .getByRole("button", { name: /^(?!Resize).*Ceramics/ })
      .first()
      .click();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("button", { name: "Repeat", exact: true }).click();
    await page.getByRole("menuitem", { name: "Custom…" }).click();
    const menu = page.getByRole("dialog", { name: "Custom…" });
    const ends = menu.getByRole("combobox", { name: "Ends" });
    await ends.selectOption("onDate");
    const field = menu.getByRole("button", { name: "On date", exact: true });
    await expect.poll(() => page.evaluate(() => document.fonts.status)).toBe("loaded");
    return { page, menu, field, ends };
  } catch (error) {
    await page.close();
    throw error;
  }
}

const monthIn = (menu: Locator) => menu.locator(".oh-mini");
const dayIn = (menu: Locator, day: string) =>
  monthIn(menu)
    .locator(".oh-mini-day:not([data-out])")
    .filter({ hasText: new RegExp(`^${day}$`) });

async function expectRoomForDays(menu: Locator) {
  const month = monthIn(menu);
  await expect(month).toBeVisible();
  const [controls, calendar, dialog, columns] = await Promise.all([
    menu.locator(".cal-repeat-controls:has(select)").boundingBox(),
    month.boundingBox(),
    menu.boundingBox(),
    month.locator(".oh-mini-wd").evaluateAll((cells) =>
      cells.map((cell) => {
        const { left, right } = cell.getBoundingClientRect();
        return { left, right };
      }),
    ),
  ]);
  expect(calendar!.width).toBeGreaterThanOrEqual(controls!.width - 2);
  expect(calendar!.x).toBeGreaterThanOrEqual(dialog!.x);
  expect(calendar!.x + calendar!.width).toBeLessThanOrEqual(dialog!.x + dialog!.width + 1);
  expect(columns).toHaveLength(7);
  for (const column of columns) {
    expect(column.left).toBeGreaterThanOrEqual(calendar!.x);
    expect(column.right).toBeLessThanOrEqual(calendar!.x + calendar!.width + 1);
  }
  const word = (day: string) =>
    dayIn(menu, day)
      .locator(".oh-mini-disc")
      .evaluate((disc) => {
        const range = document.createRange();
        range.selectNodeContents(disc);
        const { left, right } = range.getBoundingClientRect();
        return { left, right };
      });
  const [first, second] = await Promise.all([word("28"), word("29")]);
  expect(second.left - first.right).toBeGreaterThan(0);
}

it("gives the expanded end month room for every day at 720 px", async () => {
  const { page, menu, field } = await editRepeat(false);
  try {
    await field.click();
    await expectRoomForDays(menu);
  } finally {
    await page.close();
  }
}, 30_000);

it("picks an end day and presses Done at 390 px", async () => {
  const { page, menu, field, ends } = await editRepeat(true);
  try {
    const closed = await field.boundingBox();
    await field.tap();
    await expectRoomForDays(menu);
    const day = dayIn(menu, "29");
    await expect(day).toBeEnabled();
    await day.scrollIntoViewIfNeeded();
    await day.tap();
    await expect(monthIn(menu)).toHaveCount(0);
    await expect(field).toContainText("29");
    const picked = await field.boundingBox();
    const select = await ends.boundingBox();
    expect(Math.abs(picked!.x - closed!.x)).toBeLessThanOrEqual(4);
    expect(picked!.y).toBeLessThan(select!.y + select!.height);
    expect(select!.y).toBeLessThan(picked!.y + picked!.height);
    expect(picked!.x).toBeGreaterThanOrEqual(select!.x + select!.width);
    await menu.getByRole("button", { name: "Done", exact: true }).tap();
    await expect(menu).toHaveCount(0);
  } finally {
    await page.close();
  }
}, 30_000);
