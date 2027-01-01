import { chromium, webkit, type Browser, type Page } from "@playwright/test";
import { build } from "esbuild";
import { join } from "node:path";
import { afterAll, afterEach, expect, it } from "vitest";

const origin = "https://mail.browser.test";
let chromiumBrowser: Browser;
let webkitBrowser: Browser;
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
    banner: { js: "window.process = window.process || { env: {} };" },
    define: { "process.env.NODE_ENV": '"production"', "process.env.NEXT_PUBLIC_API_BASE": "undefined" },
  });
  js = bundle.outputFiles.find((file) => file.path.endsWith(".js"))!.text;
  css = bundle.outputFiles.find((file) => file.path.endsWith(".css"))!.text;
  chromiumBrowser = await chromium.launch();
  webkitBrowser = await webkit.launch();
}

afterEach(async () => {
  await page?.context().close();
  page = undefined;
});
afterAll(async () => {
  await chromiumBrowser?.close();
  await webkitBrowser?.close();
});

async function open(
  at: string,
  width: number,
  height: number,
  { safari = false, dark = false, touch = true, foldable = false, german = false } = {},
) {
  page = await (safari ? webkitBrowser : chromiumBrowser).newPage({
    viewport: { width, height },
    hasTouch: touch,
    isMobile: touch,
    reducedMotion: "reduce",
    colorScheme: dark ? "dark" : "light",
  });
  page.setDefaultTimeout(6_000);
  if (foldable) {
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
  await page.goto(`${origin}/demo${german ? "?de" : ""}#/${at}`);
  await page.locator(".fr-frame").waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return page;
}

async function capture(page: Page, name: string) {
  const folder = process.env.OHMAIL_PHONE_GEOMETRY_PROOF;
  if (!folder) return;
  const mask = await page.addStyleTag({
    content: `
      :is(.oh-row-address, .oh-messagehead-address, .oh-recipients-sender, .sc-identity, input[type=email]) {
        visibility: hidden !important;
      }
    `,
  });
  try {
    await page.screenshot({ path: join(folder, name + ".png") });
  } finally {
    await mask.evaluate((node) => {
      node.parentNode?.removeChild(node);
    });
  }
}

it.each([
  [360, 780],
  [390, 844],
  [600, 780],
  [674, 698],
])("keeps scrolled rows clear of the dock at %i px", async (width, height) => {
  const page = await open("ohbox", width, height, { dark: width === 674 });
  const list = page.locator(".ob-scroll").filter({ visible: true });
  await list.locator('.oh-row[data-listing]').first().waitFor();
  await list.evaluate((el) => { el.scrollTop = 120; });
  await capture(page, `dock-${width}`);
  const dock = (await page.locator(".fr-dockbox").boundingBox())!;
  expect((await list.boundingBox())!.y + (await list.boundingBox())!.height).toBeLessThanOrEqual(dock.y);
}, 20_000);

it.each([
  [402, 874, false],
  [466, 678, true],
] as const)("hides the keyboard outline around the touch reader at %i px", async (width, height, dark) => {
  const page = await open("ohbox/m/techcheck", width, height, { safari: true, dark });
  await page.getByRole("button", { name: "Reply", exact: true }).first().waitFor();
  const dialog = page.locator(".fr-reading[data-over]");
  await dialog.waitFor();
  await capture(page, `reader-${width}`);
  expect(await dialog.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("none");
}, 20_000);

it("suppresses the focused Mono list ring on the touch tablet", async () => {
  const page = await open("ohbox", 1032, 1268, { safari: true, dark: true });
  const list = page.locator('.fr-list > .oh-sheet[data-kind="list"][data-focused]');
  await list.waitFor();
  const { touch, plain, keyboard } = await list.evaluate((sheet) => {
    const root = document.documentElement;
    root.dataset.face = "mono";
    root.dataset.zone = "list";
    // Give the focus ring a distinct color so the keyboard control proves the rule can paint.
    const node = sheet as HTMLElement;
    node.style.setProperty("--focus", "red");
    node.style.transition = "none";
    const shadow = () => getComputedStyle(sheet).boxShadow;
    const touch = shadow();
    sheet.removeAttribute("data-focused");
    const plain = shadow();
    sheet.setAttribute("data-focused", "");
    root.dataset.touch = "0";
    const keyboard = shadow();
    root.dataset.touch = "1";
    node.style.removeProperty("--focus");
    node.style.removeProperty("transition");
    return { touch, plain, keyboard };
  });
  expect(keyboard).not.toBe(plain);
  expect(touch).toBe(plain);
  await capture(page, "list-1032");
}, 20_000);

it("keeps the iPad reader panel close to a short message", async () => {
  const page = await open("ohbox/m/techcheck", 1032, 1268, { safari: true });
  const article = page.locator(".rd-column [data-reader-card]").last();
  const bar = page.locator(".rd-column .oh-actionpanel-bar");
  await bar.waitFor();
  // The bar follows the message once the root knows the device and the column its actions: measured before, it is still
  // at the foot of the empty column.
  await page.locator(":root[data-device][data-touch] [data-reader-actions]").first().waitFor();
  await capture(page, "reader-action-gap-1032");
  const paper = (await article.boundingBox())!;
  const panel = (await bar.boundingBox())!;
  expect(paper.height).toBeGreaterThan(100);
  expect(panel.y - paper.y - paper.height).toBeLessThan(64);
}, 20_000);

it.each([402, 466, 1032])("draws a rounded compose panel at %i px", async (width) => {
  const page = await open("compose", width, width === 1032 ? 1268 : 874, { safari: true });
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  const foot = page.locator(".oh-sheet-foot").filter({ has: page.getByRole("button", { name: "Send", exact: true }) }).last();
  await capture(page, `compose-${width}`);
  const style = await foot.evaluate((el) => {
    const panel = el.querySelector(".oh-actionpanel")!;
    return getComputedStyle(panel).overflowX;
  });
  expect(style).toBe("visible");
  if (width === 1032) {
    const paper = (await page.locator(".oh-composer[data-fill]").boundingBox())!;
    const panel = (await foot.boundingBox())!;
    expect(paper.height).toBeGreaterThan(250);
    expect(panel.y - paper.y - paper.height).toBeLessThan(56);
  }
}, 20_000);

it("opens touch Search with a compact resting view and waits for a tap to edit", async () => {
  const page = await open("search", 402, 874, { safari: true });
  const field = page.getByRole("textbox", { name: "Search", exact: true });
  await field.waitFor();
  await capture(page, "search");
  expect.soft(await field.evaluate((el) => el === document.activeElement)).toBe(false);
  expect((await page.locator(".sr-scroll > .oh-sheet").boundingBox())?.height ?? 0).toBeLessThan(120);
  await field.tap();
  expect(await field.evaluate((el) => el === document.activeElement)).toBe(true);
}, 20_000);

it("first entry to Search through More is ready to type", async () => {
  const page = await open("ohbox", 402, 874, { safari: true });
  await page.getByRole("navigation", { name: "Places" }).getByRole("button", { name: /^More/ }).tap();
  await page.locator(".fr-railsheet").getByRole("button", { name: /^Search/ }).tap();
  const field = page.getByRole("textbox", { name: "Search", exact: true });
  await field.waitFor();
  await capture(page, "search-from-more");
  expect(await field.evaluate((el) => el === document.activeElement)).toBe(true);
}, 20_000);

it.each([
  [402, 874, true],
  [466, 678, true],
  [1032, 1268, true],
  [842, 522, false],
] as const)("keeps the Screener destination beside the subject below the sender at %i px", async (width, height, safari) => {
  const page = await open("screener", width, height, { safari });
  const row = page.getByRole("button", { name: /Lena Kaufmann/ }).locator("xpath=parent::*[@data-listing]").first();
  await row.waitFor();
  await capture(page, `screener-${width}`);
  const geometry = await row.evaluate((el) => {
    const who = el.querySelector(".oh-row-who")!.getBoundingClientRect();
    const slot = el.parentElement!.querySelector(".oh-row-beside .oh-row-place-word")!.getBoundingClientRect();
    const address = el.querySelector(".oh-address-domain, .oh-row-address-words");
    const domain = address?.querySelector(".oh-address-domain") ?? address;
    const lines = new Set<number>();
    if (domain) {
      const walker = document.createTreeWalker(domain, NodeFilter.SHOW_TEXT);
      const words = document.createRange();
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        words.selectNodeContents(text);
        for (const rect of words.getClientRects()) lines.add(Math.round(rect.top));
      }
    }
    const subject = el.querySelector(".oh-row-subject")!.getBoundingClientRect();
    const preview = el.querySelector(".oh-row-preview")?.getBoundingClientRect();
    const sender = address!.getBoundingClientRect();
    return {
      sameLine: Math.abs(who.top + who.height / 2 - sender.top - sender.height / 2) <= 3,
      below: slot.top >= Math.max(who.bottom, sender.bottom) - 1,
      beside: slot.left >= Math.max(subject.right, preview?.right ?? 0) - 1,
      aligned: slot.top <= subject.top && slot.bottom >= subject.bottom,
      inside: slot.bottom <= el.getBoundingClientRect().bottom,
      height: slot.height,
      lines: lines.size,
    };
  });
  expect(geometry).toMatchObject({ sameLine: true, below: true, beside: true, aligned: true, inside: true });
  expect(geometry.height).toBeGreaterThanOrEqual(44);
  expect(await row.locator("..").getByRole("button", { name: /Ohbox/ }).count()).toBeGreaterThan(0);
  expect(geometry.lines).toBeLessThanOrEqual(1);
  if (width === 842) {
    const advice = page.locator(".oh-sheet-fixed-head").getByText("Unsubscribe if offered", { exact: true });
    const reading = page.locator(".sc-next-sender .oh-sheet-scroll");
    const note = (await advice.boundingBox())!;
    expect(note.y + note.height).toBeLessThan((await reading.boundingBox())!.y);
    expect(await reading.evaluate((el) => getComputedStyle(el).maskImage)).toMatch(/^linear-gradient\(rgba\(0, 0, 0, 0\)/);
  }
}, 20_000);

it("ends the Screened out sheet at its rows on a phone", async () => {
  const page = await open("screener/screened", 402, 874, { safari: true });
  const rows = page.locator(".pl-scroll .oh-row[data-listing]");
  await rows.first().waitFor();
  const sheet = page.locator(".pl-scroll .oh-sheet");
  await capture(page, "screened-402");
  const last = (await rows.last().boundingBox())!;
  const bounds = (await sheet.boundingBox())!;
  expect(bounds.y + bounds.height - last.y - last.height).toBeLessThan(72);
}, 20_000);

it("keeps the Search filters above the keyboard on an Android cover screen", async () => {
  const page = await open("search", 360, 780);
  await page.getByRole("textbox", { name: "Search", exact: true }).tap();
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, "height", { configurable: true, value: 410 });
    visualViewport!.dispatchEvent(new Event("resize"));
  });
  await capture(page, "keyboard-search-360");
  await expect
    .poll(() => page.locator(".fr-frame").evaluate((el) => el.getBoundingClientRect().bottom))
    .toBeLessThanOrEqual(410);
  const filters = (await page.locator(".sr-filters").last().boundingBox())!;
  expect(filters.y + filters.height).toBeLessThan(410);
}, 20_000);

it("keeps every Search filter on one line that runs on under the finger", async () => {
  const page = await open("search?q=glaze", 390, 780, { safari: true });
  const buttons = page.locator(".sr-strip button");
  await buttons.filter({ hasText: "Date" }).waitFor();
  const tops = await buttons.evaluateAll((all) => all.map((el) => Math.round(el.getBoundingClientRect().top)));
  expect(new Set(tops).size, "one line").toBe(1);
  expect(await buttons.first().textContent()).toBe("From");
  await buttons.last().scrollIntoViewIfNeeded();
  const last = (await buttons.last().boundingBox())!;
  expect(last.x + last.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth), "the page itself never runs on").toBe(390);
  await buttons.filter({ hasText: "Place" }).tap();
  const menu = page.getByRole("menu", { name: "Place" });
  await menu.waitFor();
  await menu.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished.catch(() => undefined))));
  const box = (await menu.boundingBox())!;
  expect(box.y + box.height, "the menu stands at the phone's foot").toBeGreaterThan(740);
}, 20_000);

it("keeps a landscape conversation readable above its reply", async () => {
  const page = await open("ohbox", 842, 522);
  await page.getByRole("button", { name: /Giulia Ferrari.*Glaze order/ }).first().press("Enter");
  const composer = page.locator(".oh-sheet-dock .oh-composer");
  const reply = page.getByRole("button", { name: /^Reply/ }).first();
  // The sheet may open with the composer already present. Wait for its first render before deciding.
  await composer.or(reply).first().waitFor();
  if (!(await composer.isVisible())) await reply.tap();
  await composer.waitFor();
  await expect.poll(() => page.locator(".rd-column .oh-sheet-body").evaluate((el) => {
    const dock = el.nextElementSibling!;
    return dock.getBoundingClientRect().top - el.getBoundingClientRect().top;
  })).toBeGreaterThanOrEqual(220);
  await capture(page, "reply-842");
}, 20_000);

it.each([
  [false, "Dismiss", "The messages are fictional."],
  [true, "Ausblenden", "Die Mails sind erfunden."],
] as const)("keeps the narrow demo notice beside its dismiss button, German: %s", async (german, dismiss, copy) => {
  const page = await open("ohbox", 360, 780, { german });
  const button = page.getByRole("button", { name: dismiss, exact: true });
  const notice = page.locator(".oh-notice").filter({ has: button });
  await notice.waitFor();
  await capture(page, german ? "demo-notice-de-360" : "demo-notice-360");
  expect(await notice.locator(".oh-notice-say").textContent()).toContain(copy);
  const box = (await notice.boundingBox())!;
  const action = (await button.boundingBox())!;
  expect(box.height).toBeLessThan(79);
  expect(action.x + action.width).toBeLessThanOrEqual(box.x + box.width);
  await button.tap();
  await notice.waitFor({ state: "hidden" });
}, 20_000);

it("keeps the Receipts place readable in History at desktop width", async () => {
  const page = await open("history", 1440, 900, { touch: false });
  const row = page.getByRole("button", { name: /Open-Air Kino Seeblick/ }).locator("xpath=parent::*[@data-listing]").first();
  await row.waitFor();
  await capture(page, "history-1440");
  const tag = row.locator(".oh-where");
  expect(await tag.textContent()).toBe("Receipts");
  expect(await tag.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
}, 20_000);

it("keeps several writing lines above the Android keyboard", async () => {
  const page = await open("compose", 391, 780);
  const editor = page.getByRole("textbox", { name: "Message", exact: true });
  await editor.tap();
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, "height", { configurable: true, value: 458 });
    visualViewport!.dispatchEvent(new Event("resize"));
  });
  await page.locator("[data-writing-keyboard]").waitFor();
  // The viewport marks the sheet first. Its resize observer measures the compact editor on the next frame.
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
  await capture(page, "keyboard-compose-391");
  const text = page.locator(".oh-composer-scroll");
  expect(await text.evaluate((el) => el.clientHeight)).toBeGreaterThanOrEqual(70);
}, 20_000);

it("keeps the fold band clear as the browser's separated panes rotate", async () => {
  const page = await open("ohbox", 842, 522, { foldable: true });
  await page.evaluate(() => {
    Object.defineProperty(window, "viewport", {
      configurable: true,
      value: { segments: [new DOMRect(0, 0, 414, 522), new DOMRect(428, 0, 414, 522)] },
    });
    window.dispatchEvent(new Event("resize"));
  });
  await capture(page, "fold-book-842");
  await expect.poll(() => page.locator("html").getAttribute("data-fold")).toBe("book");
  // The mark says which way the fold runs; the columns that keep clear of it are laid out after.
  await expect.poll(async () => {
    const list = (await page.locator(".fr-list").boundingBox())!;
    return list.x + list.width;
  }).toBeLessThanOrEqual(414);
  await page.evaluate(() => {
    Object.defineProperty(window, "viewport", {
      configurable: true,
      value: { segments: [new DOMRect(0, 0, 842, 254), new DOMRect(0, 268, 842, 254)] },
    });
    window.dispatchEvent(new Event("resize"));
  });
  await capture(page, "fold-table-842");
  await expect.poll(() => page.locator("html").getAttribute("data-fold")).toBe("table");
  // And here the sheet that keeps the frame above it.
  await expect.poll(async () => (await page.locator(".fr-root").boundingBox())?.height).toBeLessThanOrEqual(254);
}, 20_000);

it.each(["mono", "paper"])("keeps taps on Discard separate from opening a folded phone draft on %s", async (face) => {
  const page = await open("drafts", 344, 882, { foldable: true, german: true });
  const row = page.locator(".oh-row-slot").filter({ has: page.locator(".oh-row[data-own]") }).first();
  const discard = row.getByRole("button", { name: "Verwerfen" });
  await discard.waitFor();
  await page.evaluate((face) => { document.documentElement.dataset.face = face; }, face);
  const hits = await discard.evaluate((button) => {
    const { x, y, width, height } = button.getBoundingClientRect();
    return [-11.9, 11.9].map((offset) =>
      button.contains(document.elementFromPoint(x + width / 2, y + height / 2 + offset)),
    );
  });
  expect(hits).toEqual([true, true]);
  await row.locator(".oh-row").tap();
  await page.locator(".oh-composer").first().waitFor();
});
