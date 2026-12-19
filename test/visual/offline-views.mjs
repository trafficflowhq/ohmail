// Run against a production web build. Exercise the actual split imports with
// both the network and the browser cache unavailable after the two idle passes.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "@playwright/test";
import { hostServer, open, sample } from "./launch-bytes.mjs";
import { viewReady } from "./guard.mjs";

const browser = await chromium.launch();
const server = await hostServer("web", process.argv[2] ?? ".");
try {
  const page = await open(browser, server.origin, "web");
  page.setDefaultTimeout(5000);
  const launch = await sample(page, "web", server.origin);
  await delay(40000);
  const sizes = await page.evaluate(() => {
    const scripts = performance.getEntriesByType("resource").filter((e) => new URL(e.name).pathname.endsWith(".js"));
    return {
      decoded: scripts.reduce((total, entry) => total + entry.decodedBodySize, 0),
      encoded: scripts.reduce((total, entry) => total + entry.encodedBodySize, 0),
      files: scripts.length,
    };
  });
  console.log("JavaScript at launch and after idle", launch.decoded, launch.encoded, sizes);
  const session = await page.context().newCDPSession(page);
  await session.send("Network.enable");
  await session.send("Network.setCacheDisabled", { cacheDisabled: true });
  await page.context().setOffline(true);
  const missed = [];
  page.on("request", (request) => {
    if (["script","stylesheet"].includes(request.resourceType())) missed.push(request.resourceType());
  });
  const route = async (path) => page.evaluate((value) => {location.hash = "#/" + value;}, path);
  async function check(name, selector) {
    await page.locator(selector).first().waitFor();
    await page.waitForFunction(viewReady, name);
    assert.equal(await page.locator(".view-fail-card").count(), 0, name);
    assert.deepEqual(missed, [], name);
    console.log("offline", name);
  }
  await route("ohbox/m/ohbox");
  await page.getByText("See you in the workshop for ohbox.", {exact:false}).first().waitFor();
  await page.locator('button[data-id="reply"]:visible').first().click();
  await check("reply", '[contenteditable="true"]');
  await page.keyboard.press("Escape");
  await route("compose");
  await check("compose", ".oh-composer-foot");
  await route("cal/week");
  await check("calendar", ".cw-week");
  await route("settings");
  const menu = '[data-settings-menu=""] .oh-row[data-id]';
  await check("settings", menu);
  const ids = await page.locator(menu).evaluateAll((nodes) => nodes.map((node) => node.dataset.id));
  assert(ids.includes("general"));
  for (const id of ids) {
    await page.locator(menu + '[data-id="' + id + '"]').click();
    await page.waitForFunction((wanted) => location.hash.split("?")[0].endsWith("/" + wanted), id);
    await check("settings-" + id, ".oh-settingshead-title");
  }
  await route("first-run/add");
  await check("first-run", ".mbx-run");
} finally {
  server.close();
  await browser.close();
}
