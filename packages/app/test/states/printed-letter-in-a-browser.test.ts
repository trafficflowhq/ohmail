/**
 * A LETTER ON PAPER: the print carries who wrote, who got it and the whole day, in dark ink in every look, and a
 * designed letter goes to paper as it was sent and takes the dark look again afterwards.
 */
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openReaderPage } from "./reader-pages.js";

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const { chromium } = require_("@playwright/test") as typeof import("@playwright/test");

let browser: Awaited<ReturnType<typeof chromium.launch>>;
beforeAll(async () => {
  browser = await chromium.launch();
}, 60_000);
afterAll(() => browser?.close());

/** The light of a colour the page computes, 0 to 255. */
const LIGHT = (selector: string) => {
  const el = document.querySelector(selector)!;
  const brush = document.createElement("canvas").getContext("2d")!;
  brush.fillStyle = getComputedStyle(el).color;
  brush.fillRect(0, 0, 1, 1);
  const [r, g, b] = brush.getImageData(0, 0, 1, 1).data;
  return Math.max(r!, g!, b!);
};
const LETTER = '.rd-letter[aria-current="true"]';

describe.each(["dark", "light"])("the open letter printed from the %s look", (scheme) => {
  it("names the writer, the readers and the whole day in dark ink", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await openReaderPage(page, `open=lt-order&screen=reading&manyRecipients&scheme=${scheme}`);
      await page.locator(`${LETTER} .oh-messagehead-stamp`).waitFor();
      await page.emulateMedia({ media: "print" });
      const printed = await page.evaluate((letter) => {
        const shown = (el: Element) => getComputedStyle(el).display !== "none";
        const stamp = document.querySelector(`${letter} .oh-messagehead-stamp`)!;
        return {
          to: [...document.querySelectorAll(`${letter} .oh-messagehead-to .oh-messagehead-person`)]
            .filter(shown)
            .map((el) => el.textContent),
          buttons: [...document.querySelectorAll(`${letter} [type="button"]`)].filter(
            (el) =>
              shown(el) && !el.matches("[data-sender-line], .oh-messagehead-person, .oh-messagehead-stamp"),
          ).length,
          day: shown(stamp) ? getComputedStyle(stamp, "::after").content : "",
          clock: shown(stamp.querySelector("time")!),
        };
      }, LETTER);
      expect(printed.to).toEqual(expect.arrayContaining(["Robin Beck", "and 2 others"]));
      expect(printed.day, "the day with its year").toContain("4 Nov 2026");
      expect(printed.clock, "the short form beside it").toBe(false);
      expect(printed.buttons, "the app's own buttons").toBe(0);
      for (const part of [".oh-messagehead-stamp", ".oh-messagehead-person", ".oh-message"])
        expect(await page.evaluate(LIGHT, `${LETTER} ${part}`), part).toBeLessThan(90);
    } finally {
      await page.close();
    }
  }, 60_000);
});

it("prints a designed letter as it was sent, and shows it dark again afterwards", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await openReaderPage(page, "open=lt-order&screen=reading&winter=plain&scheme=dark");
    const dark = () =>
      page.evaluate(
        (letter) =>
          document
            .querySelector<HTMLIFrameElement>(`${letter} iframe`)
            ?.contentDocument?.documentElement.hasAttribute("data-ohmail-dark") ?? null,
        LETTER,
      );
    await expect.poll(dark, { timeout: 10_000 }).toBe(true);
    // The letter is built dark; it listens for the print once its own document has loaded and is measured.
    await page.locator(`${LETTER} [data-own-end]`).waitFor({ state: "attached" });
    await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
    expect(await dark()).toBe(false);
    await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
    expect(await dark()).toBe(true);
  } finally {
    await page.close();
  }
}, 60_000);
