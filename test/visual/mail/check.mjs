import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import { build } from "esbuild";
import { cases, picture, textContrast, fixedPage, ready, still } from "./picture.mjs";

const { looks } = JSON.parse(
  readFileSync(new URL("reference.json", import.meta.url), "utf8"),
  (key, value) => (key === "pixels" ? value.split(" ").map(Number) : value),
);
const { outputFiles } = await build({
  entryPoints: {
    parts: "packages/ui/test/compare/mail-layout.tsx",
    sync: "apps/webapp/test/frame/pull-activity-page/entry.tsx",
  },
  outdir: "out",
  write: false,
  bundle: true,
  platform: "browser",
  conditions: ["ohmail-source"],
  jsx: "automatic",
  loader: { ".woff": "dataurl", ".woff2": "dataurl" },
  alias: { "next-intl": resolve("apps/webapp/test/editor-feel/intl-shim.mjs") },
  banner: { js: "window.process = window.process || { env: {} };" },
  define: { "process.env.NODE_ENV": '"production"' },
});
const file = (name) => outputFiles.find((o) => o.path.endsWith("/" + name)).text;

async function inline(node, ...selectors) {
  const measurements = await node.evaluate(
    (root, selectors) =>
      selectors.map((selector) => {
        const element = root.querySelector(selector);
        if (!element?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null;
        const box = element.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(element);
        const rects = [...range.getClientRects()].filter((r) => r.width > 1);
        return { mid: box.y + box.height / 2, width: box.width, lines: rects.map((r) => r.y + r.height / 2) };
      }),
    selectors,
  );
  for (const [index, item] of measurements.entries()) {
    assert(item && item.width > 1, `${selectors[index]} hidden`);
    assert(
      Math.abs(item.mid - measurements[0].mid) <= 4,
      `${selectors[index]} off line by ${Math.round(item.mid - measurements[0].mid)}px`,
    );
    assert(
      item.lines.every((y) => Math.abs(y - item.mid) <= 4),
      selectors[index] + " wrapped",
    );
  }
}

async function stacked(card, selectors) {
  const boxes = await card.evaluate(
    (root, selectors) =>
      selectors.map((selector) => {
        const box = root.querySelector(selector)?.getBoundingClientRect();
        return box && { top: box.top, bottom: box.bottom, width: box.width };
      }),
    selectors,
  );
  for (const [i, box] of boxes.entries()) {
    assert(box && box.width > 1 && box.bottom > box.top, selectors[i] + " missing");
    if (i) assert(box.top >= boxes[i - 1].bottom - 1, selectors[i] + " overlaps the preceding line");
  }
}

const digest = createHash("sha256");
const browser = await chromium.launch();
try {
  const page = await fixedPage(browser);
  page.setDefaultTimeout(10000);
  for (const { width, lang, scheme, device, id } of cases()) {
    const reference = looks[id];
    let worst = 0;
    await page.setViewportSize({ width, height: 900 });
    async function draw(bundle, mode = "download") {
      await page.mouse.move(width - 1, 899);
      const html = `<!doctype html><html lang="${lang}" class="oh-root" data-face="paper" data-scheme="${scheme}" data-device="${device}" data-touch="${device === "phone" ? 1 : 0}" data-icons="1" data-rm="1"><body style="margin:0;background:var(--sheet)">
   <div id="parts"></div><div id="app" style="width:${device === "phone" ? width : 232}px"></div></body></html>`;
      await page.unrouteAll();
      await page.route("**/*", (route) =>
        route.request().isNavigationRequest()
          ? route.fulfill({ contentType: "text/html", body: html })
          : route.abort(),
      );
      await page.goto("https://app.ohmail.test/?" + mode);
      await page.mouse.move(width - 1, 899);
      await page.addStyleTag({ content: file(bundle + ".css") });
      await page.addStyleTag({
        content: `${still}section{width:${reference.ohbox.width}px}#reader{width:${Math.max(358, reference.head.width)}px}`,
      });
      await page.addScriptTag({ content: file(bundle + ".js") });
      await page
        .locator(bundle === "parts" ? ".oh-row" : mode === "unknown" ? ".oh-sync-track" : ".oh-sync-fill")
        .first()
        .waitFor();
      await ready(page);
    }
    async function check(name, node, ...selectors) {
      try {
        if (selectors.length) await inline(node, ...selectors);
        const actual = await picture(node);
        digest.update(JSON.stringify([id, name, actual]));
        const expected = reference[name];
        // The phone header uses the large touch target. Keep its full padding in the picture.
        if (device === "phone" && name === "rail") {
          assert.equal(
            await node.evaluate((el) => parseFloat(getComputedStyle(el).getPropertyValue("--h-l"))),
            48,
          );
          assert.equal(await node.evaluate((el) => el.offsetHeight), 48, "phone sync touch target");
        } else if (name === "head" || name === "card")
          assert(
            actual.height <= expected.height + 1,
            `height ${actual.height}px exceeds ${expected.height}px`,
          );
        else
          assert(
            Math.abs(actual.height - expected.height) <= 2,
            `height ${actual.height}px differs from ${expected.height}px`,
          );
        if (["ohbox", "news", "screener"].includes(name)) {
          assert(
            textContrast(actual) >= textContrast(expected) / 3,
            "too little contrast across the sender and subject",
          );
        }
        const difference =
          actual.pixels.reduce(
            (sum, value, i) => sum + (i % 3 === 0 ? 1 : 0.5) * Math.abs(value - expected.pixels[i]),
            0,
          ) /
          (actual.pixels.length / 3);
        worst = Math.max(worst, difference);
        // Rows with different avatars and actions have the most local variation.
        const tolerance = name.startsWith("ohbox") || name === "rail" ? 28 : 22;
        assert(difference <= tolerance, `picture difference ${difference.toFixed(2)} exceeds ${tolerance}`);
      } catch (error) {
        throw Error(id + " " + name + " " + error.message);
      }
    }
    await draw("parts");
    for (const name of ["ohbox", "news", "screener"]) {
      const rows = page.locator("#" + name + " > *");
      const pair = [".oh-row-who", ".oh-row-address"];
      const paint = () =>
        rows
          .first()
          .locator(".oh-row")
          .evaluate((el) => getComputedStyle(el).backgroundColor);
      await check(name, rows.first(), ...pair);
      if (name === "screener") continue;
      const resting = await paint();
      await check(name + "Selected", rows.nth(1), ...pair);
      await rows.first().hover();
      await check(name + "Hover", rows.first(), ...pair);
      assert.notEqual(await paint(), resting, id + " " + name + " has no hover feedback");
      await page.mouse.move(width - 1, 899);
    }
    const head = page.locator(".oh-messagehead");
    // This specimen omits the extra recipient line of the reference letter.
    const limit = device === "phone" ? 94 : 69;
    const box = await head.boundingBox();
    assert(box && box.height <= limit, id + " marked header exceeds " + limit + "px");
    await check(
      "head",
      head,
      ".oh-messagehead-mark",
      ".oh-messagehead-mark > .oh-icon",
      ".oh-messagehead-mark button",
      ".oh-messagehead-delivery",
    );
    await check(
      "chip",
      page.locator(".oh-recipients-person"),
      ".oh-recipients-name",
      ".oh-recipients-off",
      ...(device === "desktop" ? [".oh-recipients-address"] : []),
    );

    const rail = page.locator(device === "phone" ? ".oh-sync-phone" : ".oh-sync-rail");
    const counter = lang === "de" ? "138 von 326" : "138 of 326";
    async function checkRail(text, track = ".oh-sync-meter") {
      const label = rail.locator(".oh-railentry-name");
      assert.equal(await label.innerText(), text, id + " sync label");
      await inline(rail, ".oh-railentry-sign", track, ".oh-railentry-name");
      const sizes = await rail.evaluate((root, selector) => {
        const icon = root.querySelector(".oh-railentry-sign").getBoundingClientRect();
        const bar = root.querySelector(selector).getBoundingClientRect();
        const name = root.querySelector(".oh-railentry-name");
        const rect = name.getBoundingClientRect();
        return {
          width: root.offsetWidth,
          fits: name.scrollWidth <= name.clientWidth && root.scrollWidth <= root.clientWidth,
          ordered: icon.right <= bar.left && bar.right <= rect.left,
          bar: bar.width,
        };
      }, track);
      if (device === "desktop") assert.equal(sizes.width, 232, id + " rail width");
      assert(
        sizes.fits && sizes.ordered && sizes.bar >= 12,
        id + " sync progress clipped or out of order " + JSON.stringify(sizes),
      );
    }
    await draw("sync");
    await checkRail(counter);
    await check("rail", rail);
    await page.getByRole("button", { name: lang === "de" ? "Synchronisierung" : "Sync activity" }).click();
    const card = page.getByRole("dialog");
    await card.locator(".sync-download .oh-sync-fill").waitFor();
    await card.locator(".sync-live").waitFor();
    await card.locator(".sync-elapsed").waitFor();
    await ready(page);
    // The per-mailbox bar replaced the visible aggregate. The summary remains for assistive technology.
    await stacked(card, [
      ".sync-entry:has(.sync-download)",
      ".sync-entry:has(.sync-live)",
      ".sync-entry:has(.sync-elapsed)",
      ".sync-footer",
    ]);
    const downloading = card.locator(".sync-entry:has(.sync-download)");
    await inline(downloading, ".sync-name", ".oh-sync-meter", ".sync-download > span:last-child");
    assert.equal(await downloading.locator(".sync-download").innerText(), counter, id + " card counter");
    await inline(card, ".sync-pull", ".sync-more");
    for (const part of [rail, downloading]) {
      const ratio = await part
        .locator(".oh-sync-meter")
        .evaluate(
          (el) =>
            el.querySelector(".oh-sync-fill").getBoundingClientRect().width /
            el.getBoundingClientRect().width,
        );
      assert(Math.abs(ratio - 138 / 326) < 0.01, id + " incorrect progress");
    }
    await check("card", card);
    if (device === "desktop") {
      await draw("sync", "loading");
      await checkRail(lang === "de" ? "12.400 von 31.000" : "12,400 of 31,000");
      await draw("sync", "unknown");
      await checkRail(lang === "de" ? "Mails werden geladen" : "Loading mail", ".oh-sync-track");
    }
    console.log(id, "11 pictures, largest difference", worst.toFixed(2));
  }
  console.log("Picture digest", digest.digest("hex"));
} finally {
  await browser.close();
}
