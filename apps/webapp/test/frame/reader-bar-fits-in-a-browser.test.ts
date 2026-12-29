import { chromium, type Browser, type Locator, type Page } from "@playwright/test";
import { build } from "esbuild";
import { join } from "node:path";
import { afterAll, afterEach, expect, it } from "vitest";

/* The reader's action bar on a phone at every text size the setting offers: every drawn button stands
   inside the bar and inside the screen, never below a finger's worth of target. */

const origin = "https://mail.browser.test";
let browser: Browser;
let page: Page | undefined;
let js: string;
let css: string;

/* Built while the file is read: the page's bundle is seconds of work on a busy host, and a hook has ten. */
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
    banner: { js: "window.process = window.process || { env: {} };", },
    define: { "process.env.NODE_ENV": '"production"', "process.env.NEXT_PUBLIC_API_BASE": "undefined" },
  });
  js = bundle.outputFiles.find((file) => file.path.endsWith(".js"))!.text;
  css = bundle.outputFiles.find((file) => file.path.endsWith(".css"))!.text;
  browser = await chromium.launch();
}

afterEach(async () => {
  await page?.context().close();
  page = undefined;
});
afterAll(async () => {
  await browser?.close();
});

async function open(
  at: string,
  width: number,
  height: number,
  { zoom = 1, mono = false, german = false } = {},
) {
  page = await browser.newPage({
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
  await page.goto(`${origin}/demo${german ? "?de" : ""}#/${at}`);
  await page.locator(".fr-frame").waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const bar = page.locator(".rd-column .oh-actionpanel-bar").filter({ visible: true }).last();
  await bar.waitFor();
  /* The web door's own stamp for a size above the default: `zoom` and `--ui-zoom` on the root, the
     very pair the stylesheet reads back. The default size takes the stamp away again. */
  await page.evaluate(
    ({ zoom, mono }) => {
      if (zoom !== 1) {
        const root = document.documentElement.style;
        root.setProperty("zoom", String(zoom));
        root.setProperty("--ui-zoom", String(zoom));
      }
      if (mono) document.documentElement.dataset.face = "mono";
    },
    { zoom, mono },
  );
  // The bar measures its room again after the stamp; the next frames are the fitted ones.
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  }));
  return { page, bar };
}

interface Box {
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

async function boxes(bar: Locator): Promise<{ bar: Box; buttons: Box[] }> {
  return bar.evaluate((bar) => {
    const pick = (el: Element): Box => {
      const rect = el.getBoundingClientRect();
      const named = el as HTMLElement;
      return {
        label: named.getAttribute("aria-label") ?? "",
        x: Math.round(rect.x * 100) / 100,
        y: Math.round(rect.y * 100) / 100,
        width: Math.round(rect.width * 100) / 100,
        height: Math.round(rect.height * 100) / 100,
      };
    };
    const buttons = [...bar.querySelectorAll("button")]
      .filter((button) => !button.hasAttribute("hidden") && button.getBoundingClientRect().width > 0)
      .map(pick);
    return { bar: pick(bar), buttons };
  });
}

function expectEveryButtonFits(measured: { bar: Box; buttons: Box[] }, width: number) {
  expect(measured.buttons.length, "the bar draws its verbs").toBeGreaterThan(0);
  for (const button of measured.buttons) {
    const label = button.label || "(icon)";
    expect(button.x, `${label} inside the screen`).toBeGreaterThanOrEqual(-0.5);
    expect(button.x + button.width, `${label} inside the screen`).toBeLessThanOrEqual(width + 0.5);
    expect(button.x, `${label} inside the bar`).toBeGreaterThanOrEqual(measured.bar.x - 0.5);
    expect(button.x + button.width, `${label} inside the bar`).toBeLessThanOrEqual(
      measured.bar.x + measured.bar.width + 0.5,
    );
    expect(button.width, `${label} a finger's width`).toBeGreaterThanOrEqual(43.5);
    expect(button.height, `${label} a finger's height`).toBeGreaterThanOrEqual(43.5);
  }
}

it("keeps the reader bar inside the phone at one and a half times the text", async () => {
  const { bar } = await open("ohbox/m/techcheck", 390, 844, { zoom: 1.5 });
  expectEveryButtonFits(await boxes(bar), 390);
}, 20_000);

it("keeps the reader bar inside the phone at one and a quarter times the text in Mono", async () => {
  const { bar } = await open("ohbox/m/techcheck", 390, 844, { zoom: 1.25, mono: true });
  expectEveryButtonFits(await boxes(bar), 390);
}, 20_000);

it("keeps the reader bar inside the phone in German at one and a half times the text", async () => {
  const { bar } = await open("ohbox/m/techcheck", 360, 780, { zoom: 1.5, german: true });
  expectEveryButtonFits(await boxes(bar), 360);
}, 20_000);

/* The boxes below are what the bar drew at the default size before the bar was made to fit; they must
   not move by so much as a pixel when the size is the default. */
it("leaves every box where it stood at the full text size", async () => {
  const { bar } = await open("ohbox/m/techcheck", 390, 844);
  expect(await boxes(bar)).toEqual({
    bar: { label: "Actions", x: 18.5, y: 780, width: 353, height: 56 },
    buttons: [
      { label: "Reply", x: 24.5, y: 786, width: 98, height: 44 },
      { label: "Forward", x: 127.5, y: 786, width: 44, height: 44 },
      { label: "Later, Park, Resurface", x: 177.5, y: 786, width: 66, height: 44 },
      { label: "petra@makersfest.example goes to Ohbox", x: 249.5, y: 786, width: 66, height: 44 },
      { label: "More", x: 321.5, y: 786, width: 44, height: 44 },
    ],
  });
}, 20_000);