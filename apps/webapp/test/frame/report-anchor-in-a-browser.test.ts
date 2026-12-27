/**
 * THE REPORT'S PLACE, IN A REAL BROWSER. A verb's report with its Undo stands at the foot of the list it was pressed
 * in: beside the reading column it fills the list's measure a gap in from each side and a gap above the list's foot;
 * over a wide pane or a list that is the only column it keeps that measure in the column's middle; with the dock it is
 * one bar across the room above the dock. It never covers the reading column's actions or the dock.
 */
import { chromium, webkit, type Browser, type Page } from "@playwright/test";
import { build } from "esbuild";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";

const origin = "https://mail.browser.test";
const GAP = 12;
let chromiumBrowser: Browser;
let webkitBrowser: Browser;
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
  webkitBrowser = await webkit.launch();
}, 90_000);

afterEach(async () => {
  await page?.context().close();
  page = undefined;
});
afterAll(async () => {
  await chromiumBrowser?.close();
  await webkitBrowser?.close();
});

interface Look {
  readonly safari?: boolean;
  readonly dark?: boolean;
  readonly german?: boolean;
  readonly foldable?: boolean;
  readonly touch?: boolean;
  /** The zero layout: the phone's lone list beside an icon rail. */
  readonly zero?: boolean;
}

async function open(at: string, width: number, height: number, look: Look = {}) {
  const touch = look.touch ?? (width < 900 || Boolean(look.foldable));
  page = await (look.safari ? webkitBrowser : chromiumBrowser).newPage({
    viewport: { width, height },
    hasTouch: touch,
    isMobile: touch,
    reducedMotion: "reduce",
    colorScheme: look.dark ? "dark" : "light",
  });
  page.setDefaultTimeout(6_000);
  if (look.zero) {
    await page.addInitScript(() => {
      localStorage.setItem("ohmail.layout", "zero");
    });
  }
  if (look.foldable) {
    await page.addInitScript(() => {
      Object.defineProperty(window, "viewport", { configurable: true, value: { segments: [] } });
      Object.defineProperty(navigator, "devicePosture", { configurable: true, value: new EventTarget() });
    });
  }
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
  await page.goto(`${origin}/demo${look.german ? "?de" : ""}#/${at}`);
  await page.locator(".fr-frame").waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return page;
}

async function capture(page: Page, name: string) {
  const folder = process.env.OHMAIL_REPORT_ANCHOR_PROOF;
  if (!folder) return;
  const mask = await page.addStyleTag({
    content: `:is(.oh-row-address, .oh-messagehead-address, .oh-recipients-sender, .sc-identity, input[type=email]) {
      visibility: hidden !important; }`,
  });
  try {
    await page.screenshot({ path: join(folder, name + ".png") });
  } finally {
    await mask.evaluate((node) => node.parentNode?.removeChild(node));
  }
}

/** Press a sender's place verb on a row of the list (the Screener's decision, or a row's quick verb). */
async function press(page: Page, row = 0) {
  const verb = page.locator(".fr-list :is(.oh-row-place button, .oh-row-verb[data-place-verb])");
  await verb.nth(row).waitFor({ state: "attached" });
  await verb.nth(row).evaluate((button: HTMLElement) => button.click());
  const report = page.locator(".fr-report .oh-report:not([data-leaving])").last();
  await report.waitFor();
  await report.locator("button").first().waitFor();
  // Let the report settle where it is placed (the anchor follows the columns as they settle).
  await page.waitForTimeout(250);
  return report;
}

type Box = { left: number; right: number; top: number; bottom: number; width: number };

interface Geometry {
  readonly pill: Box;
  readonly rail: string;
  /** The list stands beside the reading column: the report fills the list's measure. */
  readonly beside: boolean;
  readonly column: Box;
  readonly frame: Box;
  readonly bars: readonly Box[];
  readonly dock: Box | null;
  readonly foot: Box | null;
  /** The rows of the list that stand under the report, in what the list shows of them. */
  readonly covered: readonly string[];
}

async function geometry(page: Page): Promise<Geometry> {
  return page.evaluate(() => {
    const box = (el: Element | null) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0
        ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width }
        : null;
    };
    const frame = document.querySelector<HTMLElement>(".fr-frame")!;
    const report = document.querySelector<HTMLElement>(".fr-report")!;
    const pill = [...report.querySelectorAll(".oh-report:not([data-leaving])")].pop()!;
    const wide = document.querySelector(".fr-main > .fr-wide:not([hidden])");
    const list = document.querySelector(".fr-main .fr-list");
    const reading = document.querySelector(".fr-reading[data-over]");
    const column = box(reading ?? wide ?? list ?? document.querySelector(".fr-main"))!;
    const bars = [...document.querySelectorAll(".fr-reading .oh-actionpanel-bar")].map(box).filter((b) => b !== null);
    return {
      pill: box(pill)!,
      rail: frame.dataset.rail ?? "",
      beside: !wide && !reading && document.querySelector(".fr-columns")?.getAttribute("data-columns") === "2",
      column,
      frame: box(frame)!,
      bars,
      dock: box(document.querySelector(".fr-dockbox")),
      foot: box(document.querySelector(".fr-list .pl-selection-foot")),
      covered: (() => {
        // What the list shows under the report: hit-tested with the report itself out of the way, so a row the list
        // cuts away under it does not count, and a row drawn under it does.
        const said = pill.getBoundingClientRect();
        report.style.visibility = "hidden";
        const hits = new Set<string>();
        for (let x = said.left + 4; x < said.right; x += (said.width - 8) / 6) {
          for (const y of [said.top + 2, said.top + said.height / 2, said.bottom - 2]) {
            const row = document.elementFromPoint(x, y)?.closest(".fr-list .oh-row[data-listing]");
            if (row) hits.add(row.querySelector(".oh-row-open")?.getAttribute("aria-label") ?? "");
          }
        }
        report.style.removeProperty("visibility");
        return [...hits];
      })(),
    };
  });
}

const overlaps = (a: Box, b: Box) =>
  a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;

/** The report's place, whatever the width: one anchor, one gap, nothing covered. */
function expectAnchored(g: Geometry, label: string) {
  const centre = (b: Box) => (b.left + b.right) / 2;
  for (const bar of g.bars) expect(overlaps(g.pill, bar), `${label}: clear of the reading actions`).toBe(false);
  if (g.dock) expect(overlaps(g.pill, g.dock), `${label}: clear of the dock`).toBe(false);
  if (g.rail === "dock") {
    // One bar across its room above the dock: centred on the window, the same gap in from each side.
    expect(Math.abs(centre(g.pill) - centre(g.frame)), `${label}: centred on the window`).toBeLessThanOrEqual(2);
    expect(g.pill.left - g.frame.left, `${label}: one gap in from the side`).toBeGreaterThanOrEqual(GAP);
    if (g.dock) {
      const gap = g.dock.top - g.pill.bottom;
      expect(gap, `${label}: a fixed gap above the dock`).toBeGreaterThanOrEqual(GAP - 1);
      expect(gap, `${label}: a fixed gap above the dock`).toBeLessThanOrEqual(GAP + 1);
    }
    return;
  }
  expect(Math.abs(centre(g.pill) - centre(g.column)), `${label}: centred on its column`).toBeLessThanOrEqual(2);
  if (g.beside) {
    // The list's measure exactly, however long the report: a long one takes a second line inside it.
    expect(Math.abs(g.pill.left - g.column.left - GAP), `${label}: one gap in from the list's side`).toBeLessThanOrEqual(1);
    expect(Math.abs(g.pill.right - (g.column.right - GAP)), `${label}: fills the list's measure`).toBeLessThanOrEqual(1);
  }
  if (!g.foot) expect(g.covered, `${label}: no row of the list under the report`).toEqual([]);
  const over = [...g.bars, ...(g.foot ? [g.foot] : [])].filter(
    (b) => b.left < g.pill.right && b.right > g.pill.left && b.bottom > g.column.bottom - 120,
  );
  if (over.length === 0) {
    const gap = g.column.bottom - g.pill.bottom;
    expect(gap, `${label}: a fixed gap above the column's foot`).toBeGreaterThanOrEqual(GAP - 1);
    expect(gap, `${label}: a fixed gap above the column's foot`).toBeLessThanOrEqual(GAP + 1);
  } else {
    for (const b of over) expect(g.pill.bottom, `${label}: above what stands at the foot`).toBeLessThanOrEqual(b.top);
  }
}

const PLACES = ["screener", "ohbox", "reads", "receipts", "triage/aside"] as const;
const WINDOWS = [
  [1440, 900],
  [1024, 768],
] as const;

it.each(WINDOWS.flatMap(([width, height]) => PLACES.map((at) => [at, width, height] as const)))(
  "stands at the foot of the %s list at %i px",
  async (at, width, height) => {
    const page = await open(at, width, height);
    await press(page);
    const g = await geometry(page);
    await capture(page, `${at.replace("/", "-")}-${width}-en-light`);
    expectAnchored(g, `${at} ${width}`);
  },
  30_000,
);

it.each([
  ["screener", 1440, 900, { dark: true, german: true }],
  ["ohbox", 1440, 900, { dark: true, german: true }],
  ["screener", 1024, 768, { dark: true, german: true }],
  ["screener", 1440, 900, { safari: true }],
  ["ohbox", 1024, 768, { safari: true, dark: true }],
] as const)("keeps its place in %s at %i px with another look", async (at, width, height, look) => {
  const page = await open(at, width, height, look);
  await press(page);
  const g = await geometry(page);
  const name = `${at}-${width}-${"german" in look ? "de" : "en"}-${"dark" in look ? "dark" : "light"}`;
  await capture(page, name + ("safari" in look ? "-webkit" : ""));
  expectAnchored(g, name);
}, 30_000);

it.each([
  ["ohbox", 1440, 900, false],
  ["ohbox", 1024, 768, false],
  ["ohbox", 1440, 900, true],
  ["screener", 1440, 900, false],
  ["screener", 1024, 768, true],
  ["receipts", 1440, 900, false],
] as const)("stays clear of the open letter's actions in %s at %i x %i px, German: %s", async (at, width, height, german) => {
  const page = await open(at, width, height, { german, dark: german });
  const firstRow = page.locator(".fr-list .oh-row[data-listing]").first();
  // The Screener's subject line offers the destinations under a pointer. Open its letter from the sender line.
  if (at === "screener") await firstRow.click({ position: { x: 80, y: 5 } });
  else await firstRow.locator(".oh-row-subject").click();
  if (at !== "receipts") await page.locator(".fr-reading .oh-actionpanel-bar").first().waitFor();
  // Another row's verb: the Screener's rows carry the place and its menu, the other lists three quick verbs.
  await press(page, at === "screener" ? 2 : 3);
  const g = await geometry(page);
  await capture(page, `${at}-letter-${width}-${german ? "de-dark" : "en-light"}`);
  if (at !== "receipts") expect(g.bars.length).toBeGreaterThan(0);
  expectAnchored(g, `${at} with a letter at ${width}`);
}, 30_000);

it.each([
  ["screener", false, false, false],
  ["ohbox", false, false, false],
  ["screener", true, true, false],
  ["ohbox", true, true, false],
  ["screener", false, false, true],
  ["ohbox", false, true, true],
] as const)("is one bar above the dock in %s on a phone, German: %s, dark: %s, Safari: %s", async (at, german, dark, safari) => {
  const page = await open(at, 390, 844, { german, dark, safari });
  await press(page);
  const g = await geometry(page);
  await capture(page, `${at}-390-${german ? "de" : "en"}-${dark ? "dark" : "light"}${safari ? "-webkit" : ""}`);
  expect(g.rail).toBe("dock");
  expectAnchored(g, `${at} 390`);
}, 30_000);

it("keeps its place on an unfolded phone", async () => {
  const page = await open("screener", 884, 1104, { foldable: true });
  await press(page);
  const g = await geometry(page);
  await capture(page, "screener-884-fold-en-light");
  expectAnchored(g, "screener 884");
}, 30_000);

it.each([
  [false, false],
  [true, true],
] as const)("keeps the keys' row whole above a report pressed on the row below, Safari: %s, German: %s", async (safari, german) => {
  const page = await open("reads", 1024, 600, { safari, german });
  const rows = page.locator(".fr-list .oh-row[data-listing]");
  await rows.first().waitFor();
  // The keys walk the list down to its fifth row.
  const at = () =>
    page.evaluate(() =>
      [...document.querySelectorAll(".fr-list .oh-row[data-listing]")].findIndex(
        (row) => row.hasAttribute("data-cursor") || row.querySelector('.oh-row-open[aria-pressed="true"], .oh-row-open[aria-current="true"]') !== null,
      ),
    );
  for (let step = 0; step < 12 && (await at()) < 4; step += 1) {
    await page.keyboard.press("j");
    await page.waitForTimeout(120);
  }
  const cursor = page.locator('.fr-list .oh-row[data-cursor], .fr-list .oh-row:has(> .oh-row-open:is([aria-pressed="true"], [aria-current="true"]))').first();
  // The keys stand on the fifth row; the place verb pressed is the next row's.
  await expect
    .poll(() => cursor.evaluate((row) => [...document.querySelectorAll(".fr-list .oh-row[data-listing]")].indexOf(row)))
    .toBe(4);
  const label = await cursor.locator(".oh-row-open").getAttribute("aria-label");
  await page.evaluate(() => {
    const rows = [...document.querySelectorAll(".fr-list .oh-row[data-listing]")];
    const next = rows[5]!.parentElement!.querySelector<HTMLElement>(".oh-row-verb[data-place-verb]")!;
    next.click();
  });
  await page.locator(".fr-report .oh-report:not([data-leaving]) button").first().waitFor();
  await page.waitForTimeout(250);
  await capture(page, `reads-cursor-1024-${german ? "de" : "en"}${safari ? "-webkit" : ""}`);
  const whole = await page.evaluate((name) => {
    const row = [...document.querySelectorAll(".fr-list .oh-row[data-listing]")].find((r) => r.querySelector(".oh-row-open")?.getAttribute("aria-label") === name)!;
    const r = row.getBoundingClientRect();
    const x = r.left + r.width / 3;
    return [r.top + 2, r.top + r.height / 2, r.bottom - 2].map(
      (y) => document.elementFromPoint(x, y)?.closest(".oh-row[data-listing]") === row,
    );
  }, label);
  expect(whole, "the row the keys stand on shows whole").toEqual([true, true, true]);
}, 40_000);

it.each([false, true])("moves no row when the report leaves a list scrolled to its end, Safari: %s", async (safari) => {
  const page = await open("reads", 1024, 520, { safari });
  await press(page);
  const scroller = page.locator(".fr-list .pl-scroll");
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await page.waitForTimeout(200);
  const tops = () =>
    page.evaluate(() =>
      Object.fromEntries(
        [...document.querySelectorAll(".fr-list .oh-row[data-listing]")].map((row) => [
          row.querySelector(".oh-row-open")?.getAttribute("aria-label"),
          Math.round(row.getBoundingClientRect().top),
        ]),
      ),
    );
  // The list draws its last rows a moment after the scroll: measured once it stands.
  let before = await tops();
  await expect
    .poll(async () => {
      const earlier = before;
      before = await tops();
      return JSON.stringify(before) === JSON.stringify(earlier);
    }, { interval: 200 })
    .toBe(true);
  await capture(page, `reads-end-1024-standing${safari ? "-webkit" : ""}`);
  await page.locator(".fr-report .oh-report").first().waitFor({ state: "detached", timeout: 15_000 });
  await page.waitForTimeout(300);
  await capture(page, `reads-end-1024-gone${safari ? "-webkit" : ""}`);
  // A last row drawn only now has not moved; every row that was measured stands.
  expect(await tops(), "every row where it stood").toMatchObject(before);
}, 40_000);

it.each([false, true])("follows the list's width as the person widens it, Safari: %s", async (safari) => {
  const page = await open("receipts", 1440, 900, { safari });
  await press(page);
  const before = (await page.locator(".fr-list").boundingBox())!;
  const handle = page.getByRole("separator", { name: "List width" });
  await handle.focus();
  for (let step = 0; step < 8; step += 1) await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await page.locator(".fr-list").boundingBox())!.width).toBeGreaterThan(before.width + 40);
  await page.waitForTimeout(250);
  const g = await geometry(page);
  await capture(page, `receipts-wider-1440${safari ? "-webkit" : ""}`);
  expectAnchored(g, "receipts widened");
}, 40_000);

it.each([
  [1440, 900, false, false],
  [1024, 768, true, false],
  [1440, 900, false, true],
  [1024, 768, true, true],
] as const)(
  "keeps a long report whole inside the list at %i x %i px, Safari: %s, German: %s",
  async (width, height, safari, german) => {
    const page = await open("screener", width, height, { safari, german });
    await page.getByRole("button", { name: german ? /anwenden$/ : /^Apply/ }).click();
    const said = page.locator(".fr-report .oh-report-said");
    await page
      .locator(".fr-report")
      .getByRole("button", { name: german ? /^Rückgängig/ : /^Undo/ })
      .waitFor();
    // The summary that follows the batch: "3 decisions applied (1 to Ohbox · …)", "3 Entscheidungen (…)".
    await expect
      .poll(() => said.last().textContent(), { timeout: 10_000 })
      .toMatch(german ? /Entscheidungen \(/ : /decisions applied/);
    await page.waitForTimeout(250);
    const g = await geometry(page);
    await capture(page, `screener-batch-${width}-${german ? "de" : "en"}${safari ? "-webkit" : ""}`);
    expectAnchored(g, `screener batch ${width}`);
    expect(
      await said.last().evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1),
    ).toBe(true);
  },
  40_000,
);

it.each([false, true])("keeps rows clear of the report in the zero layout's lone list, Safari: %s", async (safari) => {
  const page = await open("ohbox", 700, 800, { safari, zero: true });
  await press(page);
  const first = await geometry(page);
  await capture(page, `ohbox-700-zero${safari ? "-webkit" : ""}`);
  expectAnchored(first, "ohbox 700");
  // A letter opened over the list and closed again leaves the report and its band where they were.
  // Press where the subject is drawn. On a touch layout the row's open control takes the press.
  const drawn = (await page.locator(".fr-list .oh-row[data-listing] .oh-row-subject").nth(1).boundingBox())!;
  await page.mouse.click(drawn.x + Math.min(8, drawn.width / 2), drawn.y + drawn.height / 2);
  await page.locator(".fr-reading[data-over]").waitFor({ state: "attached" });
  await page.waitForTimeout(250);
  await page.keyboard.press("Escape");
  await page.locator(".fr-reading[data-over]").waitFor({ state: "detached" });
  expect(await page.locator(".fr-report .oh-report").count(), "the report still stands").toBeGreaterThan(0);
  await page.waitForTimeout(250);
  const g = await geometry(page);
  await capture(page, `ohbox-700-zero-after-letter${safari ? "-webkit" : ""}`);
  expectAnchored(g, "ohbox 700 after a letter");
  const band = await page.locator(".fr-frame").evaluate((el) => parseFloat(el.style.getPropertyValue("--fr-report-band")));
  expect(Math.abs(band - (g.column.bottom - g.pill.top + GAP)), "the band as high as the report stands").toBeLessThanOrEqual(2);
}, 40_000);

it.each([false, true])("opens the next sender's place menu whole while a decision's report stands, Safari: %s", async (safari) => {
  const page = await open("screener", 1440, 520, { safari });
  await press(page);
  // The next sender's menu: the second button of its place, beside the place itself.
  await page.locator(".fr-list .oh-row-place button").nth(1).click();
  const menu = page.getByRole("menu").first();
  await menu.waitFor();
  await page.waitForTimeout(250);
  await capture(page, `screener-menu-under-report-1440${safari ? "-webkit" : ""}`);
  expect(await page.locator(".fr-report .oh-report:not([data-leaving])").count(), "the report still stands").toBeGreaterThan(0);
  const hits = await menu.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return [r.top + 6, r.top + r.height / 2, r.bottom - 6].flatMap((y) =>
      [r.left + 8, r.left + r.width / 2, r.right - 8].map((x) => el.contains(document.elementFromPoint(x, y))),
    );
  });
  expect(hits, "the whole menu takes a press").toEqual(Array(9).fill(true));
}, 40_000);

it.each([
  ["reads", 1024, 520, false],
  ["ohbox", 1024, 480, false],
  ["receipts", 1024, 500, false],
  ["screener", 1024, 520, false],
  ["reads", 1024, 520, true],
  ["ohbox", 1024, 480, true],
] as const)("keeps the keys' row whole as they walk %s to its end under a report at %i x %i px, Safari: %s", async (at, width, height, safari) => {
  const page = await open(at, width, height, { safari });
  await press(page);
  for (let step = 0; step < 20; step += 1) {
    await page.keyboard.press("j");
    await page.waitForTimeout(60);
  }
  await page.waitForTimeout(250);
  expect(await page.locator(".fr-report .oh-report:not([data-leaving])").count(), "the report still stands").toBeGreaterThan(0);
  await capture(page, `${at}-walk-${width}${safari ? "-webkit" : ""}`);
  const whole = await page.evaluate(() => {
    const row = document.querySelector('.fr-list .oh-row[data-cursor], .fr-list .oh-row:has(> .oh-row-open:is([aria-pressed="true"], [aria-current="true"]))');
    if (!row) return ["no cursor row"];
    const r = row.getBoundingClientRect();
    const x = r.left + r.width / 3;
    return [r.top + 2, r.top + r.height / 2, r.bottom - 2].map((y) => document.elementFromPoint(x, y)?.closest(".oh-row[data-listing]") === row);
  });
  expect(whole, "the row the keys stand on shows whole").toEqual([true, true, true]);
}, 40_000);
