import { chromium, webkit, type Browser, type Page } from "@playwright/test";
import { build } from "esbuild";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";

/*
 * A list row says who wrote on ONE line: the name, then the address in the lighter style, cut first when the line is
 * short. Nothing stacks the address under the name (2.1.28 did, in every narrow list column). A click in the middle of
 * the row still lands on the row's open target and opens the letter.
 */
const origin = "https://mail.browser.test";
let chromiumBrowser: Browser;
let webkitBrowser: Browser | undefined;
let page: Page | undefined;
let js: string;
let css: string;

beforeAll(async () => {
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
}, 90_000);

afterEach(async () => {
  await page?.context().close();
  page = undefined;
});
afterAll(async () => {
  await chromiumBrowser?.close();
  await webkitBrowser?.close();
});

async function visit(safari: boolean, at: string, width: number) {
  const touch = width < 500;
  if (safari) webkitBrowser ??= await webkit.launch();
  page = await (safari ? webkitBrowser! : chromiumBrowser).newPage({
    viewport: { width, height: 900 },
    hasTouch: touch,
    isMobile: touch,
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(5000);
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
  await page.goto(`${origin}/demo#/${at}`);
  await page.locator(".oh-row:visible").first().waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return page;
}

/** Each row's name and visible address: the top of their first drawn line, and what a click in the row's middle hits. */
function senderLines(p: Page) {
  return p.evaluate(() => {
    const firstLine = (el: Element) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return [...range.getClientRects()].find((rect) => rect.width > 0);
    };
    return [...document.querySelectorAll<HTMLElement>(".oh-row:has(.oh-row-who)")].flatMap((row) => {
      const box = row.getBoundingClientRect();
      // Only rows wholly in view, clear of the phone's bottom bar; the Screener's other sections lie beside the view.
      if (box.height === 0 || box.top < 0 || box.bottom > innerHeight - 120 || box.left < 0 || box.right > innerWidth)
        return [];
      // A row under another layer (a Screener section not shown) is not drawn: its own circle is not where it is.
      const face = row.querySelector(".oh-row-face")?.getBoundingClientRect();
      const atFace = face && document.elementFromPoint(face.left + face.width / 2, face.top + face.height / 2);
      if (!atFace || !row.parentElement!.contains(atFace)) return [];
      // A Search hit is a button itself; a listed row has its open target under the text.
      const target = row.querySelector(".oh-row-open") ?? row;
      const open = target.getBoundingClientRect();
      const middle = document.elementFromPoint(open.left + open.width / 2, open.top + open.height / 2);
      const who = row.querySelector(".oh-row-who");
      const address = row.querySelector(".oh-row-address-words, .oh-row-address[data-domain]");
      const name = who && firstLine(who);
      const said = address && firstLine(address);
      // An address that has left a full line (it wraps out of sight, as it always did) is not drawn: no line to share.
      const hit = said && document.elementFromPoint(said.left + Math.min(4, said.width / 2), said.top + said.height / 2);
      const drawn = Boolean(hit && address!.parentElement!.contains(hit));
      const whole = address?.getBoundingClientRect();
      const nameBox = who?.getBoundingClientRect();
      return [
        {
          id: row.dataset.id ?? "",
          // The Screener's address keeps its domain whole: a long one takes two lines, centred beside the name.
          domain: address?.hasAttribute("data-domain") ?? false,
          apart: name && said && drawn ? Math.round(Math.abs(said.top - name.top)) : null,
          beside: Boolean(
            nameBox && whole && whole.left >= nameBox.right - 2 && whole.top <= nameBox.top + 3 && whole.bottom >= nameBox.bottom - 3,
          ),
          middle:
            middle === target ||
            (middle !== null &&
              row.contains(middle) &&
              [null, target].includes(middle.closest("button, a, [role=button], [role=checkbox]"))),
        },
      ];
    });
  });
}

const PLACES = ["ohbox", "reads", "receipts", "screener", "search?q=a"];

for (const safari of [false, true]) {
  for (const width of [1280, 1440, 900, 390]) {
    it(`keeps the name and the address on one line in every list at ${width}, WebKit ${safari}`, async () => {
      for (const place of PLACES) {
        // On the phone News and Receipts are cards with a reader head, not rows, and the Screener row keeps its own
        // layout of 2.1.27: the address beside the choices, under the name.
        if (width < 500 && (place === "reads" || place === "receipts" || place === "screener")) continue;
        const p = await visit(safari, place, width);
        const rows = await senderLines(p);
        const lined = rows.filter((row) => row.apart !== null);
        expect.soft(lined.length, `${place}: rows with a drawn address`).toBeGreaterThan(0);
        for (const row of lined) {
          if (row.domain) expect.soft(row.beside, `${place} ${row.id}: address beside the name`).toBe(true);
          else expect.soft(row.apart, `${place} ${row.id}: address on the name's line`).toBeLessThanOrEqual(3);
        }
        for (const row of rows) expect.soft(row.middle, `${place} ${row.id}: the row's middle opens it`).toBe(true);
        await p.context().close();
        page = undefined;
      }
    }, 120_000);
  }

  it(`opens the letter from a click in the middle of an Ohbox row, WebKit ${safari}`, async () => {
    for (const width of [1280, 900]) {
      const p = await visit(safari, "ohbox", width);
      const open = p.locator(".oh-row[data-listing]").nth(3).locator(".oh-row-open");
      const id = await p.locator(".oh-row[data-listing]").nth(3).getAttribute("data-id");
      await open.click();
      await expect.poll(() => p.evaluate(() => location.hash)).toContain(`/m/${id}`);
      await p.context().close();
      page = undefined;
    }
  }, 60_000);
}
