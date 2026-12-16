import { expect, test } from "@playwright/test";
import { resolve } from "node:path";
import { frames, scrollToEnd } from "./rig";

const harness = resolve(
  __dirname, "../../../..", process.env.READER_FRAME_READER_OUT ?? "build/reader-frame-reader-1", "harness.html",
);

test("pictures arrive in the open document without moving the reading position", async ({ page }) => {
  await page.goto(`file://${harness}?wait`);
  await page.waitForFunction(() => !!document.querySelector("iframe")?.style.height);
  await page.waitForFunction(() => Object.keys(window.__rf.fetches).length === 5);
  const letter = await page.evaluateHandle(() => document.querySelector("iframe")!.contentDocument!);
  await scrollToEnd(page);
  const top = await page.locator("#pane").evaluate(el => el.scrollTop);
  expect(top).toBeGreaterThan(0);
  await page.evaluate(() => window.dispatchEvent(new Event("deliver")));
  await page.waitForFunction(() => {
    const images = document.querySelector("iframe")?.contentDocument?.images;
    return images?.length === 14 && [...images].filter(img =>
      img.src.startsWith("data:image/png") && img.naturalWidth > 0).length === 13;
  });
  await frames(page, 3);
  expect(await page.evaluate(doc => doc === document.querySelector("iframe")!.contentDocument, letter)).toBe(true);
  expect(await page.locator("#pane").evaluate(el => el.scrollTop)).toBe(top);
  await expect(page.frameLocator("iframe").locator("img[data-ohmail-blocked]")).toHaveCount(1);
});

test("a picture reserves its declared size until its natural proportions are known", async ({ page }) => {
  await page.goto(`file://${harness}?wait&portrait`);
  await page.waitForFunction(() => Object.keys(window.__rf.fetches).length === 1);
  const image = page.frameLocator("iframe").locator("img");
  const ratio = () => image.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return rect.width / rect.height;
  });
  await expect.poll(ratio).toBeCloseTo(2);
  await page.evaluate(() => window.dispatchEvent(new Event("deliver")));
  await image.evaluate(async (el: HTMLImageElement) => {
    while (el.hasAttribute("data-ohmail-blocked")) await new Promise(requestAnimationFrame);
    await el.decode();
  });
  expect(await ratio()).toBeCloseTo(1);
});
