// The browser's Back in the built web app at phone size. The page framework around the app starts the whole page
// again at a history entry without its mark, and only a real build has that framework: every step here asks that
// the page is still the one that was opened. After `npm run build` and the web build of README.md, run
//   node test/visual/back-step.mjs
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";
import { openPage, start } from "./bench.mjs";

async function walk(browser, origin, navigation) {
  const { page } = await openPage(browser, { origin, surface: "web", width: 390, language: "en" }, "full");
  // Not every browser knows the Navigation API. The app then numbers its entries itself.
  if (!navigation)
    await page.addInitScript(() => Object.defineProperty(window, "navigation", { value: undefined }));
  const verbs = page.getByRole("toolbar").getByRole("button", { name: "More", exact: true }).last();
  const menu = page.getByRole("menu");
  const picked = page.locator(".oh-row[data-picked]");
  const text = page.locator(".oh-composer [contenteditable=true]");
  const say = navigation ? "" : " without the Navigation API";

  async function stands(step, address) {
    // A page that starts again does so within this time.
    await page.waitForTimeout(700);
    const now = await page.evaluate(() => ({ same: window.opened === true, at: location.hash }));
    assert.ok(now.same, `${step}${say}: the app started again`);
    assert.equal(now.at, address, step + say);
  }
  async function back(step, address) {
    await page.goBack();
    await stands(step, address);
  }
  /** Back over something open. Its entry in the history is made right after the paint that opened it: a step back in
   * the milliseconds between them, as only a script takes it, would leave the place. */
  async function closes(step, address) {
    await page.waitForFunction(() => (history.state?.ohmailLayer ?? 0) > 0);
    await back(step, address);
  }

  try {
    await page.goto(origin + "/#/ohbox");
    await page.locator(".oh-row[data-id]").first().waitFor({ timeout: 20_000 });
    await page.evaluate(() => (window.opened = true));

    await page.locator(".oh-row-slot > .oh-selection-circle").first().tap();
    await picked.first().waitFor();
    await closes("Back ends the choice of letters", "#/ohbox");
    assert.equal(await picked.count(), 0);

    await page.locator('.oh-row[data-id="ohbox"]').tap();
    await verbs.waitFor();
    const letter = await page.evaluate(() => location.hash);
    await verbs.tap();
    await menu.waitFor();
    await page.keyboard.press("Escape");
    await stands("Escape closes a menu of a letter", letter);
    await verbs.tap();
    await menu.waitFor();
    await closes("Back closes a menu of a letter", letter);
    assert.equal(await menu.count(), 0);
    // A notification may open its letter in the moment a menu closes.
    await verbs.tap();
    await menu.waitFor();
    await page.keyboard.press("Escape");
    await page.evaluate(() => (location.hash = "#/reads"));
    await stands("An address set as a menu closes stays", "#/reads");
    await back("Back returns from it to the letter", letter);

    await page.getByRole("button", { name: "Reply", exact: true }).first().tap();
    await text.first().click();
    await page.keyboard.type("Words typed just now.");
    await page.getByRole("button", { name: "Emoji" }).tap();
    await closes("Back closes what stands over a reply", letter);
    assert.match(await text.first().innerText(), /Words typed just now\./);
    await page.evaluate(() => (location.hash = "#/reads"));
    await page.waitForTimeout(500);
    await back("Back returns from another place to the letter", letter);
    await back("Back leaves the letter", "#/ohbox");
  } finally {
    await page.close();
  }
}

export async function backStep(browser, origin) {
  await walk(browser, origin, true);
  await walk(browser, origin, false);
}

async function main() {
  const browser = await chromium.launch();
  const app = await start("web");
  try {
    await backStep(browser, app.origin);
    console.log("Back holds in the built web app");
  } finally {
    app.close();
    await browser.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
