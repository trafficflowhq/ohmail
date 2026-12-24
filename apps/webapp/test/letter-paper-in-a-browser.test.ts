import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PNG } from "pngjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * A DESIGNED LETTER STANDS ON ITS CARD AS A ROUNDED PANEL, IN A REAL ENGINE. A letter that paints its own full-width
 * ground (our address confirmation's beige page, a newsletter's backdrop) used to run from edge to edge of the card
 * with square ends: under the header and above Collapse the card's white surface stopped dead, and its rounded edge
 * and soft shadow read as cut into strips. Now the paper keeps a small gap from the card's edges and rounds its
 * corners, the card's own edge runs unbroken beside it, and the letter's text still starts on the sheet's text line.
 * Page: `letter-paper-in-a-browser/entry.tsx` (the kit's `Message` and the real `MessageBody`). Chromium and Firefox.
 */

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const pw = require_("@playwright/test") as typeof import("@playwright/test");
type Browser = Awaited<ReturnType<typeof pw.chromium.launch>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;
const ROOT = process.cwd();
const ORIGIN = "https://app.ohmail.test";
const SHEETS = [
  "packages/tokens/src/design/tokens.css",
  "packages/ui/src/mail/Reading/message.css",
  "packages/letter-body/src/message-body.css",
  "packages/letter-body/src/message-body-sheet.css",
].map((p) => readFileSync(join(ROOT, p), "utf8")).join("\n");
const HISTORY_SHEETS = [
  "packages/ui/src/base/base.css",
  "packages/ui/src/icons/icons.css",
  "packages/ui/src/mail/Reading/letter-history.css",
].map((p) => readFileSync(join(ROOT, p), "utf8")).join("\n");
const LEGACY_MESSAGE_SHEET = readFileSync(join(ROOT, "packages/ui/src/composites/message.css"), "utf8");
const REPLY_TEXT = "Friday works.\n\nOn Tuesday you wrote:\n> Are we still on?";
const REPLY_HTML = "<p>Friday works.</p><p>On Tuesday you wrote:</p><blockquote>Are we still on?</blockquote>";

const LETTERS = [
  { name: "the address confirmation", ground: [0xf0, 0xeb, 0xe3], html: readFileSync(join(ROOT, "packages/services/test/fixtures/mail/confirm-address.en.html"), "utf8") },
  {
    name: "a newsletter on a full-width coloured ground",
    ground: [0x2a, 0x6f, 0x4e],
    html: '<body style="margin:0;background:#2a6f4e"><table width="100%" bgcolor="#2a6f4e" style="background:#2a6f4e"><tr><td align="center" style="padding:40px 12px"><table width="600" style="width:100%;max-width:600px;background:#ffffff"><tr><td style="padding:32px;font:16px/24px Arial,sans-serif;color:#12100e">The weekly edition, on its own green page.</td></tr></table></td></tr></table></body>',
  },
];

let bundle = "";
const dirs: string[] = [];
beforeAll(async () => {
  const { build } = await import("esbuild");
  const out = mkdtempSync(join(tmpdir(), "ohmail-letter-paper-"));
  dirs.push(out);
  await build({
    entryPoints: [join(ROOT, "apps/webapp/test/letter-paper-in-a-browser/entry.tsx")],
    bundle: true, format: "iife", platform: "browser", target: ["es2020"], jsx: "automatic", outdir: out,
    alias: { "next-intl": join(ROOT, "apps/webapp/test/editor-feel/intl-shim.mjs") },
    loader: { ".css": "empty", ".svg": "empty", ".png": "empty", ".woff2": "empty", ".json": "json" },
    banner: { js: "window.process = window.process || { env: {} };" },
    define: { "process.env.NODE_ENV": '"production"', "process.env.NEXT_PUBLIC_API_BASE": "undefined" },
    logLevel: "warning",
  });
  bundle = readFileSync(join(out, "entry.js"), "utf8");
}, 120_000);
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

async function open(browser: Browser, width: number, history = false): Promise<Page> {
  const context = await browser.newContext({ viewport: { width, height: 1400 }, deviceScaleFactor: 1, colorScheme: "light" });
  const page = await context.newPage();
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/rig.js") return route.fulfill({ contentType: "application/javascript", body: bundle });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html${history && width <= 640 ? ' data-touch="1"' : ""}><meta charset="utf-8"><style>${SHEETS}${
        history ? HISTORY_SHEETS + (width > 640 ? LEGACY_MESSAGE_SHEET : "") : ""
      }</style><body style="margin:0"></body><script src="/rig.js"></script>`,
    });
  });
  await page.goto(`${ORIGIN}/index.html`);
  await page.waitForFunction(() => typeof (window as unknown as { rig?: unknown }).rig === "object");
  return page;
}

interface Laid {
  card: { left: number; right: number; top: number; bottom: number };
  paper: { left: number; right: number; top: number; bottom: number };
  cardPaint: number[];
  textAt: number;
  sheetText: number;
}

function laidOut(page: Page): Promise<Laid> {
  return page.evaluate(() => {
    const card = document.querySelector<HTMLElement>(".oh-message")!;
    const sheet = document.querySelector<HTMLElement>(".mb-sheet")!;
    const frame = sheet.querySelector<HTMLIFrameElement>(".mb-frame")!;
    const box = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    };
    const paint = getComputedStyle(card).backgroundColor.match(/\d+/g)!.slice(0, 3).map(Number);
    const body = frame.contentDocument!.body;
    return {
      card: box(card),
      paper: box(sheet),
      cardPaint: paint,
      textAt: frame.getBoundingClientRect().left + parseFloat(getComputedStyle(body).paddingLeft),
      sheetText: card.getBoundingClientRect().left + parseFloat(getComputedStyle(card).paddingLeft),
    };
  });
}

const near = (a: number[], b: number[], by = 8) => a.every((v, i) => Math.abs(v - b[i]!) <= by);

const ENGINES = [["chromium", pw.chromium], ["firefox", pw.firefox]] as const;
describe("the reader uses the design-system history handle", () => {
  let browser: Browser;
  beforeAll(async () => { browser = await pw.chromium.launch(); });
  afterAll(async () => { await browser?.close(); });

  it.each([
    { width: 390, path: "plain", html: null, text: REPLY_TEXT },
    { width: 1100, path: "plain", html: null, text: REPLY_TEXT },
    { width: 390, path: "framed", html: REPLY_HTML, text: "" },
    { width: 1100, path: "framed", html: REPLY_HTML, text: "" },
  ])("at $width px on the $path path", async ({ width, html, text }) => {
    const page = await open(browser, width, true);
    try {
      await page.evaluate(({ html, width, text }) => {
        const { rig } = window as unknown as {
          rig: { openCard(html: string | null, width: number, unread: boolean, text: string): void };
        };
        rig.openCard(html, width, false, text);
      }, { html, width, text });
      const show = page.getByRole("button", { name: "Show quoted text", exact: true });
      await show.waitFor();
      const handle = await show.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const body = el.parentElement!.getBoundingClientRect();
        const style = getComputedStyle(el);
        return {
          shared: el.matches(".oh-history-handle"),
          icon: el.firstElementChild?.matches("svg[aria-hidden=true]") ?? false,
          width: box.width,
          height: box.height,
          bodyWidth: body.width,
          offset: box.left - body.left,
          radius: parseFloat(style.borderTopLeftRadius),
          border: style.borderTopWidth,
          ring: style.boxShadow,
        };
      });
      expect.soft(handle.shared).toBe(true);
      expect.soft(handle.icon).toBe(true);
      expect.soft(handle.width).toBeLessThan(handle.bodyWidth / 2);
      expect.soft(handle.height).toBe(width === 390 ? 44 : 32);
      expect.soft(handle.offset).toBeCloseTo(0);
      expect.soft(handle.radius).toBeGreaterThan(10);
      expect.soft(handle.border).toBe("0px");
      expect.soft(handle.ring).toContain("inset");

      const paint = () => show.evaluate((el) => {
        const { backgroundColor, color } = getComputedStyle(el);
        return { backgroundColor, color };
      });
      const resting = await paint();
      expect(resting.backgroundColor).toBe("rgba(0, 0, 0, 0)");
      await show.hover();
      await expect.poll(async () => (await paint()).backgroundColor, {
        message: "The reader handle gains a fill on hover.",
      }).not.toBe(resting.backgroundColor);
      await expect.poll(async () => (await paint()).color, {
        message: "The reader handle changes its text color on hover.",
      }).not.toBe(resting.color);
      await page.mouse.move(0, 0);
      await expect.poll(paint).toEqual(resting);

      await show.click();
      const hide = page.getByRole("button", { name: "Hide quoted text", exact: true });
      await hide.waitFor();
      expect(await hide.getAttribute("aria-expanded")).toBe("true");
      expect.soft(await hide.evaluate((el) => el.matches(".oh-history-handle"))).toBe(true);
    } finally {
      await page.context().close();
    }
  });
});

for (const [engineName, engine] of ENGINES) {
  describe.runIf(existsSync(engine.executablePath()))(`${engineName}: a designed letter on its card`, () => {
    let browser: Browser | null = null;
    beforeAll(async () => { browser = await engine.launch(); }, 120_000);
    afterAll(async () => { await browser?.close(); });

    for (const { name, ground, html } of LETTERS)
      for (const width of [840, 390])
        for (const unread of [false, true])
          it(`${name} at ${width}${unread ? ", unread" : ""}: rounded paper inside the card's unbroken edge`, async () => {
            const page = await open(browser!, width);
            try {
              await page.evaluate(
                ([value, w, u]) => (window as unknown as { rig: { openCard(h: string, w: number, u: boolean): void } }).rig.openCard(value, w, u),
                [html, width, unread] as [string, number, boolean],
              );
              await page.locator(".mb [data-own-end]").waitFor({ state: "attached" });
              await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
              const m = await laidOut(page);
              const shot = PNG.sync.read(await page.screenshot());
              const at = (x: number, y: number) => {
                const i = (Math.round(y) * shot.width + Math.round(x)) * 4;
                return [shot.data[i]!, shot.data[i + 1]!, shot.data[i + 2]!];
              };
              const middle = (m.paper.top + m.paper.bottom) / 2;

              // The paper stands inside the card, a gap from each edge, never out to it.
              expect(m.paper.left - m.card.left, "gap at the card's left edge").toBeGreaterThanOrEqual(4);
              expect(m.card.right - m.paper.right, "gap at the card's right edge").toBeGreaterThanOrEqual(4);
              // The card's own surface runs unbroken beside the letter, on both sides.
              expect(at(m.card.left + 2, middle), "the card's left edge beside the letter").toSatisfy((p: number[]) => near(p, m.cardPaint));
              expect(at(m.card.right - 3, middle), "the card's right edge beside the letter").toSatisfy((p: number[]) => near(p, m.cardPaint));
              // The letter's own ground fills the paper, and its corners are round: the card shows at each corner.
              expect(at(m.paper.left + 12, middle), "the letter's own ground").toSatisfy((p: number[]) => near(p, ground, 12));
              for (const [x, y] of [[m.paper.left + 1, m.paper.top + 1], [m.paper.right - 2, m.paper.top + 1], [m.paper.left + 1, m.paper.bottom - 2], [m.paper.right - 2, m.paper.bottom - 2]] as const)
                expect(at(x, y), `the paper's corner at ${Math.round(x)},${Math.round(y)}`).toSatisfy((p: number[]) => near(p, m.cardPaint));
              // The letter keeps the sheet's text line, and a wide letter keeps nearly the card's whole width.
              expect(Math.abs(m.textAt - m.sheetText), "the letter's text on the sheet's line").toBeLessThanOrEqual(1);
              expect(m.paper.right - m.paper.left).toBeGreaterThanOrEqual(m.card.right - m.card.left - 32);
            } finally {
              await page.context().close();
            }
          }, 60_000);
  });
}
