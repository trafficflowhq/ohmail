/**
 * THE WRITING LINE STAYS IN VIEW WHEN THE PAGE CHANGES ITS WIDTH: a phone that folds, a tablet that turns. The caret
 * that was in view before is in view after, without a key; a person who scrolled up to read stays there.
 */
import { execFileSync } from "node:child_process";
import { createReadStream, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { chromium, type Browser, type Page } from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import en from "../messages/en.json";

const types: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
};
const out = mkdtempSync(join(tmpdir(), "ohmail-fold-writing-line-"));
const server = createServer((request, response) => {
  const name = new URL(request.url ?? "/", "http://localhost").pathname.split("/").pop() || "index.html";
  createReadStream(join(out, name))
    .once("open", () => response.writeHead(200, { "content-type": types[extname(name)] ?? "application/octet-stream" }))
    .on("error", (error) => {
      if (response.headersSent) response.destroy(error);
      else response.writeHead(404).end();
    })
    .pipe(response);
});
let browser: Browser;
let base: string;

beforeAll(async () => {
  execFileSync(process.execPath, ["apps/webapp/test/send-frames/build-harness.mjs", "--out", out], { stdio: "ignore" });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The browser harness did not start.");
  base = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(out, { recursive: true, force: true });
});

const EDITOR = '.oh-composer:not([hidden]) .oh-composer-text [contenteditable="true"][role="textbox"]';

/** Where the native caret stands, and the room every box around the text leaves to be seen in. */
const caret = (page: Page) =>
  page.evaluate((selector) => {
    const editor = document.querySelector<HTMLElement>(selector)!;
    const selection = document.getSelection()!;
    const range = selection.getRangeAt(0).cloneRange();
    range.collapse(false);
    const rect = range.getBoundingClientRect();
    let top = 0;
    let bottom = innerHeight;
    for (let box = editor.parentElement; box !== null; box = box.parentElement) {
      if (getComputedStyle(box).overflowY === "visible") continue;
      const bounds = box.getBoundingClientRect();
      top = Math.max(top, bounds.top);
      bottom = Math.min(bottom, bounds.bottom);
    }
    const before = document.createRange();
    before.selectNodeContents(editor);
    before.setEnd(range.endContainer, range.endOffset);
    return {
      seen: rect.top >= top - 1 && rect.bottom <= bottom + 1,
      at: [Math.round(rect.top), Math.round(rect.bottom), Math.round(top), Math.round(bottom)],
      focused: document.activeElement === editor,
      letters: before.toString().length,
      text: editor.innerText,
    };
  }, EDITOR);

const rest = (page: Page) => page.waitForTimeout(900);

const LINE = {
  long: (line: number) => `Paragraph ${line} says how the kiln was loaded, which glaze went on which shelf and what came out whole.`,
  short: (line: number) => `Shelf ${line} came out whole.`,
};

async function writing(width: number, lines: keyof typeof LINE, touch = true): Promise<Page> {
  const page = await browser.newPage({
    viewport: { width, height: 780 }, hasTouch: touch, isMobile: touch, reducedMotion: "reduce", locale: "en",
  });
  await page.goto(`${base}/?lang=en#/ohbox`);
  await page.getByRole("button", { name: /Glaze delivery/ }).first().waitFor();
  await page.getByRole("button", { name: en.frame.dock.write }).first().click();
  const editor = page.locator(EDITOR);
  await editor.click();
  for (let line = 1; line <= 16; line += 1) {
    await page.keyboard.insertText(LINE[lines](line));
    if (line < 16) await page.keyboard.press("Enter");
  }
  await rest(page);
  return page;
}

it.each(["long", "short"] as const)("keeps the line being written in view when the page widens and narrows again (%s lines)", async (lines) => {
  const page = await writing(320, lines);
  try {
    const start = await caret(page);
    expect(start, "the letter is longer than its room, its end in view").toMatchObject({ seen: true, focused: true });
    let before = start;
    for (const [width, height] of [[720, 780], [320, 780], [780, 360], [320, 780]] as const) {
      await page.setViewportSize({ width, height });
      await rest(page);
      const now = await caret(page);
      expect(now, `at ${width} × ${height}: ${now.at.join(" ")}`).toMatchObject({
        seen: true, focused: true, letters: before.letters, text: before.text,
      });
      await page.keyboard.insertText(" And more.");
      await rest(page);
      before = await caret(page);
      expect(before.text.endsWith(" And more.")).toBe(true);
    }
  } finally {
    await page.close();
  }
}, 90_000);

it("leaves a person who scrolled up to read, and the field that holds the keys, where they are", async () => {
  const page = await writing(320, "long");
  try {
    await page.evaluate((selector) => {
      for (let box = document.querySelector<HTMLElement>(selector)!.parentElement; box !== null; box = box.parentElement)
        box.scrollTop = 0;
    }, EDITOR);
    await rest(page);
    expect((await caret(page)).seen, "the end is out of view").toBe(false);
    await page.setViewportSize({ width: 720, height: 780 });
    await rest(page);
    const tops = await page.evaluate((selector) => {
      const found: number[] = [];
      for (let box = document.querySelector<HTMLElement>(selector)!.parentElement; box !== null; box = box.parentElement)
        found.push(box.scrollTop);
      return Math.max(...found);
    }, EDITOR);
    expect(tops, "the page went back to the end by itself").toBe(0);
    const subject = page.getByRole("textbox", { name: "Subject" });
    await subject.focus();
    await page.setViewportSize({ width: 320, height: 780 });
    await rest(page);
    expect(await subject.evaluate((field) => document.activeElement === field)).toBe(true);
  } finally {
    await page.close();
  }
}, 60_000);

it("a person who scrolls up while the window still changes stays where they went", async () => {
  const page = await writing(640, "long", false);
  try {
    const port = page.locator(".oh-composer:visible .oh-composer-scroll").last();
    const box = (await port.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.setViewportSize({ width: 600, height: 780 });
    await page.mouse.wheel(0, -10_000);
    await page.waitForTimeout(50);
    // The window goes on changing before the scroll has come to rest.
    await page.setViewportSize({ width: 590, height: 780 });
    await rest(page);
    await rest(page);
    expect(await port.evaluate((el) => el.scrollTop)).toBe(0);
  } finally {
    await page.close();
  }
}, 60_000);

it("a window dragged narrower shows the line once, when it stands still", async () => {
  const page = await writing(640, "long", false);
  try {
    await page.evaluate(() => {
      const count = window as unknown as { shown: number };
      count.shown = 0;
      const port = [...document.querySelectorAll<HTMLElement>(".oh-composer-scroll")].at(-1)!;
      const own = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
      Object.defineProperty(port, "scrollTop", {
        configurable: true,
        get: () => own.get!.call(port) as number,
        set: (to: number) => { count.shown += 1; own.set!.call(port, to); },
      });
    });
    for (let width = 630; width >= 560; width -= 10) {
      await page.setViewportSize({ width, height: 780 });
      await page.waitForTimeout(60);
    }
    await rest(page);
    expect((await caret(page)).seen).toBe(true);
    expect(await page.evaluate(() => (window as unknown as { shown: number }).shown)).toBeLessThanOrEqual(1);
  } finally {
    await page.close();
  }
}, 60_000);
