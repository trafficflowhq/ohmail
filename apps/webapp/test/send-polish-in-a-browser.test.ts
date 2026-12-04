/**
 * THE SENDING EXPERIENCE'S FINISH, IN A REAL BROWSER: the send frames' harness (`send-frames/harness.tsx`, the real
 * shell over a memory mirror with the app's stylesheets) bundled and run in Chromium.
 *
 * - News at a desk's width: the message the panel acts on wears the marker on its sheet's edge, level with the
 *   sender, and the marker goes with the sheet; it leaves one message and comes up on the next with a fade. The
 *   raised sheet's shadow is whole at the column's sides and top, folded or open.
 * - A docked reply: the conversation runs on under the reply's top edge, with no gap between them.
 * - A phone: the subject stands in the bar beside the way back, at 390 and 360 px, in English and German.
 * - A phone's docked reply: where Discard is the only verb beside Send it stands beside Send, and no More is drawn.
 */
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import readerEn from "../../../packages/app/messages/reader.en.json" with { type: "json" };
import readerDe from "../../../packages/app/messages/reader.de.json" with { type: "json" };
import writeEn from "../../../packages/app/messages/write.en.json" with { type: "json" };
import writeDe from "../../../packages/app/messages/write.de.json" with { type: "json" };
import frameEn from "../../../packages/app/messages/frame.en.json" with { type: "json" };
import frameDe from "../../../packages/app/messages/frame.de.json" with { type: "json" };

const ROOT = process.cwd();
const require_ = createRequire(resolve(ROOT, "package.json"));
const { chromium } = require_("@playwright/test") as typeof import("@playwright/test");
type Browser = Awaited<ReturnType<typeof chromium.launch>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".png": "image/png",
};
const SUBJECT = /Glaze delivery for the December evening/;
const WORDS = {
  en: { reader: readerEn.reader, write: writeEn.write, more: frameEn.frame.dock.more },
  de: { reader: readerDe.reader, write: writeDe.write, more: frameDe.frame.dock.more },
};

let browser: Browser | null = null;
let server: Server | null = null;
let base = "";
let out = "";

beforeAll(async () => {
  out = mkdtempSync(join(tmpdir(), "ohmail-send-polish-"));
  execFileSync(process.execPath, [join(ROOT, "apps/webapp/test/send-frames/build-harness.mjs"), "--out", out], {
    cwd: ROOT,
    stdio: "ignore",
  });
  server = createServer((req, res) => {
    const path = resolve(out, `.${new URL(req.url ?? "/", "http://x").pathname.replace(/\/$/, "/index.html")}`);
    if (!path.startsWith(out) || !existsSync(path)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": TYPES[extname(path)] ?? "application/octet-stream" });
    res.end(readFileSync(path));
  });
  await new Promise<void>((ready) => server!.listen(0, "127.0.0.1", ready));
  const at = server.address();
  base = `http://127.0.0.1:${typeof at === "object" && at ? at.port : 0}/`;
  browser = await chromium.launch();
}, 240_000);

afterAll(async () => {
  await browser?.close();
  await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
  if (out) rmSync(out, { recursive: true, force: true });
});

async function open(width: number, height: number, lang: "en" | "de" = "en", scheme: "light" | "dark" = "light"): Promise<Page> {
  const touch = width < 600;
  const context = await browser!.newContext({
    viewport: { width, height },
    hasTouch: touch,
    isMobile: touch,
    colorScheme: scheme,
    locale: lang === "de" ? "de-CH" : "en-GB",
    timezoneId: "Europe/Zurich",
  });
  const page = await context.newPage();
  await page.goto(`${base}?lang=${lang}&scheme=${scheme}#/ohbox`);
  await page.waitForFunction(() => (window as unknown as { __sf?: { ready?: boolean } }).__sf?.ready === true);
  await page.waitForTimeout(600);
  return page;
}

/** The stream as it stands: its column's measures and each card's heading and top, below the column's top. */
/** The design's marker line, in px below the column's top, for a column scrolled to `top`. */
function markerLine(top: number, height: number, scrollHeight: number): number {
  const left = Math.max(0, scrollHeight - height) - top;
  const down = Math.min(1, top / (height / 3));
  const end = left < height ? 1 - left / height : 0;
  return height * (0.12 + 0.21 * down + 0.57 * end);
}

async function streamNow(page: Page) {
  return page.evaluate(() => {
    const region = document.querySelector<HTMLElement>('[role="region"][aria-label="News stream"]')!;
    const scroller = region.querySelector<HTMLElement>("[data-reading-scroll]")!;
    const top = scroller.getBoundingClientRect().top;
    const cards = [...scroller.querySelectorAll<HTMLElement>("[data-stream-item]")].map((card) => ({
      heading: card.querySelector("h2")?.textContent ?? "",
      top: card.getBoundingClientRect().top - top,
      marked: card.hasAttribute("data-marked"),
    }));
    const highlighted = document.querySelector('[role="listbox"] [role="option"][aria-selected="true"]');
    return {
      scrollTop: scroller.scrollTop,
      height: scroller.clientHeight,
      scrollHeight: scroller.scrollHeight,
      cards,
      highlighted: highlighted?.getAttribute("aria-label") ?? highlighted?.textContent ?? "",
    };
  });
}

describe("News at a desk's width: the panel's message, its marker and its shadow", () => {
  it("the marker slides with the design's line, at the sender, and moves on with a fade; the list keeps its own line", async () => {
    const page = await open(1440, 900);
    try {
      await page.evaluate(() => (window as unknown as { __sf: { go: (h: string) => void } }).__sf.go("#/reads"));
      await page.waitForTimeout(900);
      const port = page.locator("[data-reading-scroll]").first();
      await port.hover();
      const before = await streamNow(page);
      expect(before.cards.length).toBeGreaterThanOrEqual(4);
      /* The third card a quarter of the way down: past the design's line once scrolled, far below the stream's 90 px. */
      const third = before.cards[2]!;
      await page.mouse.wheel(0, Math.round(third.top - before.height / 4));
      await page.waitForTimeout(900);
      const now = await streamNow(page);
      const line = markerLine(now.scrollTop, now.height, now.scrollHeight);
      const atLine = [...now.cards].reverse().find((c) => c.top <= line) ?? now.cards[0]!;
      const atStream = [...now.cards].reverse().find((c) => c.top <= 90) ?? now.cards[0]!;
      expect(atLine.heading, "control: the two lines fall on different messages").not.toBe(atStream.heading);
      expect(now.cards.filter((c) => c.marked).map((c) => c.heading)).toEqual([atLine.heading]);
      /* The list's highlight, the keys and the read rule keep the stream's own line. */
      expect(now.highlighted).toContain(atStream.heading);
      const marker = await page.evaluate(() => {
        const card = document.querySelector<HTMLElement>("[data-marked]")!;
        const next = card
          .closest("[data-stream-window-item]")!
          .nextElementSibling!.querySelector<HTMLElement>("[data-stream-item]")!;
        const mark = getComputedStyle(card, "::before");
        const rest = getComputedStyle(next, "::before");
        return {
          position: mark.position,
          top: mark.top,
          opacity: mark.opacity,
          transition: mark.transitionProperty,
          resting: { content: rest.content, opacity: rest.opacity },
        };
      });
      /* On the sheet's edge, level with the sender, going with the sheet, never held at
         the column's edge; the next message holds its marker unseen, to come up on it with a fade. */
      expect(marker.position).toBe("absolute");
      expect(marker.top).toBe("24px");
      expect(marker.opacity).toBe("1");
      expect(marker.transition).toMatch(/opacity/);
      expect(marker.transition).toMatch(/transform/);
      expect(marker.resting).toEqual({ content: '""', opacity: "0" });
    } finally {
      await page.context().close();
    }
  }, 90_000);

  for (const scheme of ["light", "dark"] as const) {
    it(`keeps the raised sheet's shadow whole at the column's sides and top (${scheme})`, async () => {
      const page = await open(1440, 900, "en", scheme);
      try {
        for (const place of ["#/reads", "#/receipts"]) {
          await page.evaluate((h) => (window as unknown as { __sf: { go: (h: string) => void } }).__sf.go(h), place);
          await page.waitForTimeout(900);
          const room = await page.evaluate(() => {
            const card = document.querySelector<HTMLElement>("[data-marked]")!;
            const sheet = card.querySelector<HTMLElement>(".oh-message")!;
            const scroller = card.closest<HTMLElement>("[data-reading-scroll]")!;
            scroller.scrollTop = 0;
            const s = scroller.getBoundingClientRect();
            const c = sheet.getBoundingClientRect();
            const clip = getComputedStyle(card);
            return {
              left: c.left - s.left,
              right: s.right - c.right,
              top: c.top - s.top,
              clipMargin: clip.contentVisibility === "auto" ? parseFloat(clip.overflowClipMargin) || 0 : Infinity,
            };
          });
          /* The lift reaches 12 px at a sheet's sides and 8 px over it in the darker scheme: the column holds both. */
          expect(room.left, `${place}: room at the left`).toBeGreaterThanOrEqual(12);
          expect(room.right, `${place}: room at the right`).toBeGreaterThanOrEqual(12);
          expect(room.top, `${place}: room over the first sheet`).toBeGreaterThanOrEqual(8);
          expect(room.clipMargin, `${place}: a folded sheet paints its shadow`).toBeGreaterThanOrEqual(24);
        }
      } finally {
        await page.context().close();
      }
    }, 90_000);
  }
});

describe("a docked reply: the conversation runs on under it", () => {
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    it(`at ${width} px the reading column reaches under the reply's top edge, no gap between them`, async () => {
      const page = await open(width, height);
      try {
        await page.getByRole("option", { name: SUBJECT }).first().click();
        await page.waitForTimeout(600);
        await page.getByRole("button", { name: readerEn.reader.verb.reply, exact: true }).first().click();
        await page.waitForTimeout(800);
        const edge = await page.evaluate(() => {
          const composer = document.querySelector<HTMLElement>(".oh-sheet-dock .oh-composer")!;
          const scroller = composer.closest(".oh-sheet")!.querySelector<HTMLElement>("[data-reading-scroll]")!;
          return { under: scroller.getBoundingClientRect().bottom - composer.getBoundingClientRect().top };
        });
        expect(edge.under, "the conversation stops short of the reply").toBeGreaterThan(0);
      } finally {
        await page.context().close();
      }
    }, 90_000);
  }
});

describe("a phone: the subject stands beside the way back", () => {
  for (const width of [390, 360])
    for (const lang of ["en", "de"] as const)
      it(`at ${width} px in ${lang}, in the bar's row, never over the way back, never past the edge`, async () => {
        const page = await open(width, 844, lang);
        try {
          await page.getByRole("option", { name: SUBJECT }).first().click();
          await page.waitForTimeout(800);
          /* The way back is named for the place it returns to. */
          const back = page.getByRole("button", { name: "Ohbox", exact: true }).first();
          const heading = page.getByRole("heading", { name: SUBJECT, level: 2 }).first();
          const b = (await back.boundingBox())!;
          const h = (await heading.boundingBox())!;
          expect(h.y, "the subject starts below the way back").toBeLessThan(b.y + b.height);
          expect(h.x, "the subject runs over the way back").toBeGreaterThanOrEqual(b.x + b.width);
          expect(h.x + h.width).toBeLessThanOrEqual(width);
          /* One subject over the letters, the bar's: the head under the bar no longer repeats it. */
          const over = await page.evaluate(() => document.querySelectorAll(".oh-readinghead-subject").length);
          expect(over).toBe(0);
        } finally {
          await page.context().close();
        }
      }, 90_000);
});

describe("a phone's docked reply: Discard beside Send", () => {
  for (const lang of ["en", "de"] as const)
    it(`where Discard is the only other verb it stands beside Send and no More is drawn (${lang})`, async () => {
      const page = await open(390, 844, lang);
      try {
        await page.getByRole("option", { name: SUBJECT }).first().click();
        await page.waitForTimeout(600);
        await page.getByRole("button", { name: WORDS[lang].reader.verb.reply, exact: true }).first().click();
        await page.waitForTimeout(800);
        const dock = page.locator(".oh-sheet-dock");
        const discard = dock.getByRole("button", { name: WORDS[lang].write.discard, exact: true });
        const send = dock.getByRole("button", { name: WORDS[lang].write.send, exact: true });
        expect(await discard.isVisible()).toBe(true);
        expect(await dock.getByRole("button", { name: WORDS[lang].more, exact: true }).count()).toBe(0);
        const d = (await discard.boundingBox())!;
        const s = (await send.boundingBox())!;
        expect(Math.abs(d.y + d.height / 2 - (s.y + s.height / 2)), "Discard and Send share a line").toBeLessThan(4);
        expect(d.x + d.width).toBeLessThanOrEqual(s.x);
      } finally {
        await page.context().close();
      }
    }, 90_000);
});
