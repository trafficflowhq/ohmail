import { createRequire } from "node:module";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readerStatesPage } from "../../../packages/app/test/states/reader-states.mjs";

/**
 * A SINGLE LETTER'S SUBJECT IN THE PHONE'S READING BAR, AT LARGE TEXT SIZES, MEASURED IN A REAL BROWSER: the hidden
 * reservation of the conversation's squares at the row's end gives up width when the bar is tight, so the subject
 * still reads whole words; it keeps its full allocation when there is room; a longer subject is not cut for it; and a
 * second message leaves the letter in place beside two full squares.
 */

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const { chromium } = require_("@playwright/test") as typeof import("@playwright/test");

type Box = { left: number; right: number; top: number; width: number; height: number };
const ORIGIN = "https://subject-room.states.invalid";
const PHONE = { width: 390, height: 844 } as const;

let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
beforeAll(async () => {
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

let body: Promise<string> | undefined;

/** The letter open from the Ohbox at a phone's width, titled and carrying the hidden reservation. */
async function openLetter(subject = "Museum itinerary", width: number = PHONE.width) {
  body ??= readerStatesPage("apps/webapp/test/stream-edge-page.tsx");
  // The subject this job names, in place of the page's own short one.
  const content = (await body).replaceAll("Short letter", subject);
  const page = await browser!.newPage({ viewport: { ...PHONE, width }, reducedMotion: "reduce" });
  await page.route("**/*", (route) =>
    route.request().url().startsWith(`${ORIGIN}/`)
      ? route.fulfill({ contentType: "text/html", body: content })
      : route.abort(),
  );
  await page.goto(`${ORIGIN}/?geometry=news&ohbox=news-0&face=mono`);
  await page.locator(".oh-sheet-title").filter({ hasText: subject }).waitFor({ timeout: 6_000 });
  return page;
}

/** The text size the product sets on the root: a zoom on the document's element. */
async function setTextSize(page: Awaited<ReturnType<typeof openLetter>>, percent: number | null) {
  await page.evaluate((p) => {
    const style = document.documentElement.style;
    if (p === null) {
      style.removeProperty("zoom");
      style.removeProperty("--ui-zoom");
    } else {
      const z = String(p / 100);
      style.setProperty("zoom", z);
      style.setProperty("--ui-zoom", z);
    }
  }, percent);
  await page.evaluate(() => document.fonts.ready);
}

const boxOf = (rect: DOMRect): Box => ({
  left: rect.left,
  right: rect.right,
  top: rect.top,
  width: rect.width,
  height: rect.height,
});

describe("a letter's subject in the phone reading bar", () => {
  it("the way back shows the whole foot of a g", async () => {
    const page = await openLetter();
    try {
      const cut = await page.evaluate(async () => {
        document.documentElement.removeAttribute("data-face");
        const word = document.querySelector<HTMLElement>(".oh-sheet-back > .oh-button > :not(.oh-icon)")!;
        word.textContent = "Settings";
        await document.fonts.ready;
        const range = document.createRange();
        range.selectNodeContents(word);
        const style = getComputedStyle(word);
        const pen = document.createElement("canvas").getContext("2d")!;
        pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        const ink = pen.measureText("Settings");
        const foot =
          range.getBoundingClientRect().bottom - ink.fontBoundingBoxDescent + ink.actualBoundingBoxDescent;
        let below = 0;
        for (let box: HTMLElement | null = word; box && !box.matches(".oh-sheet-back"); box = box.parentElement)
          if (getComputedStyle(box).overflowY !== "visible")
            below = Math.max(below, foot - box.getBoundingClientRect().bottom);
        word.textContent = "Settings ".repeat(20);
        const pill = word.parentElement!.getBoundingClientRect();
        const long = word.getBoundingClientRect();
        return {
          foot: ink.actualBoundingBoxDescent,
          below,
          cut: style.overflowX !== "visible" && style.textOverflow === "ellipsis" && word.scrollWidth > word.clientWidth,
          inside: long.left >= pill.left && long.right <= pill.right,
        };
      });
      expect(cut.foot, "the word has no foot: this case measures nothing").toBeGreaterThan(1);
      expect(cut.below, "px of the g under a cut").toBe(0);
      expect(cut, "a long way back ends in an ellipsis inside its pill").toMatchObject({ cut: true, inside: true });
    } finally {
      await page.close();
    }
  }, 60_000);

  it("at a large text size the subject's first word stands whole inside the heading", async () => {
    const page = await openLetter();
    try {
      await setTextSize(page, 150);
      const measured = await page.evaluate(() => {
        const heading = document.querySelector<HTMLElement>(".oh-sheet-title")!;
        const back = document.querySelector<HTMLElement>(".oh-sheet-back")!;
        const text = heading.firstChild as Text;
        const range = document.createRange();
        range.setStart(text, 0);
        range.setEnd(text, text.data.indexOf(" "));
        const rect = (r: DOMRect) => ({
          left: r.left,
          right: r.right,
          top: r.top,
          width: r.width,
          height: r.height,
        });
        return {
          subject: text.data,
          backText: back.textContent ?? "",
          word: [...range.getClientRects()].map(rect),
          heading: rect(heading.getBoundingClientRect()),
          back: rect(back.getBoundingClientRect()),
        };
      });
      expect(measured.subject, "the letter is not the one this case names").toBe("Museum itinerary");
      expect(measured.backText, "the way back does not name the Ohbox").toContain("Ohbox");
      expect(
        measured.word.length,
        `the first word splits over more than one line (${measured.heading.width}px of heading)`,
      ).toBe(1);
      const word = measured.word[0]!;
      expect(word.width, "the first word is wider than the heading").toBeLessThanOrEqual(
        measured.heading.width + 0.5,
      );
      expect(word.right, "the first word is clipped by the heading").toBeLessThanOrEqual(
        measured.heading.right + 0.5,
      );
      expect(word.left, "the first word overlaps Back").toBeGreaterThanOrEqual(measured.back.right - 0.5);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("at the usual size with room to spare the hidden pair keeps its full allocation beside the subject", async () => {
    const page = await openLetter();
    try {
      await setTextSize(page, null);
      const measured = await page.evaluate(() => {
        const pair = document.querySelector<HTMLElement>(
          ".oh-sheet-top .oh-readsquares[data-reserve-pair]",
        )!;
        const style = getComputedStyle(pair);
        const root = getComputedStyle(document.documentElement);
        return {
          pair: {
            left: pair.getBoundingClientRect().left,
            right: pair.getBoundingClientRect().right,
            width: pair.getBoundingClientRect().width,
          },
          titleRight: document.querySelector<HTMLElement>(".oh-sheet-title")!.getBoundingClientRect().right,
          titleWidth: document.querySelector<HTMLElement>(".oh-sheet-title")!.getBoundingClientRect().width,
          target: parseFloat(root.getPropertyValue("--oh-square-target")),
          pad: parseFloat(style.getPropertyValue("--oh-readsquares-pad")),
        };
      });
      expect(Number.isFinite(measured.target) && Number.isFinite(measured.pad), "the square tokens are unreadable").toBe(true);
      expect(
        measured.pair.width,
        "the hidden reservation did not keep its full width",
      ).toBeCloseTo(2 * (measured.target + measured.pad), 0);
      expect(measured.pair.left, "the reservation does not stand beside the subject").toBeGreaterThanOrEqual(
        measured.titleRight - 0.5,
      );
      expect(measured.titleWidth, "the subject lost its room").toBeGreaterThan(100);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("a subject of two lines is read whole on a narrow phone, the empty reservation aside", async () => {
    const page = await openLetter("Programme for the spring reading", 360);
    try {
      await setTextSize(page, null);
      const title = await page.evaluate(() => {
        const heading = document.querySelector<HTMLElement>(".oh-sheet-title")!;
        const range = document.createRange();
        range.selectNodeContents(heading);
        return {
          lines: new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size,
          right: heading.getBoundingClientRect().right,
          row: document.querySelector<HTMLElement>(".oh-sheet-top")!.getBoundingClientRect().right,
        };
      });
      expect(title.lines, "the subject is cut while the place beside it stands empty").toBeLessThanOrEqual(2);
      expect(title.right, "the subject runs out of the bar").toBeLessThanOrEqual(title.row + 0.5);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("a second message leaves the letter in place beside two full squares", async () => {
    const page = await openLetter();
    try {
      await setTextSize(page, 150);
      const before = await page.evaluate(
        () => document.querySelector<HTMLElement>("[data-reading-scroll]")!.getBoundingClientRect().top,
      );
      await page.evaluate(() => window.dispatchEvent(new Event("example-reply")));
      await vi.waitFor(async () => {
        expect(await page.locator(".oh-sheet-top [data-square]").count()).toBe(2);
      });
      const after = await page.evaluate(() => {
        const target = parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue("--oh-square-target"),
        );
        return {
          top: document.querySelector<HTMLElement>("[data-reading-scroll]")!.getBoundingClientRect().top,
          reserveGone: !document.querySelector(".oh-sheet-top .oh-readsquares[data-reserve-pair]"),
          squares: [...document.querySelectorAll<HTMLElement>(".oh-sheet-top [data-square]")].map((slot) => {
            const r = slot.getBoundingClientRect();
            return { width: r.width, height: r.height };
          }),
          target,
        };
      });
      expect(after.top, "the letter moved when the second message arrived").toBeCloseTo(before, 1);
      expect(after.reserveGone, "the hidden reservation stayed behind the real squares").toBe(true);
      for (const square of after.squares) {
        expect(square.width, "a square lost its tap target").toBeGreaterThanOrEqual(after.target - 0.5);
        expect(square.height, "a square lost its tap target").toBeGreaterThanOrEqual(after.target - 0.5);
      }
    } finally {
      await page.close();
    }
  }, 60_000);
});