/**
 * THE PHONE'S "MORE" SHEET AT THE LARGEST TEXT, IN A REAL BROWSER. The text size is a zoom on the page, and a width in
 * `vw` answers to the window without it: a sheet of 80 % of the window came out wider than the window, with every
 * unread count beyond its edge. At every text size the sheet leaves a strip of the app in sight.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { chromium, pageOf } from "../support/browser-page.js";

let browser: Awaited<ReturnType<typeof chromium.launch>>;
beforeAll(async () => {
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

it.each([
  [1, 360],
  [1.25, 360],
  [1.5, 360],
  [1.5, 320],
])("at text size %s in a window %i wide the counts stand on the screen", async (zoom, width) => {
  const page = await browser.newPage({ viewport: { width, height: 780 } });
  const html = `<div class="oh-root"><div class="fr-railsheet"><div style="display: flex"><span style="flex: 1">Ohbox</span><b id="count">12</b></div></div></div>`;
  const root = `data-device="phone" data-theme="light" data-scheme="light" data-face="paper" style="zoom: ${zoom}; --ui-zoom: ${zoom}"`;
  await page.setContent(pageOf({ html, root }));
  const right = (at: string) => page.locator(at).evaluate((el) => el.getBoundingClientRect().right);
  expect(await right("#count")).toBeLessThan(width);
  expect(await right(".fr-railsheet")).toBeLessThanOrEqual(width * 0.8 + 1);
  await page.close();
});
