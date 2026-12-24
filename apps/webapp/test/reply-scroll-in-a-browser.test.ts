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
import frameEn from "../../../packages/app/messages/frame.en.json" with { type: "json" };
import writeEn from "../../../packages/app/messages/write.en.json" with { type: "json" };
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

async function conversation(browser: Browser, width: number, height: number, touch = false): Promise<Page> {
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
  await page.getByRole("button", { name: SUBJECT }).locator("xpath=parent::*[@data-listing]").first().click();
  return page;
}

/** The conversation open with a long reply written under it, the letters scrolled halfway. */
async function writing(browser: Browser, width: number, height: number, touch = false): Promise<Page> {
  const page = await conversation(browser, width, height, touch);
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

    it("rings the reply body on keyboard entry and Tab, but not on a click", async () => {
      const page = await conversation(browser!, 1440, 900);
      try {
        const reply = page.getByRole("button", { name: readerEn.reader.verb.reply, exact: true }).first();
        await reply.focus();
        await page.keyboard.press("Enter");
        const editor = page.locator(".oh-sheet-dock .oh-composer-editor");
        const body = editor.locator('[contenteditable="true"][role="textbox"]');
        const focused = () => body.evaluate(el => el === document.activeElement);
        /* The text has no edge of its own beside the format bar and the foot: today the ring
           stands around the reply's sheet, and only where the keys got there. */
        const sheet = page.locator(".oh-sheet-dock .oh-composer[data-reply]");
        const ring = () => sheet.evaluate(el => {
          const style = getComputedStyle(el);
          return style.outlineStyle === "solid" && parseFloat(style.outlineWidth) > 0;
        });
        await expect.poll(focused).toBe(true);
        expect(await ring()).toBe(true);
        await page.keyboard.press("Shift+Tab");
        expect(await focused()).toBe(false);
        expect(await ring()).toBe(false);
        await page.keyboard.press("Tab");
        expect(await focused()).toBe(true);
        expect(await ring()).toBe(true);
        await page.keyboard.press("Shift+Tab");
        await body.click();
        expect(await focused()).toBe(true);
        expect(await ring()).toBe(false);
      } finally {
        await page.context().close();
      }
    }, 45_000);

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

const dock = ".oh-sheet-dock .oh-composer";
const body = '.oh-sheet-dock [contenteditable="true"][role="textbox"]';
const newest = '.rd-column [data-conv-id="g3"]';

async function checkPosition(page: Page, order: "top" | "bottom", latest = "g3") {
  const position = await page.locator(dock).evaluate((editor, id) => {
    const sheet = editor.closest(".oh-sheet")!;
    const port = sheet.querySelector("[data-reading-scroll]")!;
    const message = port.querySelector(`[data-conv-id="${id}"]`)!;
    const letter = message.getBoundingClientRect();
    const view = port.getBoundingClientRect();
    const box = editor.getBoundingClientRect();
    return {
      first: port.querySelector("[data-conv-id]") === message,
      visible: letter.bottom > view.top && letter.top < box.top,
      room: port.scrollHeight - port.clientHeight,
      scroll: port.scrollTop,
      above: box.top - view.top,
      below: sheet.getBoundingClientRect().bottom - box.bottom,
    };
  }, latest);
  expect(position.first).toBe(order === "top");
  expect(position.room).toBeGreaterThan(100);
  expect(position.above).toBeGreaterThan(100);
  expect(position.below).toBeGreaterThanOrEqual(-1);
  expect(position.below).toBeLessThan(110);
  expect.soft(position.scroll).toBeCloseTo(order === "top" ? 0 : position.room, 0);
  expect(position.visible).toBe(true);
}

for (const [name, engine] of ENGINES) {
  describe.runIf(existsSync(engine.executablePath()))(`${name}: writing beside the newest message`, () => {
    let browser: Browser;
    beforeAll(async () => {
      browser = await engine.launch();
    });
    afterAll(async () => {
      await browser?.close();
    });

    async function open(width: number, order: "top" | "bottom", action: string, extra = "") {
      const page = await browser.newPage({
        viewport: { width, height: 844 },
        hasTouch: width < 600,
        isMobile: width < 600,
        reducedMotion: width < 600 ? "reduce" : "no-preference",
      });
      page.setDefaultTimeout(10000);
      const group = action === readerEn.reader.verb.replyAll ? "&group" : "";
      await page.goto(`${base}?order=${order}${group}${extra}#/ohbox`);
      await page.getByRole("button", { name: SUBJECT }).locator("xpath=parent::*[@data-listing]").first().click();
      await page.locator(newest + "[data-body-ready]").waitFor();
      await page.evaluate(() => document.fonts.ready);
      if (action === readerEn.reader.verb.replyToLatest) {
        await page.locator('.rd-column [data-message-id="g1"][data-square]').click();
        await page.waitForFunction(() => document.querySelector(".rd-column [data-reading-scroll]")!.scrollTop > 0);
      }
      const before = (await page.locator(newest).boundingBox())!.y;
      if (action === readerEn.reader.verb.draftReply) {
        await page.getByRole("button", { name: readerEn.reader.verb.more, exact: true }).last().click();
        await page.getByRole("menuitem", { name: action }).click();
      } else {
        await page.getByRole("button", { name: action, exact: true }).first().click();
      }
      await page.locator(dock).waitFor();
      await settled(page);
      return { page, before };
    }

    for (const width of [1440, 390]) {
      it(`keeps Reply docked in either order at ${width} px`, async () => {
        for (const order of ["bottom", "top"] as const) {
          const { page, before } = await open(width, order, readerEn.reader.verb.reply);
          try {
            await checkPosition(page, order);
            if (order === "bottom") continue;
            const top = async () => (await page.locator(newest).boundingBox())!.y;
            expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
            await page.locator(body).press("Escape");
            await page.locator(dock).waitFor({ state: "hidden" });
            expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
          } finally {
            await page.close();
          }
        }
      }, 30_000);
    }

    for (const order of ["bottom", "top"] as const) {
      it(`keeps a short latest body clear through reflow and reopening in ${order} order`, async () => {
        const reply = readerEn.reader.verb.reply;
        const { page } = await open(1440, order, reply, "&short");
        try {
          const words = page.locator(newest).getByText("The brushes are ready.", { exact: true }).first();
          for (const reopen of [false, true]) {
            if (reopen) {
              await page.locator(body).press("Escape");
              await page.locator(dock).waitFor({ state: "hidden" });
              await page.getByRole("button", { name: reply, exact: true }).first().click();
              await page.locator(dock).waitFor();
            }
            await page.locator('[data-conv-id="g1"]').evaluate(
              (el, pixels) => {
                el.style.paddingBottom = `${pixels}px`;
              },
              reopen ? 240 : 120,
            );
            await settled(page);
            const text = (await words.boundingBox())!;
            expect(text.y).toBeGreaterThanOrEqual(
              (await page.locator(".rd-column [data-reading-scroll]").boundingBox())!.y,
            );
            expect(text.y + text.height).toBeLessThanOrEqual((await page.locator(dock).boundingBox())!.y);
            await checkPosition(page, order);
          }
          if (order === "bottom") {
            await wheelOver(page, ".rd-column [data-reading-scroll]", -40);
            await page.locator(body).fill("A longer reply. ".repeat(220));
            await settled(page);
            const { letters, lettersRoom } = await scrolls(page);
            expect(lettersRoom - letters).toBeGreaterThanOrEqual(39);
          }
        } finally {
          await page.close();
        }
      }, 30_000);
    }

    it("returns from an older letter once and lets the reader scroll while writing", async () => {
      const { page } = await open(1440, "top", readerEn.reader.verb.replyToLatest);
      try {
        await checkPosition(page, "top");
        const before = (await page.locator(dock).boundingBox())!;
        await wheelOver(page, ".rd-column [data-reading-scroll]", 180);
        expect((await scrolls(page)).letters).toBe(180);
        expect((await page.locator(dock).boundingBox())!.y).toBeCloseTo(before.y, 0);
        await page.locator(body).fill("The pieces are ready. ".repeat(60));
        await page.waitForFunction(() => window.__sf.draftSaved);
        await settled(page);
        expect((await scrolls(page)).letters).toBe(180);
      } finally {
        await page.close();
      }
    }, 30_000);

    it("keeps the start of a single long message above the reply", async () => {
      const { page } = await open(390, "top", readerEn.reader.verb.reply, "&single");
      try {
        expect(await page.locator(".rd-column [data-conv-id]").count()).toBe(1);
        await checkPosition(page, "top");
      } finally {
        await page.close();
      }
    }, 30_000);

    it("shows an arriving letter without moving the reply", async () => {
      const { page } = await open(1440, "top", readerEn.reader.verb.reply);
      try {
        const words = "Please include both.";
        await page.locator(body).fill(words);
        await page.waitForFunction(() => window.__sf.draftSaved);
        await settled(page);
        const before = (await page.locator(dock).boundingBox())!;
        await page.evaluate(() => window.__sf.receiveReply());
        await page.locator('.rd-column [data-conv-id="arrival"]').waitFor();
        await settled(page);
        await checkPosition(page, "top", "arrival");
        expect(await page.locator(body).innerText()).toContain(words);
        expect((await page.locator(dock).boundingBox())!.y).toBeCloseTo(before.y, 0);
      } finally {
        await page.close();
      }
    }, 30_000);

    for (const action of [
      readerEn.reader.verb.replyAll,
      readerEn.reader.key.forward,
      readerEn.reader.verb.draftReply,
    ]) {
      it(`opens ${action} below the conversation with the latest message visible`, async () => {
        const { page } = await open(1440, "top", action);
        try {
          await checkPosition(page, "top");
        } finally {
          await page.close();
        }
      }, 30_000);
    }

    it("shows the latest message above a saved reply when opened from Drafts", async () => {
      const { page } = await open(1440, "top", readerEn.reader.verb.reply);
      try {
        const editor = page.locator(body);
        const words = "Thursday before noon works for us.";
        await editor.fill(words);
        await page.waitForFunction(() => window.__sf.draftSaved);
        await page.evaluate(() => window.__sf.go("#/drafts"));
        await page.locator(".dr-row .oh-row[data-listing]").first().click();
        await editor.getByText(words).waitFor();
        await settled(page);
        await checkPosition(page, "top");
      } finally {
        await page.close();
      }
    }, 30_000);

    it("keeps the latest message in view as a reply grows and saves", async () => {
      const { page } = await open(390, "top", readerEn.reader.verb.reply);
      try {
        const composer = page.locator(".oh-sheet-dock .oh-composer");
        await composer
          .locator('[contenteditable="true"][role="textbox"]')
          .fill("Please include the brushes. ".repeat(12));
        await page.waitForFunction(() => window.__sf.draftSaved);
        await settled(page);
        await checkPosition(page, "top");
        await composer.locator('input[type="file"]').setInputFiles({
          name: "delivery.txt",
          mimeType: "text/plain",
          buffer: Buffer.from("Delivery on Thursday"),
        });
        await composer.getByText("delivery.txt").first().waitFor();
        await settled(page);
        await checkPosition(page, "top");
      } finally {
        await page.close();
      }
    }, 30_000);

    it("returns to the top when editing a reply after a failed send", async () => {
      const { page } = await open(1440, "top", readerEn.reader.verb.reply);
      try {
        await page.evaluate(() => {
          window.__sf.outcome = "failed";
        });
        const editor = page.locator(body);
        await editor.fill("Please include the brushes.");
        await page.getByRole("button", { name: writeEn.write.send, exact: true }).first().click();
        const failed = page.locator('[data-outgoing="failed"]');
        await failed.waitFor({ timeout: 15000 });
        expect(await failed.evaluate((node) => node.closest("[data-reading-scroll]")!.scrollTop)).toBe(0);
        await failed.getByRole("button", { name: writeEn.write.status.edit }).click();
        await editor.waitFor();
        await settled(page);
        await checkPosition(page, "top");
      } finally {
        await page.close();
      }
    }, 30_000);
  });
}

/**
 * A LONG CONVERSATION KEEPS ITS NEWEST LETTER IN VIEW AFTER REPLY, whichever owns the order: the account's preference
 * alone (the device keeps none), the device's own, or the default, the newest at the bottom.
 */
const ORDERS = [
  { name: "the account's top order", query: "account=top", order: "top" },
  { name: "the device's top order", query: "order=top", order: "top" },
  { name: "the bottom order", query: "", order: "bottom" },
] as const;
const MOMENTS = [200, 700, 1500, 2700];

for (const [name, engine] of ENGINES) {
  describe.runIf(existsSync(engine.executablePath()))(`${name}: Reply in a long conversation`, () => {
    let browser: Browser;
    beforeAll(async () => {
      browser = await engine.launch();
    });
    afterAll(async () => {
      await browser?.close();
    });

    for (const width of [1440, 390]) {
      for (const { name: owner, query, order } of ORDERS) {
        it(`keeps the newest letter in view at ${width} px with ${owner}`, async () => {
          const page = await browser.newPage({
            viewport: { width, height: 844 },
            hasTouch: width < 600,
            isMobile: width < 600,
            reducedMotion: width < 600 ? "reduce" : "no-preference",
          });
          page.setDefaultTimeout(10000);
          try {
            await page.goto(`${base}?long${query ? `&${query}` : ""}#/ohbox`);
            await page.waitForFunction(() => window.__sf?.ready === true);
            await page.getByRole("button", { name: SUBJECT }).locator("xpath=parent::*[@data-listing]").first().click();
            await page.locator(newest + "[data-body-ready]").waitFor();
            await page.evaluate(() => document.fonts.ready);
            await page.waitForFunction(
              (top) => {
                const letters = document.querySelectorAll(".rd-column [data-conv-id]");
                const first = letters[0]?.getAttribute("data-conv-id");
                return letters.length >= 40 && (first === "g3") === top;
              },
              order === "top",
            );
            const stored = await page.evaluate(() =>
              Object.keys(localStorage).filter((key) => key.endsWith(":thread-order")),
            );
            expect(stored.length, "the device keeps an order").toBe(query === "order=top" ? 1 : 0);
            /* The letters stand still before Reply: the newest letter's place is the one to keep. */
            await page.evaluate(
              () =>
                new Promise<void>((done) => {
                  const port = document.querySelector(".rd-column [data-reading-scroll]")!;
                  const letter = port.querySelector('[data-conv-id="g3"]')!;
                  let last = "";
                  let still = 0;
                  const look = () => {
                    const at = `${port.scrollTop}/${letter.getBoundingClientRect().top}/${port.scrollHeight}`;
                    still = at === last ? still + 1 : 0;
                    last = at;
                    if (still >= 12) done();
                    else requestAnimationFrame(look);
                  };
                  requestAnimationFrame(look);
                }),
            );
            const before = (await page.locator(newest).boundingBox())!.y;
            await page.getByRole("button", { name: readerEn.reader.verb.reply, exact: true }).first().click();
            const samples = await page.evaluate(
              ({ moments, id }) =>
                Promise.all(
                  moments.map(
                    (ms) =>
                      new Promise<{ ms: number; scroll: number; room: number; y: number; seen: boolean }>((done) =>
                        setTimeout(() => {
                          const port = document.querySelector<HTMLElement>(".rd-column [data-reading-scroll]")!;
                          const letter = port.querySelector(`[data-conv-id="${id}"]`)!.getBoundingClientRect();
                          const view = port.getBoundingClientRect();
                          const dock = document.querySelector(".oh-sheet-dock .oh-composer")?.getBoundingClientRect();
                          done({
                            ms,
                            scroll: Math.round(port.scrollTop),
                            room: port.scrollHeight - port.clientHeight,
                            y: Math.round(letter.top),
                            seen: letter.bottom > view.top && letter.top < (dock?.top ?? view.bottom),
                          });
                        }, ms),
                      ),
                  ),
                ),
              { moments: MOMENTS, id: "g3" },
            );
            await page.locator(dock).waitFor();
            for (const at of samples) {
              expect(at.seen, `the newest letter is out of view ${at.ms} ms after Reply`).toBe(true);
              expect(at.room, "the conversation runs past the column").toBeGreaterThan(1000);
              if (order === "top") {
                expect(at.scroll, `the letters moved ${at.ms} ms after Reply`).toBeLessThanOrEqual(1);
                expect(Math.abs(at.y - before), `the newest letter moved ${at.ms} ms after Reply`).toBeLessThanOrEqual(1);
              } else {
                expect(at.room - at.scroll, `the letters left the bottom ${at.ms} ms after Reply`).toBeLessThanOrEqual(1);
              }
            }
          } finally {
            await page.close();
          }
        }, 30_000);
      }
    }
  });
}

describe.each(ENGINES)("%s: touch layouts", (_, engine) => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await engine.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  async function touchPage(width: number) {
    const page = await browser.newPage({
      viewport: { width, height: 882 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(6000);
    await page.goto(`${base}?inbox#/ohbox`);
    await page.locator(".ob-scroll .oh-row[data-listing]").first().waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    return page;
  }

  async function inbox(width: number) {
    const touch = width < 1000;
    const page = await browser.newPage({
      viewport: { width, height: width === 884 ? 1104 : 844 },
      hasTouch: touch,
      isMobile: touch,
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(6000);
    await page.goto(`${base}?group#/ohbox`);
    await page.getByRole("button", { name: SUBJECT }).locator("xpath=parent::*[@data-listing]").first().waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    return page;
  }

  it.each([884, 390])("keeps contact presses separate at %i px", async (width) => {
    const page = await inbox(width);
    try {
      const row = page.getByRole("button", { name: SUBJECT }).locator("xpath=parent::*[@data-listing]").first();
      async function check(selector: string) {
        const hits = await page.locator(selector).evaluateAll((elements) =>
          elements.flatMap((element) => {
            const box = element.getBoundingClientRect();
            const row = element.closest(".oh-row");
            const receives = (target: Element | null) => row
              ? target?.closest(".oh-row") === row && !target.closest("button, a")
              : element.closest("button")!.contains(target);
            const x = box.left + box.width / 2;
            const y = box.top + box.height / 2;
            if (!box.width || y < 20 || y > innerHeight - 20) return [];
            const hit = (offset: number) => receives(document.elementFromPoint(x, y + offset));
            // Sample actual hits, including the edges where a neighbouring button could intercept the press.
            const separate = [-1, 1].every((side) => {
              const edge = x + side * (box.width / 2 - 1);
              return receives(document.elementFromPoint(edge, y));
            });
            let height = 0;
            for (let offset = -20; offset < 20; offset++) {
              if (hit(offset + 0.5)) height++;
            }
            return [{ height, separate }];
          }),
        );
        expect.soft(hits.length, selector).toBeGreaterThan(0);
        for (const target of hits) expect.soft(target, selector).toEqual({ height: 40, separate: true });
      }
      await check(".ob-scroll .oh-row-who");
      await check(".ob-scroll .oh-row-address .oh-row-address-words");
      await row.click();
      await page.locator(newest + "[data-body-ready]").waitFor();
      await check(".rd-column .oh-messagehead-to[data-folded] button.oh-messagehead-person");
    } finally {
      await page.close();
    }
  });

  it.each([884, 390, 1440])("places the caret at the end on a blank reply press at %i px", async (width) => {
    const page = await inbox(width);
    try {
      await page.getByRole("button", { name: SUBJECT }).locator("xpath=parent::*[@data-listing]").first().click();
      await page.getByRole("button", { name: readerEn.reader.verb.reply, exact: true }).first().click();
      const editor = page.locator('.oh-sheet-dock [contenteditable="true"][role="textbox"]');
      await editor.click();
      await page.keyboard.type("Hello");
      await page.keyboard.press("ArrowLeft");
      await settled(page);
      const box = (await page.locator(".oh-sheet-dock .oh-composer-scroll").boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + box.height - 20;
      if (width === 1440) await page.mouse.click(x, y);
      else await page.touchscreen.tap(x, y);
      expect(await editor.evaluate((el) => el === document.activeElement)).toBe(true);
      await page.keyboard.type("!");
      expect(await editor.textContent()).toBe("Hello!");
    } finally {
      await page.close();
    }
  });

  it.each([false, true])(
    "keeps the inbox scroller when unfolding and folding with reader open %s",
    async (reading) => {
      const page = await touchPage(344);
      try {
        const list = page.locator(".fr-list .ob-scroll");
        await list.evaluate((el) => {
          el.scrollTop = 650;
        });
        if (reading) {
          await list
            .locator('.oh-row[data-listing]')
            .filter({ hasText: "A letter about" })
            .evaluateAll((rows) => {
              const row = rows.find(
                (el) => el.getBoundingClientRect().top > 150 && el.getBoundingClientRect().top < 600,
              );
              (row as HTMLElement).click();
            });
          await page.locator(".fr-reading [data-reading-scroll]").waitFor();
        }
        const original = await list.elementHandle();
        for (const width of [884, 344]) {
          expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(400);
          await page.setViewportSize({ width, height: width === 884 ? 1104 : 882 });
          await page.waitForFunction(
            (phone) => (document.documentElement.dataset.device === "phone") === phone,
            width === 344,
          );
          await page.evaluate(
            () =>
              new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
          );
          expect.soft(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(400);
          expect.soft(await list.evaluate((el, previous) => el === previous, original)).toBe(true);
          if (reading) expect(await page.locator(".fr-reading [data-reading-scroll]").isVisible()).toBe(true);
        }
      } finally {
        await page.close();
      }
    },
    20000,
  );

  it.each([390, 360])(
    "reserves separate touch targets for recipients and signature at %i px",
    async (width) => {
      const page = await touchPage(width);
      try {
        await page.getByRole("button", { name: frameEn.frame.dock.write }).first().click();
        const to = page.getByRole("group", { name: writeEn.write.to, exact: true }).locator("input").first();
        for (const name of ["ben", "mila", "nadja"]) {
          await to.fill(name + (await page.evaluate(() => window.__sf.recipient)));
          await to.press("Enter");
        }
        await page.getByRole("textbox", { name: writeEn.write.subject, exact: true }).click();
        await page.getByRole("button", { name: writeEn.write.signature.editName, exact: true }).waitFor();
        const targets = page.locator(
          ".oh-recipients-off button, .oh-recipients-more button, .oh-composer-sigline button",
        );
        expect(await targets.count()).toBe(5);
        const separate = await targets.evaluateAll((buttons) => {
          const boxes = buttons.map((button) => button.getBoundingClientRect());
          return boxes.every((a, i) =>
            boxes
              .slice(i + 1)
              .every((b) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top),
          );
        });
        expect(separate).toBe(true);
        for (const target of await targets.all()) {
          await target.scrollIntoViewIfNeeded();
          const size = await target.evaluate((el) => {
            const box = el.getBoundingClientRect();
            const chip = el.closest(".oh-recipients-person");
            const hit = (x: number, y: number) => el.contains(document.elementFromPoint(x, y));
            return {
              width: box.width,
              height: box.height,
              round: !chip || getComputedStyle(el).borderRadius === getComputedStyle(chip).borderRadius,
              clear: [-20, 20].every((offset) =>
                hit(box.x + box.width / 2 + offset, box.y + box.height / 2) &&
                hit(box.x + box.width / 2, box.y + box.height / 2 + offset),
              ),
            };
          });
          expect.soft(size.width).toBeGreaterThanOrEqual(40);
          expect.soft(size.height).toBeGreaterThanOrEqual(40);
          expect.soft(size.round).toBe(true);
          expect.soft(size.clear).toBe(true);
        }
      } finally {
        await page.close();
      }
    },
    20000,
  );
});
