import { chromium, expect as browserExpect, type Browser, type Page } from "@playwright/test";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { openCalRestPage } from "../states/calrest-page-open.js";

let browser: Browser;
let page: Page;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterEach(async () => {
  await page?.close();
});
afterAll(async () => {
  await browser?.close();
});

async function calendar(instructions = "screen=week", width = 720, hasTouch = false) {
  page = await browser.newPage({ viewport: { width, height: 480 }, hasTouch, reducedMotion: "reduce" });
  await openCalRestPage(page, `${instructions}&viewport`);
}

const searchbox = () => page.getByRole("searchbox", { name: "Search" });
const searchButton = () => page.getByRole("button", { name: "Search", exact: true });

it("has the field ready before the slash handler returns", async () => {
  await calendar();
  await page.locator(".cw-week").waitFor();
  const ready = await page.evaluate(() => {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true }));
    return document.activeElement?.matches('input[type="search"]') ?? false;
  });
  expect(ready).toBe(true);
});

it.each(["slash", "button"])(
  "takes the first letters and preserves later focus behavior after %s",
  async (entry) => {
    await calendar();
    await page.locator(".cw-week").waitFor();
    if (entry === "slash") await page.keyboard.press("/");
    else await searchButton().click();
    const field = searchbox();
    await page.keyboard.type("printed");
    await browserExpect(field).toHaveValue("printed");
    await page.locator(".cal-body").focus();
    await page.keyboard.press("/");
    expect(await field.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([
      0, 7,
    ]);
    await page.getByRole("button", { name: "Clear", exact: true }).click();
    await browserExpect(field).toHaveValue("");
    await browserExpect(field).not.toBeFocused();
  },
);

it("takes the next letter after holding the slash key through a repeat", async () => {
  await calendar();
  await page.locator(".cw-week").waitFor();
  await page.keyboard.down("/");
  await page.keyboard.down("/");
  await page.keyboard.up("/");
  await page.keyboard.press("t");
  await browserExpect(searchbox()).toHaveValue("t");
});

it.each(["slash", "button"])("accepts typing after %s on a touchscreen laptop", async (entry) => {
  await calendar("screen=week", 1100, true);
  await page.locator(".cw-week").waitFor();
  await browserExpect(page.locator("html")).toHaveAttribute("data-touch", "0");
  expect(await page.evaluate(() => navigator.maxTouchPoints)).toBeGreaterThan(0);
  if (entry === "slash") await page.keyboard.press("/");
  else await searchButton().click();
  await page.keyboard.press("t");
  await browserExpect(searchbox()).toHaveValue("t");
});

it.each([
  { width: 390, device: "phone" },
  { width: 1000, device: "fold" },
])("keeps the keyboard down with a coarse primary pointer at $width px", async ({ width, device }) => {
  await calendar(`screen=week&device=${device}`, width, true);
  await browserExpect(page.locator("html")).toHaveAttribute("data-touch", "1");
  await page.locator(".cw-week").waitFor();
  await page.keyboard.press("/");
  await browserExpect(searchbox()).toBeVisible();
  await browserExpect(searchbox()).not.toBeFocused();
});

it.each([
  { query: "q=printed", words: "printed" },
  { query: "open=ev-poster-review", words: "" },
  { query: "panel=agenda", words: "" },
])("leaves focus alone when opening Search with $query", async ({ query, words }) => {
  await calendar(`screen=find&${query}`, 1100);
  await browserExpect(searchbox()).toHaveValue(words);
  await browserExpect(searchbox()).not.toBeFocused();
});

it.each([
  { button: "More", role: "menu" },
  { button: "Go to a date", role: "dialog" },
] as const)("leaves focus alone while the $role is open", async ({ button, role }) => {
  await calendar("screen=week", 1100);
  if (role === "dialog") {
    await page.locator(".cw-week").waitFor();
    await page.keyboard.press("g");
    await page.keyboard.press("d");
  } else {
    await page.getByRole("button", { name: button, exact: true }).click();
  }
  const popup = page.getByRole(role, { name: button });
  await browserExpect(popup).toBeVisible();
  await searchButton().evaluate((el: HTMLButtonElement) => el.click());
  await browserExpect(popup).toBeVisible();
  await browserExpect(searchbox()).toBeVisible();
  await browserExpect(searchbox()).not.toBeFocused();
});
