/**
 * A LOW WINDOW KEEPS SEND IN REACH, in Chromium and WebKit: the send frames' harness (the real shell over a memory
 * mirror with the app's stylesheets) in a small desktop window. A reply with its formatting shown and its recipients
 * opened stands taller than its sheet. The reply itself scrolls to both ends, with a wheel over its controls or over
 * its text, so all of Send comes into the sheet; Tab to Send leaves the frame where it stands. At a full desktop
 * height a reply that fits does not scroll, and a long text still scrolls inside itself.
 */
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
const SHORT = "Thanks, Thursday before noon works for the atelier.";
const LINES = 24;

let server: Server | null = null;
let base = "";
let out = "";
let browser: Browser | null = null;

beforeAll(async () => {
  out = mkdtempSync(join(tmpdir(), "ohmail-compact-reach-"));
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

/** A short window's page: dark, reduced motion, no touch — the compact dock of a desktop's short column. */
async function shortWindow(): Promise<Page> {
  const context = await browser!.newContext({
    viewport: { width: 720, height: 480 },
    reducedMotion: "reduce",
    locale: "en-GB",
    timezoneId: "Europe/Zurich",
  });
  const page = await context.newPage();
  await page.goto(`${base}?lang=en&scheme=dark#/ohbox`);
  await page.waitForFunction(() => (window as unknown as { __sf?: { ready?: boolean } }).__sf?.ready === true);
  await page.getByRole("button", { name: SUBJECT }).locator("xpath=parent::*[@data-listing]").first().click();
  await page.getByRole("button", { name: readerEn.reader.verb.reply, exact: true }).first().click();
  return page;
}

/** The reply with a sentence in it, its formatting shown and its recipients opened: the dock at its tallest. */
async function wrapped(page: Page): Promise<void> {
  const editor = page.locator('.oh-sheet-dock .oh-composer [contenteditable="true"][role="textbox"]');
  await editor.click();
  await page.keyboard.type(SHORT);
  await page.getByRole("button", { name: writeEn.write.marks.show, exact: true }).click();
  await page.getByRole("button", { name: writeEn.write.reply.change, exact: true }).click();
  await page.locator('.oh-sheet-dock [data-line="from"]').waitFor();
}

/** Wait until the reply's scroll and Send's box have stood still for a few frames. */
async function settled(page: Page): Promise<void> {
  const said = await page.evaluate(
    () =>
      new Promise<string>((done) => {
        const dock = document.querySelector<HTMLElement>(".oh-sheet-dock .oh-composer")!;
        const send = document.querySelector<HTMLElement>(".oh-sheet-dock .oh-composer-send button") ?? dock;
        let last = "";
        let still = 0;
        let frames = 0;
        const look = () => {
          const box = send.getBoundingClientRect();
          const at = `${dock.scrollTop}/${box.top}/${box.height}`;
          if (++frames > 600) {
            done(`settled gave up on ${last} then ${at}`);
            return;
          }
          if (at === last) {
            if (++still >= 12) done("");
            else requestAnimationFrame(look);
          } else {
            last = at;
            requestAnimationFrame(look);
          }
        };
        requestAnimationFrame(look);
      }),
  );
  if (said) console.log(said);
}

/** A wheel over one part of the reply, at a point inside both the part and what is seen of the reply's paper. */
async function wheelOver(page: Page, dy: number, part = ".oh-composer-foot"): Promise<void> {
  const at = await page.evaluate((over) => {
    const paper = document.querySelector<HTMLElement>(".oh-sheet-dock .oh-composer")!;
    const seen = paper.getBoundingClientRect();
    const box = paper.querySelector<HTMLElement>(over)!.getBoundingClientRect();
    const x = box.x + box.width / 2;
    const y = Math.min(box.bottom, seen.bottom) - 8;
    return { x, y, hit: paper.contains(document.elementFromPoint(x, y)) };
  }, part);
  expect(at.hit, "the pointer stands over the reply").toBe(true);
  await page.mouse.move(at.x, at.y);
  await page.mouse.wheel(0, dy);
  await settled(page);
}

/** Where the frame stands: the root's scroll, and the boxes of the list and of the rail. */
function stance(page: Page) {
  return page.evaluate(() => {
    const root = document.querySelector<HTMLElement>(".fr-root")!;
    const list = document.querySelector<HTMLElement>(".fr-list")!;
    const rail = document.querySelector<HTMLElement>(".fr-columns > :first-child")!;
    const box = (el: HTMLElement): number[] => {
      const r = el.getBoundingClientRect();
      return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)];
    };
    return { scroll: Math.round(root.scrollTop), list: box(list), rail: box(rail) };
  });
}

describe.each(["chromium", "webkit"] as const)("%s: Send stays within reach in a low window", (engine) => {
  beforeAll(async () => {
    browser = await pw[engine].launch();
  }, 60_000);
  afterAll(async () => browser?.close());

  it.each([
    ["controls", ".oh-composer-foot"],
    ["text", ".oh-composer-scroll"],
  ])("a wheel over the reply's %s reaches all of Send, and From again", async (_name, part) => {
    const page = await shortWindow();
    try {
      await wrapped(page);
      const sheet = page.locator('.oh-sheet[data-kind="reading"]');
      const send = page.locator(".oh-sheet-dock").getByRole("button", { name: writeEn.write.send, exact: true });
      await wheelOver(page, 600, part);
      const s = (await send.boundingBox())!;
      const sh = (await sheet.boundingBox())!;
      expect(s.y + s.height, "all of Send stands inside the visible sheet").toBeLessThanOrEqual(sh.y + sh.height + 1);
      expect(s.y, "Send is not above the sheet").toBeGreaterThanOrEqual(sh.y - 1);
      const hits = await page.evaluate((word: string) => {
        const button = [...document.querySelectorAll<HTMLElement>(".oh-sheet-dock .oh-composer-send button")].find(
          b => (b.textContent ?? "").trim() === word,
        )!;
        const b = button.getBoundingClientRect();
        const el = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
        return button.contains(el);
      }, writeEn.write.send);
      expect(hits, "the centre of Send hits the button or a child of it").toBe(true);
      await wheelOver(page, -4000, part);
      const back = await page.evaluate(() => {
        const dock = document.querySelector<HTMLElement>(".oh-sheet-dock .oh-composer")!;
        const from = document.querySelector<HTMLElement>('.oh-sheet-dock [data-line="from"]')!;
        const d = dock.getBoundingClientRect();
        const f = from.getBoundingClientRect();
        return {
          scrolled: Math.round(dock.scrollTop),
          inView: f.y >= d.top - 1 && f.y + f.height <= d.bottom + 1,
          above: Math.round(f.y - d.top),
        };
      });
      expect(back.scrolled, "the dock wheelled back to its first end").toBe(0);
      const edges = await page.evaluate(() => {
        const [sheet, dock] = ['.oh-sheet[data-kind="reading"]', ".oh-sheet-dock .oh-composer"].map((part) =>
          document.querySelector(part)!.getBoundingClientRect(),
        );
        return [dock!.top - sheet!.top, sheet!.bottom - dock!.bottom];
      });
      expect(Math.min(...edges), "the reply's paper ends where the sheet does").toBeGreaterThanOrEqual(-1);
      expect(back.inView, `the From line stands back at the dock's top (its offset: ${back.above})`).toBe(true);
    } finally {
      await page.context().close();
    }
  }, 120_000);

  it("keeps the frame in place when Tab reaches Send", async () => {
    const page = await shortWindow();
    try {
      await wrapped(page);
      const before = await stance(page);
      await page.locator('.oh-sheet-dock .oh-composer [contenteditable="true"][role="textbox"]').click();
      for (let step = 0; step < 30; step++) {
        const onSend = await page.evaluate(
          () =>
            document.activeElement instanceof HTMLElement &&
            !!document.activeElement.closest(".oh-composer-send button"),
        );
        if (onSend) break;
        await page.keyboard.press("Tab");
      }
      const onSend = await page.evaluate(
        () =>
          document.activeElement instanceof HTMLElement &&
          !!document.activeElement.closest(".oh-composer-send button"),
      );
      expect(onSend, "Tab walks from the editor to Send").toBe(true);
      await settled(page);
      const after = await stance(page);
      expect(after.scroll, "the frame's own scroll moved under the keys").toBe(before.scroll);
      expect(after.list, "the inbox stands where it stood").toEqual(before.list);
      expect(after.rail, "the rail stands where it stood").toEqual(before.rail);
    } finally {
      await page.context().close();
    }
  }, 120_000);

  it("at a full desktop height a fitting reply gains no travel and a long body scrolls inside itself", async () => {
    const context = await browser!.newContext({
      viewport: { width: 1440, height: 900 },
      reducedMotion: "reduce",
      locale: "en-GB",
      timezoneId: "Europe/Zurich",
    });
    const page = await context.newPage();
    try {
      await page.goto(`${base}?lang=en&scheme=dark#/ohbox`);
      await page.waitForFunction(() => (window as unknown as { __sf?: { ready?: boolean } }).__sf?.ready === true);
      await page.getByRole("button", { name: SUBJECT }).locator("xpath=parent::*[@data-listing]").first().click();
      await page.getByRole("button", { name: readerEn.reader.verb.reply, exact: true }).first().click();
      const editor = page.locator('.oh-sheet-dock .oh-composer [contenteditable="true"][role="textbox"]');
      await editor.click();
      await page.keyboard.type(SHORT);
      const dock = page.locator(".oh-sheet-dock .oh-composer");
      const room = () => dock.evaluate(el => el.scrollHeight - el.clientHeight);
      expect(await room(), "a fitting reply gives the dock no vertical travel").toBeLessThanOrEqual(1);
      await wheelOver(page, 400);
      const after = await dock.evaluate(el => ({
        scrolled: Math.round(el.scrollTop),
        room: el.scrollHeight - el.clientHeight,
      }));
      expect(after.scrolled, "the wheel over a fitting dock moved nothing").toBe(0);
      expect(after.room, "the fitting dock still has no room to scroll").toBeLessThanOrEqual(1);
      const letters = () =>
        page.evaluate(
          () =>
            document
              .querySelector<HTMLElement>('.oh-sheet[data-kind="reading"] [data-reading-scroll]')!
              .getBoundingClientRect().top,
        );
      for (let line = 1; line <= LINES; line++) {
        await page.keyboard.type(`Line ${line} of the glaze note.`);
        if (line < LINES) await page.keyboard.press("Enter");
      }
      const text = page.locator(".oh-sheet-dock .oh-composer-scroll");
      expect(
        await text.evaluate(el => el.scrollHeight - el.clientHeight),
        "the long body scrolls inside its own text",
      ).toBeGreaterThan(200);
      const atTop = await letters();
      const box = (await text.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 24));
      await page.mouse.wheel(0, -300);
      await page.waitForFunction(() => {
        const el = document.querySelector<HTMLElement>(".oh-sheet-dock .oh-composer-scroll")!;
        return el.scrollTop > 0;
      });
      await settled(page);
      const kept = await page.evaluate(() => ({
        dock: Math.round(document.querySelector<HTMLElement>(".oh-sheet-dock .oh-composer")!.scrollTop),
        letters: document
          .querySelector<HTMLElement>('.oh-sheet[data-kind="reading"] [data-reading-scroll]')!
          .getBoundingClientRect().top,
      }));
      expect(kept.dock, "the wheel over the text moved the dock").toBe(0);
      expect(
        Math.abs(kept.letters - atTop),
        "the letters moved under the wheel over the text",
      ).toBeLessThan(2);
    } finally {
      await context.close();
    }
  }, 240_000);
});