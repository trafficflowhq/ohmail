/**
 * A REPLY UNDER WRITING SURVIVES THE PHONE FOLDING SHUT, in a real browser: the demo page over invented mail, a letter
 * open in one column with words in its reply editor, the window widens past the phone's width and narrows again. The
 * narrowing must not carry the keyboard out of the editor — the next words belong to the letter that is still open.
 * The two older cases guard the ordinary walks: the reader takes the keys when a letter is entered at phone width,
 * and when the window narrows with the keyboard on the list.
 */
import { chromium, type Browser, type Locator, type Page } from "@playwright/test";
import { build } from "esbuild";
import { join } from "node:path";
import { afterAll, afterEach, expect, it } from "vitest";

const origin = "https://mail.browser.test";
/** The demo letter to open: any row whose name carries this subject will do. */
const ROW = /Friday pizza/;
let chromiumBrowser: Browser;
let page: Page | undefined;
let js: string;
let css: string;

/* Built while the file is read, as the sister geometry test builds it: a hook has seconds. */
{
  const bundle = await build({
    logLevel: "silent",
    entryPoints: [join(__dirname, "demo-page/entry.tsx")],
    bundle: true,
    format: "iife",
    jsx: "automatic",
    write: false,
    outdir: "out",
    alias: { "next-intl": join(__dirname, "../editor-feel/intl-shim.mjs") },
    loader: { ".woff": "dataurl", ".woff2": "dataurl", ".svg": "dataurl", ".png": "dataurl", ".webp": "dataurl" },
    banner: { js: "window.process = window.process || { env: {} };" },
    define: { "process.env.NODE_ENV": '"production"', "process.env.NEXT_PUBLIC_API_BASE": "undefined" },
  });
  js = bundle.outputFiles.find((file) => file.path.endsWith(".js"))!.text;
  css = bundle.outputFiles.find((file) => file.path.endsWith(".css"))!.text;
  chromiumBrowser = await chromium.launch();
}

afterEach(async () => {
  await page?.context().close();
  page = undefined;
});
afterAll(async () => {
  await chromiumBrowser?.close();
});

async function open(width: number, height: number) {
  page = await chromiumBrowser.newPage({
    viewport: { width, height },
    hasTouch: true,
    isMobile: true,
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(6_000);
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/page.js") return route.fulfill({ contentType: "application/javascript", body: js });
    if (url.pathname === "/page.css") return route.fulfill({ contentType: "text/css", body: css });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1">
        <link rel="stylesheet" href="/page.css"></head><body class="mo-canvas app-body today">
        <div id="app" style="display:contents"></div><script src="/page.js"></script></body></html>`,
    });
  });
  await page.goto(`${origin}/demo#/ohbox`);
  await page.locator(".fr-frame").waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return page;
}

/** Two frames after the layout attribute says the new plan: the frame's own focus moves land after the commit. */
async function settled(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        requestAnimationFrame(() => requestAnimationFrame(() => done()));
      }),
  );
}

/** Where the keyboard stands: inside the element matching this selector, or nowhere near it. */
async function focusSitsIn(page: Page, selector: string): Promise<boolean> {
  return page.evaluate(
    (sel) => document.activeElement instanceof HTMLElement && !!document.activeElement.closest(sel),
    selector,
  );
}

/** The keyboard stands in this very editor node — not another one that replaced it. */
async function editorHoldsFocus(page: Page, editor: Locator): Promise<boolean> {
  const node = await editor.elementHandle();
  return node !== null && page.evaluate((el) => document.activeElement === el, node);
}

const REPLY_EDITOR = 'section.fr-reading .oh-composer [contenteditable="true"][role="textbox"]';

it("keeps the typing in the reply editor when the phone narrows over an open letter", async () => {
  const page = await open(320, 780);
  await page.getByRole("button", { name: ROW }).first().press("Enter");
  const over = page.locator("section.fr-reading[data-over]");
  await over.waitFor();
  await page.getByRole("button", { name: "Reply", exact: true }).first().tap();
  const editor = page.locator(REPLY_EDITOR).first();
  await editor.waitFor();
  await editor.click();
  await page.keyboard.type("One. ");
  await page.setViewportSize({ width: 720, height: 780 });
  await page.waitForFunction(() => document.querySelector(".fr-columns")?.getAttribute("data-columns") === "2");
  await settled(page);
  expect(await editorHoldsFocus(page, editor), "the same editor holds the keys as the window widens").toBe(true);
  await page.setViewportSize({ width: 320, height: 780 });
  await over.waitFor();
  await settled(page);
  expect(await editorHoldsFocus(page, editor), "the same editor holds the keys as the window narrows").toBe(true);
  await page.keyboard.type("two. ");
  const text = (await editor.textContent())!.replace(/\s+/g, " ").trim();
  expect(text, "the second phrase lands in the same editor").toBe("One. two.");
  const head = (await page.locator("section.fr-reading").textContent()) ?? "";
  expect(head, "the same letter stays open").toContain("Friday pizza");
}, 20_000);

it("hands the letter the keys when the phone narrows with the keyboard on the list", async () => {
  const page = await open(720, 780);
  await page.getByRole("button", { name: ROW }).first().press("Enter");
  await page.locator(".oh-row[data-open]").first().waitFor();
  await page.setViewportSize({ width: 320, height: 780 });
  await page.locator("section.fr-reading[data-over]").waitFor();
  await settled(page);
  expect(await focusSitsIn(page, "section.fr-reading"), "the reader takes the keys").toBe(true);
  await page.keyboard.press("Escape");
  await page.locator("section.fr-reading[data-over]").waitFor({ state: "detached" });
  expect(await focusSitsIn(page, "section.fr-list"), "Escape hands the keys back to the list").toBe(true);
}, 20_000);

it("hands the letter the keys when a row is entered at phone width", async () => {
  const page = await open(320, 780);
  await page.getByRole("button", { name: ROW }).first().press("Enter");
  await page.locator("section.fr-reading[data-over]").waitFor();
  await settled(page);
  expect(await focusSitsIn(page, "section.fr-reading"), "the reader takes the keys as the letter opens").toBe(true);
}, 20_000);