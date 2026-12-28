/**
 * THE RING OF A DOWNLOAD WITH NO KNOWN SIZE: its quarter turns round while the size is unknown. Under a
 * reduction request — the app's own stamp or the system's — the turn yields to a pulse: the same arc
 * breathing in place, nothing that travels.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { launch } from "../../../test/compare/render.mjs";

const ROOT = process.cwd();
const require_ = createRequire(resolve(ROOT, "package.json"));
const { chromium } = require_("@playwright/test") as typeof import("@playwright/test");

const TOKENS = readFileSync(resolve(ROOT, "packages/tokens/src/design/motion.css"), "utf8");
const SHEET = readFileSync(resolve(ROOT, "packages/ui/src/base/Feedback/notice-split.css"), "utf8");

/** One window and one page, both closed whatever the case does. */
async function withPage(run: (page: import("@playwright/test").Page) => Promise<void>): Promise<void> {
  const browser = await launch(chromium);
  try {
    await run(await browser.newPage());
  } finally {
    await browser.close();
  }
}

/** A page with two rings: the first with no size known (its quarter turns), the second with one known. */
async function open(ring: import("@playwright/test").Page): Promise<void> {
  await ring.setContent(
    `<!doctype html><html><head><style>${TOKENS}</style><style>${SHEET}</style></head>` +
      `<body><div class="oh-root">` +
      `<span class="oh-split-ring" data-unknown><svg class="oh-split-drawing" viewBox="0 0 36 36"></svg></span>` +
      `<span class="oh-split-ring"><svg class="oh-split-drawing" viewBox="0 0 36 36"></svg></span>` +
      `</div></body></html>`,
  );
}

/** The animation each ring's drawing runs, by name. */
async function animationNames(page: import("@playwright/test").Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(
      document.querySelectorAll<SVGElement>(".oh-split-ring > .oh-split-drawing"),
      (drawing) => getComputedStyle(drawing).animationName,
    ),
  );
}

describe("the ring whose download size is unknown", () => {
  it("turns as usual when no reduction is asked", async () => {
    await withPage(async (page) => {
      await open(page);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      expect(await animationNames(page)).toEqual(["oh-split-turn", "none"]);
    });
  }, 120_000);

  it("pulses in place under either reduction request", async () => {
    await withPage(async (page) => {
      await open(page);
      await page.evaluate(() => document.querySelector(".oh-root")!.setAttribute("data-rm", "1"));
      expect(await animationNames(page)).toEqual(["oh-split-pulse", "none"]);
      await page.evaluate(() => document.querySelector(".oh-root")!.removeAttribute("data-rm"));
      await page.emulateMedia({ reducedMotion: "reduce" });
      expect(await animationNames(page)).toEqual(["oh-split-pulse", "none"]);
    });
  }, 120_000);
});
