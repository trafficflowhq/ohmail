/**
 * A SCROLL OVER THE REPLY BEING WRITTEN STAYS IN THE REPLY, in a real browser: the send frames' harness (the real
 * shell over a memory mirror with the app's stylesheets) in Chromium and WebKit, the engines of the web, the desktop
 * app's web views and the phone's. A conversation is opened, Reply is pressed and a long reply is written, so its
 * text scrolls inside itself under the letters.
 *
 * - A wheel over the reply's text scrolls that text and nothing else, in a desk's window and in one as narrow as a
 *   phone; at its first line it stops there and never carries on into the letters above.
 * - A wheel over the reply's own sheet and tools leaves the letters where they were read; over the letters it
 *   scrolls them, and over the action bar under them too.
 * - A finger on the reply's text at a phone's width scrolls the text and leaves the letters (Chromium, whose touch
 *   the test can drive).
 */
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import readerEn from "../../../packages/app/messages/reader.en.json" with { type: "json" };

const ROOT = process.cwd();
const require_ = createRequire(resolve(ROOT, "package.json"));
const pw = require_("@playwright/test") as typeof import("@playwright/test");
type Browser = Awaited<ReturnType<typeof pw.chromium.launch>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".png": "image/png",
};
const SUBJECT = /Glaze delivery for the December evening/;
const LINES = 40;

let server: Server | null = null;
let base = "";
let out = "";

beforeAll(async () => {
  out = mkdtempSync(join(tmpdir(), "ohmail-reply-scroll-"));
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
}, 240_000);

afterAll(async () => {
  await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
  if (out) rmSync(out, { recursive: true, force: true });
});

/** The conversation open with a long reply written under it, the letters scrolled halfway. */
async function writing(browser: Browser, width: number, height: number, touch = false): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: touch,
    isMobile: touch,
    locale: "en-GB",
    timezoneId: "Europe/Zurich",
  });
  const page = await context.newPage();
  await page.goto(`${base}?lang=en#/ohbox`);
  await page.waitForFunction(() => (window as unknown as { __sf?: { ready?: boolean } }).__sf?.ready === true);
  await page.getByRole("option", { name: SUBJECT }).first().click();
  await page.getByRole("button", { name: readerEn.reader.verb.reply, exact: true }).first().click();
  const editor = page.locator('.oh-sheet-dock .oh-composer [contenteditable="true"][role="textbox"]');
  await editor.click();
  for (let line = 1; line <= LINES; line++) {
    await page.keyboard.type(`Line ${line} of a long reply about the glaze.`);
    if (line < LINES) await page.keyboard.press("Enter");
  }
  const now = await scrolls(page);
  expect(now.textRoom, "the reply's text scrolls inside itself").toBeGreaterThan(300);
  expect(now.lettersRoom, "the letters above the reply run past the column").toBeGreaterThan(200);
  await page.evaluate(() => {
    const port = document.querySelector(".oh-sheet-dock")!.closest(".oh-sheet")!.querySelector("[data-reading-scroll]")!;
    port.scrollTop = Math.round((port.scrollHeight - port.clientHeight) / 2);
  });
  /* The pointer comes to the reply a moment after the letters stopped, as a hand's does: Chromium routes a wheel
     at once after a scroll by the scroller's old place along the reply's top edge, where the letters run under it. */
  await page.waitForTimeout(400);
  await settled(page);
  return page;
}

/** Where the letters and the reply's text stand, and how far each can scroll. */
function scrolls(page: Page) {
  return page.evaluate(() => {
    const port = document.querySelector(".oh-sheet-dock")!.closest(".oh-sheet")!.querySelector("[data-reading-scroll]")!;
    const text = document.querySelector(".oh-sheet-dock .oh-composer-scroll")!;
    return {
      letters: Math.round(port.scrollTop),
      lettersRoom: port.scrollHeight - port.clientHeight,
      text: Math.round(text.scrollTop),
      textRoom: text.scrollHeight - text.clientHeight,
      page: document.scrollingElement!.scrollTop,
    };
  });
}

/** A wheel, a fling and the reply's growing box animate: wait until neither scroller nor the reply moves for a few
    frames. */
async function settled(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        const port = document.querySelector(".oh-sheet-dock")!.closest(".oh-sheet")!.querySelector("[data-reading-scroll]")!;
        const text = document.querySelector(".oh-sheet-dock .oh-composer-scroll")!;
        let last = "";
        let still = 0;
        const look = () => {
          const box = document.querySelector(".oh-sheet-dock")!.getBoundingClientRect();
          const at = `${port.scrollTop}/${text.scrollTop}/${box.top}/${box.height}`;
          still = at === last ? still + 1 : 0;
          last = at;
          if (still >= 12) done();
          else requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      }),
  );
}

async function wheelOver(page: Page, selector: string, dy: number, at: "middle" | "top" = "middle"): Promise<void> {
  const target = page.locator(selector).first();
  const box = (await target.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + (at === "top" ? 4 : Math.min(box.height / 2, 24));
  const hit = await target.evaluate((el, [px, py]) => el.contains(document.elementFromPoint(px!, py!)), [x, y]);
  expect(hit, `the pointer stands over ${selector}`).toBe(true);
  await page.mouse.move(x, y);
  await page.mouse.wheel(0, dy);
  await settled(page);
}

const ENGINES = [
  ["chromium", pw.chromium],
  ["webkit", pw.webkit],
] as const;
for (const [name, engine] of ENGINES) {
  describe.runIf(existsSync(engine.executablePath()))(`${name}: a wheel over the reply being written`, () => {
    let browser: Browser | null = null;
    beforeAll(async () => {
      browser = await engine.launch();
    }, 120_000);
    afterAll(async () => {
      await browser?.close();
    });

    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ] as const) {
      it(`at ${width} px scrolls only the reply's text, to its first line and no further`, async () => {
        const page = await writing(browser!, width, height);
        try {
          const before = await scrolls(page);
          expect(before.text, "the caret's line stands in view: the text is scrolled to its end").toBeGreaterThan(200);
          await wheelOver(page, ".oh-sheet-dock .oh-composer-scroll", -200);
          const up = await scrolls(page);
          expect(up.text, "the reply's text scrolled").toBe(before.text - 200);
          expect(up.letters, "the letters moved under a wheel over the reply's text").toBe(before.letters);
          await wheelOver(page, ".oh-sheet-dock .oh-composer-scroll", -5000);
          const top = await scrolls(page);
          expect(top.text, "the reply's text reached its first line").toBe(0);
          expect(top.letters, "the letters moved when the reply's text reached its first line").toBe(before.letters);
          await wheelOver(page, ".oh-sheet-dock .oh-composer-scroll", -300);
          const past = await scrolls(page);
          expect(past, "a wheel past the reply's first line carried on").toEqual(top);
          expect(past.page).toBe(0);
        } finally {
          await page.context().close();
        }
      }, 90_000);

      it(`at ${width} px leaves the letters under the reply's sheet and scrolls them under the pointer`, async () => {
        const page = await writing(browser!, width, height);
        try {
          const before = await scrolls(page);
          /* The reply's sheet over its first row: its own edge, never its text. */
          await wheelOver(page, ".oh-sheet-dock .oh-composer", 300, "top");
          expect((await scrolls(page)).letters, "the letters moved under a wheel over the reply's sheet").toBe(
            before.letters,
          );
          if (width >= 1024) {
            await wheelOver(page, ".oh-sheet-dock .oh-composer-marks", 300);
            expect((await scrolls(page)).letters, "the letters moved under a wheel over the reply's tools").toBe(
              before.letters,
            );
          }
          await wheelOver(page, ".oh-sheet [data-reading-scroll]", -120);
          const over = await scrolls(page);
          expect(over.letters, "a wheel over the letters scrolls them").toBe(before.letters - 120);
          expect(over.text, "a wheel over the letters scrolled the reply's text").toBe(before.text);
          if (width >= 1024) {
            await wheelOver(page, ".oh-sheet-foot", 120);
            expect((await scrolls(page)).letters, "a wheel over the action bar scrolls the letters").toBe(
              before.letters,
            );
          }
        } finally {
          await page.context().close();
        }
      }, 90_000);
    }
  });
}

describe.runIf(existsSync(pw.chromium.executablePath()))("chromium: a finger on the reply being written", () => {
  let browser: Browser | null = null;
  beforeAll(async () => {
    browser = await pw.chromium.launch();
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  });

  it("at 390 px scrolls only the reply's text, to its first line and no further", async () => {
    const page = await writing(browser!, 390, 844, true);
    const cdp = await page.context().newCDPSession(page);
    /* One swipe down, inside the text's box, a frame per touch sample. */
    const swipe = async (dy: number) => {
      const box = (await page.locator(".oh-sheet-dock .oh-composer-scroll").boundingBox())!;
      const x = Math.round(box.x + box.width / 2);
      const from = Math.round(box.y + box.height / 2 - dy / 2);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: from }] });
      for (let step = 1; step <= 10; step++) {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x, y: Math.round(from + (dy * step) / 10) }],
        });
        await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await settled(page);
    };
    try {
      const before = await scrolls(page);
      await swipe(100);
      const down = await scrolls(page);
      expect(down.text, "the finger scrolled the reply's text").toBeLessThan(before.text);
      expect(down.letters, "the letters moved under a finger on the reply's text").toBe(before.letters);
      for (let i = 0; i < 8 && (await scrolls(page)).text > 0; i++) await swipe(250);
      const top = await scrolls(page);
      expect(top.text, "the reply's text reached its first line").toBe(0);
      await swipe(250);
      const past = await scrolls(page);
      expect(past.letters, "a finger past the reply's first line moved the letters").toBe(before.letters);
      expect(past.page).toBe(0);
    } finally {
      await cdp.detach();
      await page.context().close();
    }
  }, 90_000);
});
