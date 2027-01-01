/**
 * A LOW WINDOW KEEPS SEND IN REACH, in Chromium and WebKit: the send frames' harness (the real shell over a memory
 * mirror with the app's stylesheets) in a small desktop window. A reply with its formatting shown and its recipients
 * opened stands taller than its sheet. The reply itself scrolls to both ends, with a wheel over its controls or over
 * its text, so all of Send comes into the sheet; Tab to Send leaves the frame where it stands. At a full desktop
 * height a reply that fits does not scroll, and a long text still scrolls inside itself. The same reply on a phone,
 * above its keyboard: Send is reached, and the line being written comes back into view with the keyboard and the keys.
 */
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import writeEn from "../../../packages/app/messages/write.en.json" with { type: "json" };
import writeDe from "../../../packages/app/messages/write.de.json" with { type: "json" };
import readerEn from "../../../packages/app/messages/reader.en.json" with { type: "json" };
import readerDe from "../../../packages/app/messages/reader.de.json" with { type: "json" };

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

/** A short window's page: dark, reduced motion, no touch — the compact dock of a desktop's short column. A phone's: touch. */
async function shortWindow(viewport = { width: 720, height: 480 }, hasTouch = false, lang = "en"): Promise<Page> {
  const context = await browser!.newContext({
    viewport,
    hasTouch,
    reducedMotion: "reduce",
    locale: "en-GB",
    timezoneId: "Europe/Zurich",
  });
  const page = await context.newPage();
  await page.goto(`${base}?lang=${lang}&scheme=dark#/ohbox`);
  await page.waitForFunction(() => (window as unknown as { __sf?: { ready?: boolean } }).__sf?.ready === true);
  await page.getByRole("button", { name: SUBJECT }).locator("xpath=parent::*[@data-listing]").first().click();
  const { reply } = (lang === "de" ? readerDe : readerEn).reader.verb;
  await page.getByRole("button", { name: reply, exact: true }).first().click();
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
  // The text gives its empty lines to the recipients a frame later; a wheel turned in between would end there.
  await settled(page);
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
            still = 0;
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

/** Whether the line being written stands inside what is seen of the reply's text, of its paper and of the sheet. */
function lineInView(page: Page): Promise<string> {
  return page.evaluate(() => {
    const at = document.getSelection()!;
    const range = document.createRange();
    range.setStart(at.focusNode!, Math.max(0, at.focusOffset - 1));
    range.setEnd(at.focusNode!, at.focusOffset);
    const line = range.getBoundingClientRect();
    if (line.height === 0) return "the line has no box";
    for (const part of [".oh-sheet-dock .oh-composer-scroll", ".oh-sheet-dock .oh-composer", '.oh-sheet[data-kind="reading"]']) {
      const box = document.querySelector(part)!.getBoundingClientRect();
      if (line.top < box.top - 1 || line.bottom > box.bottom + 1)
        return `${part} ${Math.round(box.top)}-${Math.round(box.bottom)}, line ${Math.round(line.top)}-${Math.round(line.bottom)}`;
    }
    return "";
  });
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

  it.each([
    ["en", 360],
    ["de", 412],
  ] as const)("writing the first word moves nothing in a small reply, %s at %i", async (lang, width) => {
    const page = await shortWindow({ width, height: 420 }, true, lang);
    try {
      const words = (lang === "de" ? writeDe : writeEn).write;
      const foot = page.locator(".oh-sheet-dock .oh-composer-foot");
      const draft = foot.getByRole("button", { name: words.draft.verb, exact: true });
      await draft.waitFor();
      await settled(page);
      const at = () =>
        page.evaluate(() =>
          [".oh-composer-scroll", ".oh-composer-foot", ".oh-composer-send"].map((part) => {
            const box = document.querySelector(`.oh-sheet-dock ${part}`)!.getBoundingClientRect();
            return [Math.round(box.top), Math.round(box.bottom)];
          }),
        );
      const empty = await at();
      await page.locator('.oh-sheet-dock .oh-composer [contenteditable="true"][role="textbox"]').click();
      await page.keyboard.type("T");
      await settled(page);
      expect(await at()).toEqual(empty);
      // The press still says what it drafts from.
      await draft.click();
      await page.getByRole("menuitem", { name: words.draft.fromText, exact: true }).waitFor();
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

  it.each([
    [390, 844, 508],
    [390, 664, 364],
    [360, 640, 340],
  ])("on a phone of %i by %i the line and Send are reached above the keyboard", async (width, height, left) => {
    const page = await shortWindow({ width, height }, true);
    try {
      await wrapped(page);
      const editor = page.locator('.oh-sheet-dock .oh-composer [contenteditable="true"][role="textbox"]');
      await editor.focus();
      await page.setViewportSize({ width, height: left });
      await page.locator(".oh-sheet[data-writing-keyboard]").waitFor();
      await settled(page);
      expect(await lineInView(page), "the keyboard came: the line being written stands in view").toBe("");
      await wheelOver(page, 1200);
      const send = page.locator(".oh-sheet-dock").getByRole("button", { name: writeEn.write.send, exact: true });
      const s = (await send.boundingBox())!;
      const sh = (await page.locator('.oh-sheet[data-kind="reading"]').boundingBox())!;
      expect(s.y + s.height, "all of Send stands above the keyboard").toBeLessThanOrEqual(sh.y + sh.height + 1);
      await wheelOver(page, -4000);
      await page.keyboard.type(" And again.");
      await settled(page);
      expect(await lineInView(page), "a key brings the line back into view").toBe("");
    } finally {
      await page.context().close();
    }
  }, 120_000);

  it.each([
    [390, 664, 364],
    [360, 640, 340],
  ])("taking the only file off above the keyboard leaves the caret in its line, in view: %i by %i", async (width, height, left) => {
    const page = await shortWindow({ width, height }, true);
    try {
      await wrapped(page);
      await page.locator('.oh-sheet-dock input[type="file"]').setInputFiles({
        name: "glaze.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("Cobalt, 2 kg"),
      });
      const off = page.getByRole("button", { name: writeEn.write.files.remove.replace("{filename}", "glaze.txt") });
      await off.waitFor();
      // A finger puts the caret where it taps, here behind the last word; `focus()` alone leaves it before the first one in WebKit.
      await page.locator('.oh-sheet-dock .oh-composer [contenteditable="true"][role="textbox"]').evaluate((editor: HTMLElement) => {
        editor.focus();
        const at = getSelection()!;
        at.selectAllChildren(editor.lastElementChild!);
        at.collapseToEnd();
      });
      await page.setViewportSize({ width, height: left });
      await page.locator(".oh-sheet[data-writing-keyboard]").waitFor();
      await settled(page);
      await off.click();
      await off.waitFor({ state: "detached" });
      await settled(page);
      expect(await lineInView(page)).toBe("");
      await page.keyboard.type(" And again.");
      expect(await page.locator('.oh-sheet-dock .oh-composer [contenteditable="true"]').first().innerText()).toContain(
        `${SHORT} And again.`,
      );
    } finally {
      await page.context().close();
    }
  }, 120_000);

  it("taking a file off leaves the caret in the subject it was in", async () => {
    const page = await shortWindow();
    try {
      await wrapped(page);
      await page.locator('.oh-sheet-dock input[type="file"]').setInputFiles(
        ["glaze.txt", "kiln.txt"].map((name) => ({ name, mimeType: "text/plain", buffer: Buffer.from(name) })),
      );
      const subject = page.locator('.oh-sheet-dock [data-line="subject"] input');
      await subject.focus();
      for (const name of ["glaze.txt", "kiln.txt"]) {
        const off = page.getByRole("button", { name: writeEn.write.files.remove.replace("{filename}", name) });
        await off.click();
        await off.waitFor({ state: "detached" });
        expect(await subject.evaluate((field) => field === document.activeElement), `${name} is off`).toBe(true);
      }
    } finally {
      await page.context().close();
    }
  }, 120_000);

  it("leaves a reply scrolled away from its line where it stands when the window becomes lower", async () => {
    const page = await shortWindow({ width: 720, height: 510 });
    try {
      const editor = page.locator('.oh-sheet-dock .oh-composer [contenteditable="true"][role="textbox"]');
      await editor.click();
      for (let line = 1; line <= LINES; line++) {
        await page.keyboard.type(`Line ${line} of the glaze note.`);
        if (line < LINES) await page.keyboard.press("Enter");
      }
      const text = page.locator(".oh-sheet-dock .oh-composer-scroll");
      const scrolled = () => text.evaluate((el) => Math.round(el.scrollTop));
      expect(await scrolled(), "the text follows what is written").toBeGreaterThan(200);
      await wheelOver(page, -4000, ".oh-composer-scroll");
      expect(await scrolled(), "scrolled back to its beginning").toBe(0);
      await page.setViewportSize({ width: 720, height: 490 });
      await settled(page);
      expect(await scrolled(), "the beginning still stands").toBe(0);
    } finally {
      await page.context().close();
    }
  }, 120_000);

  it("keeps Send where it was scrolled to when the keyboard takes a little more", async () => {
    const page = await shortWindow({ width: 360, height: 640 }, true);
    try {
      await wrapped(page);
      await page.locator('.oh-sheet-dock [data-line="subject"] input').focus();
      await page.setViewportSize({ width: 360, height: 300 });
      await page.locator(".oh-sheet[data-writing-keyboard]").waitFor();
      await settled(page);
      const inPaper = (part: string) =>
        page.evaluate((over) => {
          const paper = document.querySelector(".oh-sheet-dock .oh-composer")!.getBoundingClientRect();
          const box = document.querySelector(over)!.getBoundingClientRect();
          return box.top >= paper.top - 1 && box.bottom <= paper.bottom + 1;
        }, part);
      const [send, subject] = [".oh-sheet-dock .oh-composer-send button", '.oh-sheet-dock [data-line="subject"] input'];
      expect(await inPaper(subject), "the keyboard came: the subject being written stands in view").toBe(true);
      await wheelOver(page, 1200);
      expect(await inPaper(send), "scrolled to Send").toBe(true);
      expect(await inPaper(subject), "and away from the subject").toBe(false);
      const at = await page.locator(".oh-sheet-dock .oh-composer").evaluate((el) => el.scrollTop);
      await page.setViewportSize({ width: 360, height: 290 });
      await settled(page);
      const now = await page.locator(".oh-sheet-dock .oh-composer").evaluate((el) => el.scrollTop);
      expect(Math.abs(now - at), "the reply did not scroll by itself").toBeLessThanOrEqual(1);
    } finally {
      await page.context().close();
    }
  }, 120_000);

  /* A phone without its keyboard, and with it: the empty lines under the cursor give way before Send does. */
  it.each([
    { height: 640, people: true },
    { height: 568, people: true },
    { height: 340, people: false },
  ])(
    "shows all of Send at once at $height px high, the recipients opened: $people",
    async ({ height, people }) => {
      const page = await shortWindow({ width: 360, height }, true);
      try {
        const text = page.locator(".oh-sheet-dock .oh-composer-scroll");
        const line = await text.evaluate((el) =>
          parseFloat(getComputedStyle(el.querySelector(".oh-composer-text")!).lineHeight),
        );
        const change = page.getByRole("button", { name: writeEn.write.reply.change, exact: true });
        if (people) await change.click();
        await settled(page);
        const seen = await page.evaluate(() => {
          const paper = document.querySelector(".oh-sheet-dock .oh-composer")!;
          const send = paper.querySelector(".oh-composer-send button")!.getBoundingClientRect();
          return { under: Math.round(send.bottom - paper.getBoundingClientRect().bottom), at: paper.scrollTop };
        });
        expect(seen.at, "nothing was scrolled for it").toBe(0);
        expect(seen.under, "Send stands on the reply's paper").toBeLessThanOrEqual(0);
        const lines = (await text.evaluate((el) => el.clientHeight)) / line;
        expect(lines, "two lines to write on at least").toBeGreaterThan(1.9);
        expect(Math.abs(lines - Math.round(lines)), "whole lines").toBeLessThan(0.1);
        // The text still grows with what is written.
        await page.locator('.oh-sheet-dock [contenteditable="true"][role="textbox"]').focus();
        for (let n = 1; n <= 9; n++) {
          await page.keyboard.type(`Line ${n}`);
          await page.keyboard.press("Enter");
        }
        await settled(page);
        const written = (await text.evaluate((el) => el.clientHeight)) / line;
        expect(written, "the written lines take their room").toBeGreaterThanOrEqual(Math.max(lines, 4) - 0.1);
      } finally {
        await page.context().close();
      }
    },
    120_000,
  );

  it.each([360, 320])("keeps the subject in view above the keyboard with a file attached, %i wide", async (width) => {
    const page = await shortWindow({ width, height: 640 }, true);
    try {
      await wrapped(page);
      await page
        .locator('input[type="file"]')
        .first()
        .setInputFiles([{ name: "plan.txt", mimeType: "text/plain", buffer: Buffer.from("Workshop") }]);
      await page.locator(".oh-sheet-dock .oh-attachroom").waitFor();
      await page.locator('.oh-sheet-dock [data-line="subject"] input').focus();
      await settled(page);
      await page.setViewportSize({ width, height: 340 });
      await page.locator(".oh-sheet[data-writing-keyboard]").waitFor();
      await settled(page);
      const cut = await page.evaluate(() => {
        const field = document.activeElement!.getBoundingClientRect();
        return [".oh-composer-envelope", ".oh-composer"].filter((part) => {
          const box = document.querySelector(`.oh-sheet-dock ${part}`)!.getBoundingClientRect();
          // The room can be exactly as high as the field: its padding may be cut by a few pixels, its words not.
          return field.top + 8 < box.top || field.bottom - 8 > box.bottom;
        });
      });
      expect(cut, "nothing cuts the words of the subject").toEqual([]);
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