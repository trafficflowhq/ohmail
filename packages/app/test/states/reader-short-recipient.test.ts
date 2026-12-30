/**
 * THE FOLDED "TO YOU" IN THE NARROW POINTER HEAD, IN A REAL BROWSER over the reader's states page: at a narrow
 * window the own word stands whole on one line inside its own box, the details control keeps clear of the stamp and
 * the recipient and still opens the details, a long word no line can hold stays inside the head, a full field of
 * recipients keeps its disclosure, and in the roomy head the word and the details still share one line. Served on a
 * routed origin: nothing leaves the machine.
 */
import type { Page } from "@playwright/test";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openReaderPage } from "./reader-pages.js";

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const { chromium } = require_("@playwright/test") as typeof import("@playwright/test");

let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;

beforeAll(async () => {
  browser = await chromium.launch({ headless: process.env.OHMAIL_READER_HEADED !== "1" });
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

type Box = { x: number; y: number; width: number; height: number };
const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
/** Two boxes stand on one line when their vertical spans meet. */
const sharesLine = (a: Box, b: Box) => a.y < b.y + b.height && b.y < a.y + a.height;

async function openHead(page: Page, query: string) {
  await openReaderPage(page, query);
  const head = page.locator('[data-conv-id="lt-kino"] .oh-messagehead').first();
  await head.waitFor();
  /* The word is measured in the design's own typeface, so the fonts must have arrived first. */
  await page.evaluate(() => document.fonts.ready);
  return head;
}

describe("the folded own recipient in the reader head", () => {
  it("keeps the short own word whole on one line in the narrow pointer head", async () => {
    const page = await browser!.newPage({
      viewport: { width: 720, height: 480 },
      reducedMotion: "reduce",
    });
    try {
      const head = await openHead(page, "viewport&screen=reading&lang=en&open=lt-kino");
      const root = page.locator("html");
      expect(await root.getAttribute("data-device")).toBe("fold");
      expect(await root.getAttribute("data-touch")).toBe("0");
      const headBox = (await head.boundingBox())!;
      expect(headBox.width, "the head is not the narrow one this case is about").toBeLessThanOrEqual(340);
      expect(await head.locator(".oh-messagehead-stamp").textContent()).toMatch(/yesterday/i);
      const lines = await head.locator("[data-own]").evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
      });
      expect(lines.length, "the own word stands on more than one line").toBe(1);
      const ownBox = (await head.locator("[data-own]").boundingBox())!;
      expect(lines[0]!.height).toBeLessThanOrEqual(ownBox.height + 1);
      expect(lines[0]!.x).toBeGreaterThanOrEqual(ownBox.x - 1);
      expect(lines[0]!.x + lines[0]!.width).toBeLessThanOrEqual(ownBox.x + ownBox.width + 1);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("keeps the details control whole and clear of the stamp and the recipient, and bounds a long word", async () => {
    const page = await browser!.newPage({
      viewport: { width: 720, height: 480 },
      reducedMotion: "reduce",
    });
    try {
      const head = await openHead(page, "viewport&screen=reading&lang=en&open=lt-kino");
      const headBox = (await head.boundingBox())!;
      const details = head.locator("button[data-details]").first();
      await details.waitFor();
      const detailsBox = (await details.boundingBox())!;
      const stampBox = (await head.locator(".oh-messagehead-stamp").boundingBox())!;
      const ownBox = (await head.locator("[data-own]").boundingBox())!;
      expect(overlaps(detailsBox, stampBox), "the details control covers the stamp").toBe(false);
      expect(overlaps(detailsBox, ownBox), "the details control covers the recipient").toBe(false);
      expect(detailsBox.x + detailsBox.width).toBeLessThanOrEqual(headBox.x + headBox.width + 1);
      /* A word no line can hold takes the ellipsis inside its share instead of leaving the head. */
      await head.locator("[data-own]").evaluate((el) => {
        el.textContent = "averyveryverylongunbrokenaddress@studio.example";
      });
      const personBox = (await head.locator("[data-own]").boundingBox())!;
      expect(personBox.x + personBox.width).toBeLessThanOrEqual(headBox.x + headBox.width + 1);
      await details.click();
      await head.locator(".oh-messagehead-lines").waitFor();
      expect(await head.locator(".oh-messagehead-to").textContent()).toContain("@");
    } finally {
      await page.close();
    }
  }, 60_000);

  it("keeps every named recipient inside the head and their disclosure pressable", async () => {
    const page = await browser!.newPage({
      viewport: { width: 720, height: 480 },
      reducedMotion: "reduce",
    });
    try {
      const head = await openHead(page, "viewport&screen=reading&lang=en&open=lt-kino&manyRecipients");
      const headBox = (await head.boundingBox())!;
      const people = head.locator(".oh-messagehead-to .oh-messagehead-person");
      const count = await people.count();
      expect(count, "the full field draws no recipient").toBeGreaterThan(1);
      for (let i = 0; i < count; i++) {
        const box = (await people.nth(i).boundingBox())!;
        expect(box.x + box.width).toBeLessThanOrEqual(headBox.x + headBox.width + 1);
      }
      const disclosure = head.locator("[data-details]").first();
      await disclosure.click();
      await head.locator(".oh-messagehead-lines").waitFor();
    } finally {
      await page.close();
    }
  }, 60_000);

  it("keeps the short recipient and the details on one line in the roomy head", async () => {
    const page = await browser!.newPage({
      viewport: { width: 1440, height: 900 },
      reducedMotion: "reduce",
    });
    try {
      const head = await openHead(page, "viewport&screen=reading&lang=en&open=lt-kino");
      expect(await page.locator("html").getAttribute("data-device")).toBe("desktop");
      const ownBox = (await head.locator("[data-own]").boundingBox())!;
      const detailsBox = (await head.locator("button[data-details]").first().boundingBox())!;
      expect(sharesLine(ownBox, detailsBox), "the recipient and the details no longer share the line").toBe(
        true,
      );
    } finally {
      await page.close();
    }
  }, 60_000);
});
