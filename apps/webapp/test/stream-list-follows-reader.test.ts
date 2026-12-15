/**
 * READING THROUGH NEWS, IN REAL ENGINES: as the reading column scrolls, the list's highlight follows the letter at the
 * reading line, one letter after the other, and never falls back to the first. Folded letters that have scrolled past
 * keep their height, so the column under the reader does not move by itself. A press on a row brings its letter up.
 */
import { existsSync } from "node:fs";
import * as pw from "@playwright/test";
import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readerStatesPage } from "../../../packages/app/test/states/reader-states.mjs";

const ORIGIN = "https://stream-follow.states.invalid";
let html: string;

beforeAll(async () => {
  html = await readerStatesPage("apps/webapp/test/stream-follow-page.tsx");
}, 120_000);

async function open(browser: Browser, receipts = false): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
  await page.goto(receipts ? `${ORIGIN}/?receipts` : `${ORIGIN}/`);
  try {
    await page.locator("[data-stream-item]").first().waitFor({ timeout: 10_000 });
  } catch {
    throw new Error(`the News stream did not draw: ${errors.join(" | ")}`);
  }
  await page.waitForTimeout(600);
  return page;
}

/** The letter at the reading line, the highlighted row, and the folded letters drawn with no height. */
function look(page: Page, receipts = false) {
  return page.evaluate((label) => {
    const region = document.querySelector(`[role="region"][aria-label="${label} stream"]`)!;
    const port = (region.matches("[data-reading-scroll]") ? region : region.querySelector("[data-reading-scroll]"))!;
    const top = port.getBoundingClientRect().top;
    let reading: string | null = null;
    const flat: string[] = [];
    for (const card of document.querySelectorAll<HTMLElement>("[data-stream-window-item]")) {
      const box = card.getBoundingClientRect();
      if (box.height < 1) flat.push(card.dataset.streamWindowItem!);
      if (box.top - top <= 90) reading = card.dataset.streamWindowItem!;
    }
    const row = document.querySelector('[role=list] .oh-row-open[aria-current="true"]');
    return { reading, highlighted: row?.getAttribute("aria-label") ?? null, flat, scrollTop: port.scrollTop };
  }, receipts ? "Receipts" : "News");
}

const issue = (id: string | null): number => (id === null ? -1 : Number(id.replace(/^news-/, "")));
const issueOf = (label: string | null): number => Number(/Issue (\d+)/.exec(label ?? "")?.[1] ?? -1);

const ENGINES = [["chromium", pw.chromium], ["firefox", pw.firefox]] as const;
for (const [name, engine] of ENGINES) {
  describe.runIf(existsSync(engine.executablePath()))(`${name}: the News list follows the reader`, () => {
    let browser: Browser | null = null;
    beforeAll(async () => {
      browser = await engine.launch({ executablePath: engine.executablePath() });
    }, 120_000);
    afterAll(async () => {
      await browser?.close();
    });

    it("scrolling the reader moves the highlight letter by letter, never back to the first", async () => {
      const page = await open(browser!);
      try {
        const first = await page.locator("[data-stream-item]").first().boundingBox();
        await page.mouse.move(first!.x + first!.width / 2, first!.y + 120);
        const seen: Awaited<ReturnType<typeof look>>[] = [];
        for (let step = 0; step < 24; step++) {
          await page.mouse.wheel(0, 120);
          await page.waitForTimeout(160);
          seen.push(await look(page));
        }
        await page.waitForTimeout(400);
        const last = await look(page);
        const trail = JSON.stringify(seen.map((s) => [s.scrollTop, s.reading, issueOf(s.highlighted)]));
        expect(seen.flatMap((s) => s.flat), `folded letters drew with no height: ${trail}`).toEqual([]);
        for (let i = 1; i < seen.length; i++)
          expect(issueOf(seen[i]!.highlighted), `the highlight went back: ${trail}`).toBeGreaterThanOrEqual(
            issueOf(seen[i - 1]!.highlighted),
          );
        expect(issue(last.reading), trail).toBeGreaterThanOrEqual(4);
        expect(issueOf(last.highlighted), trail).toBe(issue(last.reading));
      } finally {
        await page.close();
      }
    }, 90_000);

    it("centres the pressed News letter and keeps its highlight", async () => {
      const page = await open(browser!);
      try {
        await page.getByRole("button", { name: /Issue 9$/ }).locator("xpath=parent::*[@data-listing]").click();
        const offset = () => page.locator('[data-stream-window-item="news-9"]').evaluate((node) => {
          const port = node.closest("[data-reading-scroll]")!;
          const box = node.getBoundingClientRect();
          return box.top + box.height / 2 - port.getBoundingClientRect().top - port.clientHeight / 2;
        });
        await expect.poll(async () => Math.abs(await offset())).toBeLessThanOrEqual(1);
        const state = await look(page);
        expect(state.flat).toEqual([]);
        expect(issueOf(state.highlighted)).toBe(9);
      } finally {
        await page.close();
      }
    }, 90_000);

    // Round 3362 lands a pressed letter in the middle of the reader in Receipts as in News, not at its top.
    it("centres the pressed Receipts letter and keeps its highlight", async () => {
      const page = await open(browser!, true);
      try {
        await page.getByRole("button", { name: /Issue 9$/ }).locator("xpath=parent::*[@data-listing]").click();
        const offset = () => page.locator('[data-stream-window-item="news-9"]').evaluate((node) => {
          const port = node.closest("[data-reading-scroll]")!;
          const box = node.getBoundingClientRect();
          return box.top + box.height / 2 - port.getBoundingClientRect().top - port.clientHeight / 2;
        });
        await expect.poll(async () => Math.abs(await offset())).toBeLessThanOrEqual(1);
        const state = await look(page, true);
        expect(state.flat).toEqual([]);
        expect(issueOf(state.highlighted)).toBe(9);
      } finally {
        await page.close();
      }
    }, 90_000);
  });
}
