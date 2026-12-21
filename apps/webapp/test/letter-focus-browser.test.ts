import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * A CLICK INTO A FRAMED LETTER KEEPS THE APP'S KEYS, AND COPY STILL COPIES THE LETTER — in Chromium
 * and WebKit, which jsdom cannot stand in for: the frame's focus, its selection and where the
 * browser runs copy and select-all. Page: the real watcher (`letter-focus.ts`) over an
 * `iframe.mb-frame` with the reader's sandbox, on a routed origin.
 */

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const pw = require_("@playwright/test") as typeof import("@playwright/test");
type Browser = Awaited<ReturnType<typeof pw.chromium.launch>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;
const ROOT = process.cwd();
const ORIGIN = "https://app.ohmail.test";
const LETTER = `<p id="code">Your parcel code is ZX12345, keep it.</p>${"<p>Some more of the letter to read on with.</p>".repeat(80)}`;

let bundle = "";
const dirs: string[] = [];
beforeAll(async () => {
  const { build } = await import("esbuild");
  const out = mkdtempSync(join(tmpdir(), "ohmail-letter-focus-"));
  dirs.push(out);
  await build({
    stdin: {
      contents: `import { copyLetterSelection, holdLetterFocusWatch, selectWholeLetter } from "./letter-focus"; import { FRAME_SANDBOX, MessageBody } from "./MessageBody";
        import { createRoot } from "react-dom/client";
        import { createElement } from "react";
        import { Message } from "../../ui/src/mail/Reading/Message";
        import { CopyCode } from "../../app/src/reader/CopyCode";
        import { browserClipboard } from "../../app/src/host/browser/clipboard";
        import { TextProvider } from "../../app/src/text";
        import messages from "../../app/messages/reader.en.json";
        function draw(open) {
          const text = "012345";
          const html = '<table width="600"><tr><td><strong>' + text + '</strong></td></tr></table>';
          const head = createElement(TextProvider, { messages, locale: "en", timeZone: "UTC" },
            createElement(CopyCode, { text, copy: browserClipboard(window) }));
          createRoot(document.getElementById("reader")).render(createElement(Message,
            { head, clip: { open, word: open ? "Collapse" : "Expand" } },
            createElement(MessageBody, { owner: null, html, text, look: "reader", fitDesign: true })));
        }
        window.rig = { draw, FRAME_SANDBOX, hold: () => holdLetterFocusWatch(window), copy: copyLetterSelection, all: selectWholeLetter };`,
      resolveDir: join(ROOT, "packages/letter-body/src"), loader: "ts", sourcefile: "rig.ts",
    },
    bundle: true, format: "iife", platform: "browser", target: ["es2020"], jsx: "automatic", outfile: join(out, "rig.js"),
    alias: { "next-intl": join(ROOT, "apps/webapp/test/editor-feel/intl-shim.mjs") },
    loader: { ".css": "empty", ".svg": "empty", ".png": "empty", ".woff2": "empty", ".json": "json" },
    banner: { js: "window.process = window.process || { env: {} };" },
    define: { "process.env.NODE_ENV": '"production"', "process.env.NEXT_PUBLIC_API_BASE": "undefined" },
    logLevel: "warning",
  });
  bundle = readFileSync(join(out, "rig.js"), "utf8");
}, 120_000);
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

async function open(browser: Browser, content: string | boolean = LETTER): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 900, height: 700 } });
  const page = await context.newPage();
  await page.route(`${ORIGIN}/**`, (route) => {
    if (new URL(route.request().url()).pathname === "/rig.js") return route.fulfill({ contentType: "application/javascript", body: bundle });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><meta charset="utf-8"><body style="margin:0"><p id="app">Inbox list and toolbar</p>` +
        `<textarea id="paste" style="width:400px;height:40px"></textarea><button id="menu-copy">Copy</button>` +
        `<button id="menu-all">Select all</button><div id="reader"></div></body><script src="/rig.js"></script>`,
    });
  });
  await page.goto(`${ORIGIN}/index.html`);
  await page.waitForFunction(() => typeof (window as unknown as { rig?: unknown }).rig === "object");
  await page.evaluate((letter) => {
    if (typeof letter === "boolean") {
      (window as unknown as { rig: { draw(open: boolean): void } }).rig.draw(letter);
      return;
    }
    const w = window as unknown as {
      rig: { FRAME_SANDBOX: string; hold: () => void; copy: (f: HTMLIFrameElement) => boolean; all: (f: HTMLIFrameElement) => void };
      keys: string[];
    };
    w.keys = [];
    document.addEventListener("keydown", (e) => w.keys.push(e.key));
    // The window blurs each time the letter takes the focus.
    window.addEventListener("blur", () => w.keys.push("(letter)"));
    const f = document.createElement("iframe");
    f.className = "mb-frame";
    f.setAttribute("sandbox", w.rig.FRAME_SANDBOX);
    f.style.cssText = "width:800px;height:500px;border:0";
    f.srcdoc = `<!doctype html><html><body>${letter}</body></html>`;
    document.getElementById("reader")!.append(f);
    w.rig.hold();
    // The app's own menu over the letter (the desktop's, where the engine's would open): its Copy and Select all.
    document.getElementById("menu-copy")!.addEventListener("click", () => w.rig.copy(f));
    document.getElementById("menu-all")!.addEventListener("click", () => w.rig.all(f));
  }, content);
  if (typeof content === "string") {
    await page.waitForFunction(() => document.querySelector("iframe")?.contentDocument?.getElementById("code") != null);
  }
  return page;
}

const state = (page: Page) => page.evaluate(() => {
  const f = document.querySelector("iframe")!;
  return {
    keys: (window as unknown as { keys: string[] }).keys.slice(),
    inLetter: document.activeElement === f,
    letterSelection: f.contentDocument!.getSelection()!.toString().length,
    appSelection: document.getSelection()!.toString().length,
  };
});

/**
 * What the clipboard holds, read by pasting it into the app's own field. Playwright's WebKit on Linux
 * runs no copy or select-all key on a page's own selection (the control reads it), so the app's own
 * copy and select-all are read only where the engine runs them; the letter's are read everywhere.
 */
async function pasted(page: Page): Promise<string> {
  await page.evaluate(() => { (document.getElementById("paste") as HTMLTextAreaElement).value = ""; });
  await page.click("#paste");
  await page.keyboard.press("ControlOrMeta+v");
  return page.evaluate(() => (document.getElementById("paste") as HTMLTextAreaElement).value);
}

const ENGINES = [["chromium", pw.chromium], ["webkit", pw.webkit]] as const;
for (const [name, engine] of ENGINES) {
  describe.runIf(existsSync(engine.executablePath()))(`${name}: a click into a framed letter`, () => {
    let browser: Browser | null = null;
    beforeAll(async () => { browser = await engine.launch(); }, 120_000);
    afterAll(async () => { await browser?.close(); });
    let copies = false;

    it("control: a selection in the app is copied by the key (where the engine copies at all)", async () => {
      const page = await open(browser!);
      try {
        await page.click("#app", { clickCount: 3 });
        await page.keyboard.press("ControlOrMeta+c");
        copies = (await pasted(page)).includes("Inbox list and toolbar");
        if (name === "chromium") expect(copies).toBe(true);
      } finally {
        await page.context().close();
      }
    }, 60_000);

    it("select a code, copy it, read on: j and Escape reach the app and the code is on the clipboard", async () => {
      const page = await open(browser!);
      try {
        await page.frameLocator("iframe").locator("#code").dblclick({ position: { x: 150, y: 8 } });
        const word = await page.evaluate(() => document.querySelector("iframe")!.contentDocument!.getSelection()!.toString());
        expect(word.length, "the double-click selected nothing: the case is not exercised").toBeGreaterThan(0);
        await page.waitForTimeout(400);
        expect((await state(page)).inLetter, "the held selection kept the focus in the letter").toBe(false);
        await page.keyboard.press("ControlOrMeta+c");
        await page.waitForTimeout(500);
        await page.keyboard.press("j");
        await page.keyboard.press("Escape");
        const s = await state(page);
        expect(s.keys.slice(s.keys.lastIndexOf("Control")), "the letter took the keys")
          .toEqual(["Control", "c", "j", "Escape"]);
        expect(s.inLetter).toBe(false);
        expect(s.letterSelection, "the selection was dropped").toBe(word.length);
        expect(await pasted(page)).toBe(word);
      } finally {
        await page.context().close();
      }
    }, 60_000);

    it("text selected in the app first, then in the letter: the copy key copies the letter's text", async () => {
      const page = await open(browser!);
      try {
        // A selection left in the app: a person's own, or the word a context click picks on macOS.
        await page.click("#app", { clickCount: 3 });
        expect((await state(page)).appSelection, "the app's text was not selected: the case is not exercised")
          .toBeGreaterThan(0);
        await page.frameLocator("iframe").locator("#code").dblclick({ position: { x: 150, y: 8 } });
        const word = await page.evaluate(() => document.querySelector("iframe")!.contentDocument!.getSelection()!.toString());
        expect(word.length, "the double-click selected nothing: the case is not exercised").toBeGreaterThan(0);
        await page.waitForTimeout(400);
        const s = await state(page);
        expect(s.inLetter, "the held selection kept the focus in the letter").toBe(false);
        expect.soft(s.appSelection, "the press in the letter left the app's selection standing").toBe(0);
        await page.keyboard.press("ControlOrMeta+c");
        await page.waitForTimeout(400);
        expect(await pasted(page), "the copy key copied the app's old selection, not the letter's").toBe(word);
      } finally {
        await page.context().close();
      }
    }, 60_000);

    it("click, select all, copy: the whole letter is selected and copied, not the app", async () => {
      const page = await open(browser!);
      try {
        await page.frameLocator("iframe").locator("#code").click();
        await page.waitForTimeout(400);
        expect((await state(page)).inLetter, "the plain click kept the focus in the letter").toBe(false);
        await page.keyboard.press("ControlOrMeta+a");
        const s = await state(page);
        expect(s.letterSelection).toBeGreaterThan(3000);
        expect(s.appSelection).toBe(0);
        await page.waitForTimeout(400);
        await page.keyboard.press("ControlOrMeta+c");
        await page.waitForTimeout(400);
        expect(await pasted(page)).toContain("Your parcel code is ZX12345");
        await page.keyboard.press("Escape");
        expect((await state(page)).keys).toContain("Escape");
      } finally {
        await page.context().close();
      }
    }, 60_000);

    it("the app's menu over the letter: Copy copies its selection, and the copy key copies it after Select all", async () => {
      const page = await open(browser!);
      try {
        await page.frameLocator("iframe").locator("#code").dblclick({ position: { x: 150, y: 8 } });
        const word = await page.evaluate(() => document.querySelector("iframe")!.contentDocument!.getSelection()!.toString());
        expect(word.length, "the double-click selected nothing: the case is not exercised").toBeGreaterThan(0);
        await page.waitForTimeout(400);
        await page.click("#menu-copy");
        await page.waitForTimeout(300);
        expect(await pasted(page), "the menu's Copy missed the letter's selection").toBe(word);
        await page.click("#menu-all");
        expect((await state(page)).letterSelection).toBeGreaterThan(3000);
        await page.keyboard.press("ControlOrMeta+c");
        await page.waitForTimeout(400);
        expect(await pasted(page), "the copy key after the menu's Select all missed the letter").toContain(
          "Some more of the letter to read on with.",
        );
      } finally {
        await page.context().close();
      }
    }, 60_000);

    it("Tab reaches the links after clicking the heading inside the letter", async () => {
      const page = await open(
        browser!,
        '<h2 id="code">Route notes</h2><p><a href="#ridge">Ridge</a> <a href="#marsh">Marsh</a></p>',
      );
      try {
        const frame = page.frameLocator("iframe");
        await frame.getByRole("heading", { name: "Route notes" }).click();
        await expect.poll(async () => (await state(page)).inLetter).toBe(false);
        for (const name of ["Ridge", "Marsh"]) {
          await page.keyboard.press("Tab");
          const link = frame.getByRole("link", { name });
          expect(await link.evaluate((el) => el === el.ownerDocument.activeElement)).toBe(true);
        }
      } finally {
        await page.context().close();
      }
    }, 60_000);

    it("control: once the app is pressed, select all and copy are the app's own again", async () => {
      const page = await open(browser!);
      try {
        await page.frameLocator("iframe").locator("#code").dblclick({ position: { x: 150, y: 8 } });
        await page.waitForTimeout(400);
        await page.click("#app", { clickCount: 3 });
        await page.keyboard.press("ControlOrMeta+c");
        expect((await state(page)).keys.at(-1), "the app's own copy was routed to the letter").toBe("c");
        if (copies) expect(await pasted(page)).toContain("Inbox list and toolbar");
        await page.click("#app");
        await page.keyboard.press("ControlOrMeta+a");
        const s = await state(page);
        expect(s.inLetter).toBe(false);
        expect(s.letterSelection, "select-all went to the letter").toBeLessThan(100);
        if (copies) expect(s.appSelection).toBeGreaterThan(0);
      } finally {
        await page.context().close();
      }
    }, 60_000);
  });
}

for (const [name, engine] of [...ENGINES, ["firefox", pw.firefox] as const]) {
  describe.runIf(existsSync(engine.executablePath()))(`${name}: reading a verification code`, () => {
    it("keeps the selection for copying and keyboard adjustment in a folded and open letter", async () => {
      const browser = await engine.launch();
      try {
        for (const expanded of [false, true]) {
          const page = await open(browser, expanded);
          const code = page.frameLocator("iframe").getByText("012345", { exact: true });
          await code.waitFor({ timeout: 5000 });
          const box = (await code.boundingBox())!;
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await page.mouse.down({ clickCount: 2 });
          const highlight = await code.screenshot();
          await page.mouse.up({ clickCount: 2 });
          await code.dblclick();
          const selected = () => code.evaluate((el) => el.ownerDocument.getSelection()?.toString());
          expect(await selected()).toBe("012345");
          await page.waitForTimeout(3000);
          expect.soft((await code.screenshot()).equals(highlight), "the highlight faded after release").toBe(true);
          // The shortcut handoff can also happen later, when the window returns to the front.
          await page.evaluate(() => window.focus());
          expect.soft((await code.screenshot()).equals(highlight), "the highlight faded on handoff").toBe(true);
          expect(await selected()).toBe("012345");
          await page.keyboard.press("Shift+ArrowLeft");
          expect(await selected()).toBe("01234");
          await page.keyboard.press("Shift+ArrowRight");
          expect(await selected()).toBe("012345");
          await page.keyboard.press("ControlOrMeta+c");
          expect(await pasted(page)).toBe("012345");
          if (name === "chromium") {
            await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
            await page.evaluate(() => navigator.clipboard.writeText(""));
            await page.getByRole("button", { name: "Copy code" }).click({ timeout: 3000 });
            await page.getByRole("button", { name: "Copied" }).waitFor({ timeout: 3000 });
            expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("012345");
          }
          await page.context().close();
        }
      } finally {
        await browser.close();
      }
    }, 60_000);
  });
}
