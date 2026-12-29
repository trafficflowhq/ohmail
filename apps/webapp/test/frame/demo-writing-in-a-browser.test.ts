import { chromium, type Browser, type Locator, type Page } from "@playwright/test";
import { build } from "esbuild";
import { join } from "node:path";
import { afterAll, afterEach, expect, it } from "vitest";

const ORIGIN = "https://mail.browser.test";
const batchSummary = "3 decisions applied (1 to Ohbox · 1 to News · 1 screened out)";
const PETRA = /Your talk is in!/;
let browser: Browser;
let page: Page | undefined;
let js: string;
let css: string;

/* Built while the file is read: the page's bundle is seconds of work on a busy host, and a hook has ten. */
{
  const bundle = await build({
    entryPoints: [join(__dirname, "demo-page/entry.tsx")],
    bundle: true,
    format: "iife",
    jsx: "automatic",
    write: false,
    outdir: "out",
    alias: { "next-intl": join(__dirname, "../editor-feel/intl-shim.mjs") },
    loader: {
      ".woff": "dataurl",
      ".woff2": "dataurl",
      ".svg": "dataurl",
      ".png": "dataurl",
      ".webp": "dataurl",
    },
    banner: { js: "window.process = window.process || { env: {} };" },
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
afterAll(async () => browser?.close());

async function open(at: string, phone = false, touch = phone, lang = "en"): Promise<Page> {
  page = await browser.newPage({
    viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    hasTouch: touch,
    isMobile: phone,
    colorScheme: "light",
  });
  page.setDefaultTimeout(6_000);
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.abort();
    if (url.pathname === "/page.js")
      return route.fulfill({ contentType: "application/javascript", body: js });
    if (url.pathname === "/page.css") return route.fulfill({ contentType: "text/css", body: css });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width">
        <link rel="stylesheet" href="/page.css"></head><body class="mo-canvas app-body today">
        <div id="app" style="display:contents"></div><script src="/page.js"></script></body></html>`,
    });
  });
  if (at === "screener") await page.clock.install();
  await page.goto(`${ORIGIN}/demo?lang=${lang}#/${at}`);
  return page;
}

async function capture(page: Page, name: string) {
  const folder = process.env.OHMAIL_COMPOSE_PROOF;
  if (!folder) return;
  await page.screenshot({
    path: join(folder, name + ".png"),
    maskColor: "#dad6ce",
    mask: [page.getByText(/[^\s]+@[^\s]+/), page.locator('input[type="email"]')],
  });
}

async function write(page: Page) {
  await page.getByRole("button", { name: "Write", exact: true }).first().click();
  const editor = page.getByRole("textbox", { name: "Message", exact: true });
  await editor.waitFor();
  return editor;
}

async function reply(page: Page) {
  await page.getByRole("button", { name: PETRA }).locator("xpath=parent::*[@data-listing]").click();
  await page.getByRole("button", { name: "Reply", exact: true }).first().click();
  const editor = page.getByRole("textbox", { name: /reply/i });
  await editor.waitFor();
  return editor;
}

it("keeps a fresh Write blank beside Drafts and counts the same rows on the rail", async () => {
  const page = await open("drafts");
  await page.getByRole("list", { name: "Drafts" }).waitFor();
  const editor = await write(page);
  await capture(page, "blank-draft");
  expect((await editor.innerText()).trim()).toBe("");
  expect(await page.getByText(/AI draft.*not sent/i).count()).toBe(0);
  const count = await page.getByRole("list", { name: "Drafts" }).locator(".oh-row[data-listing]").count();
  expect(
    await page
      .getByRole("button", { name: /^Drafts/ })
      .first()
      .innerText(),
  ).toMatch(new RegExp(String(count)));
}, 20_000);

it("quotes and unquotes a list without flattening it", async () => {
  const page = await open("ohbox");
  const editor = await write(page);
  await editor.fill("Bring the test tiles.");
  await page.getByRole("button", { name: "Bulleted list", exact: true }).click();
  const quote = page.getByRole("button", { name: "Quote", exact: true });
  await quote.click();
  await capture(page, "quoted-list");
  expect(await editor.locator("blockquote ul").innerText()).toBe("Bring the test tiles.");
  await quote.click();
  expect(await editor.locator("ul").innerText()).toBe("Bring the test tiles.");
  expect(await editor.locator("blockquote").count()).toBe(0);
}, 20_000);

async function paste(editor: Locator, html: string) {
  await editor.focus();
  await editor.evaluate((element, content) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/html", content);
    element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  }, html);
}

it.each([false, true])(
  "unquotes a paragraph inside its pasted list (phone: %s)",
  async (phone) => {
    const page = await open("ohbox", phone);
    const editor = phone ? await reply(page) : await write(page);
    if (phone) await page.getByRole("button", { name: "Show formatting", exact: true }).click();
    await paste(editor, "<ul><li><p>Agenda.</p><blockquote><p>Bring samples.</p></blockquote></li></ul>");
    await editor.getByText("Bring samples.", { exact: true }).click();
    await page.getByRole("button", { name: "Quote", exact: true }).click();
    await capture(page, phone ? "unquote-in-list-phone" : "unquote-in-list-desktop");
    expect(await editor.locator("blockquote").count()).toBe(0);
    expect(await editor.locator("ul > li > p").allTextContents()).toEqual(["Agenda.", "Bring samples."]);
  },
  20_000,
);

it("quotes only the selected ordered-list item and preserves its numbering", async () => {
  const page = await open("ohbox");
  const editor = await write(page);
  await paste(
    editor,
    '<ol start="4"><li><p>First.</p></li><li><p>Second.</p></li><li><p>Third.</p></li></ol>',
  );
  await editor.getByText("Second.", { exact: true }).click();
  await page.getByRole("button", { name: "Quote", exact: true }).click();
  await capture(page, "quote-one-list-item");
  expect(await editor.locator("blockquote li").allTextContents()).toEqual(["Second."]);
  expect(await editor.locator(":scope > ol li").allTextContents()).toEqual(["First.", "Third."]);
  expect(
    await editor.locator("ol").evaluateAll((lists) => lists.map((list) => (list as HTMLOListElement).start)),
  ).toEqual([4, 5, 6]);
}, 20_000);

it.each([true, false])(
  "shows the reply formatting overflow at phone width (touch: %s)",
  async (touch) => {
    const page = await open("ohbox", true, touch);
    await reply(page);
    const divider = page.getByRole("button", { name: "Divider", exact: true });
    const toggle = page.getByRole("button", { name: "Show formatting", exact: true });
    if (await toggle.isVisible()) await toggle.click();
    const toolbar = page.getByRole("toolbar").filter({ has: divider });
    await toolbar.waitFor();
    await capture(page, touch ? "phone-formats-touch" : "phone-formats-pointer");
    expect(await toolbar.evaluate((bar) => bar.scrollWidth > bar.clientWidth)).toBe(true);
    expect(await toolbar.evaluate((bar) => getComputedStyle(bar).maskImage)).not.toBe("none");
    await divider.focus();
    expect(
      await toolbar.evaluate(
        (bar, button) => {
          const bounds = bar.getBoundingClientRect();
          const edge = button!.getBoundingClientRect();
          return edge.right <= Math.min(bounds.right, innerWidth) && edge.left >= Math.max(bounds.left, 0);
        },
        await divider.elementHandle(),
      ),
    ).toBe(true);
  },
  20_000,
);

it("fits the formatting tools in a phone letter when the strip opens", async () => {
  const page = await open("ohbox", true);
  await write(page);
  const show = page.getByRole("button", { name: "Show formatting", exact: true });
  if (await show.isVisible()) await show.click();
  const divider = page.getByRole("button", { name: "Divider", exact: true });
  const toolbar = page.getByRole("toolbar").filter({ has: divider });
  await toolbar.waitFor();
  expect(await toolbar.evaluate((bar) => bar.scrollWidth - bar.clientWidth)).toBe(0);
  await divider.click();
  expect(await page.locator(".oh-composer hr").count()).toBe(1);
}, 20_000);

it("keeps every formatting button visible in a narrow desktop letter", async () => {
  const page = await open("ohbox");
  await page.setViewportSize({ width: 1024, height: 740 });
  await write(page);
  const divider = page.getByRole("button", { name: "Divider", exact: true });
  const toolbar = page.getByRole("toolbar").filter({ has: divider });
  await toolbar.waitFor();
  const sizes = await toolbar.evaluate((bar) => ({ content: bar.scrollWidth, available: bar.clientWidth }));
  expect(sizes.content).toBeLessThanOrEqual(sizes.available);
  for (const width of [1025, 1000]) {
    await page.setViewportSize({ width, height: 740 });
    await page.evaluate(() => document.fonts.ready);
    await expect.poll(() => toolbar.evaluate((bar) => bar.scrollWidth - bar.clientWidth)).toBe(0);
    expect(await divider.evaluate((button) => {
      const box = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    })).toBe(true);
  }
}, 20_000);

it("keeps the Send key beside the label at desktop width", async () => {
  const page = await open("ohbox");
  const editor = await write(page);
  await editor.focus();
  const send = page.getByRole("button", { name: "Send", exact: true }).first();
  await capture(page, "send-key");
  const label = (await send.getByText("Send", { exact: true }).boundingBox())!;
  const key = (await send.getByText(/↵/).boundingBox())!;
  expect(key.x).toBeGreaterThanOrEqual(label.x + label.width);
  expect(Math.abs(key.y + key.height / 2 - label.y - label.height / 2)).toBeLessThan(4);
}, 20_000);

it("shows Petra’s file in the thread", async () => {
  const page = await open("ohbox");
  await page.getByRole("button", { name: PETRA }).locator("xpath=parent::*[@data-listing]").click();
  await page.getByText(/Speaker details attached/).waitFor();
  const file = page.getByText("Speaker_Info.pdf", { exact: true });
  await expect.poll(() => file.count()).toBe(1);
  await page.getByText("1.2 MB", { exact: true }).waitFor();
  await capture(page, "thread-attachment");
}, 20_000);

it("includes Petra’s letter in attachment search", async () => {
  const page = await open("search");
  const search = page.getByRole("textbox", { name: "Search", exact: true });
  await search.fill("talk");
  await search.press("Enter");
  const result = page.getByRole("listitem").filter({ hasText: PETRA });
  await result.waitFor();
  await page.getByRole("button", { name: "Has attachment", exact: true }).click();
  await page.getByRole("button", { name: "Has attachment", exact: true, pressed: true }).waitFor();
  await result.waitFor();
  await capture(page, "attachment-search");
}, 20_000);

it("renders the newsletter figure where the marker stood", async () => {
  const page = await open("reads");
  await page
    .getByText(/Ideen für kleine Räume/)
    .first()
    .waitFor();
  const passage = page.getByText(/Kleine Räume, grosse Wirkung/).first();
  await passage.scrollIntoViewIfNeeded();
  expect(await page.getByText(/\[\[img\]\]/).count()).toBe(0);
  const figure = page.getByRole("img", { name: /Klapptisch, an der Wand montiert/ });
  await expect
    .poll(() =>
      figure
        .first()
        .locator("img")
        .evaluate((img: HTMLImageElement) => img.naturalWidth),
    )
    .toBeGreaterThan(0);
  await page.getByRole("button", { name: /Ideen für kleine Räume/ }).locator("xpath=parent::*[@data-listing]").click();
  await figure.first().evaluate((element) => element.scrollIntoView({ block: "center" }));
  await capture(page, "newsletter-figure");
  expect(await page.getByText(/\[\[img\]\]/).count()).toBe(0);
}, 20_000);

it("narrows a blank Search by place, recipients, unread state and date", async () => {
  const page = await open("search");
  const filters = page.locator(".sr-filters");
  const place = filters.getByRole("button", { name: "Place", exact: true });
  await place.waitFor();
  await capture(page, "search-facets");
  const to = filters.getByRole("button", { name: "To", exact: true });
  const unread = filters.getByRole("button", { name: "Unread", exact: true });
  const date = filters.getByRole("button", { name: "Date", exact: true });
  expect(await Promise.all([place, to, unread, date].map((button) => button.isEnabled()))).toEqual([
    true, true, true, true,
  ]);
  await place.click();
  await page.getByRole("menuitem", { name: /^Ohbox/ }).click();
  await filters.getByRole("button", { name: /Place.*Ohbox/ }).waitFor();
  await unread.click();
  expect(await unread.getAttribute("aria-pressed")).toBe("true");
  const results = page.getByRole("list", { name: "Search", exact: true }).getByRole("listitem");
  await expect.poll(() => results.count()).toBeGreaterThan(0);
  await date.click();
  await page.getByRole("menuitem", { name: "This week" }).click();
  await filters.getByRole("button", { name: "This week" }).waitFor();
  await expect.poll(() => results.count()).toBeGreaterThan(0);
}, 20_000);

it("shows the entire Screener batch report with Undo in the list pane", async () => {
  const page = await open("screener");
  await page.getByRole("button", { name: /^Apply/ }).click();
  const said = page.locator(".fr-report .oh-report-said");
  const undo = page.locator(".fr-report").getByRole("button", { name: /^Undo/ });
  await undo.waitFor();
  await page.locator(".fr-report .oh-report-said").filter({ hasText: batchSummary }).waitFor();
  expect(await undo.isVisible()).toBe(true);
  await capture(page, "screener-apply");
  expect(await said.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
}, 20_000);

it("keeps complete palette rows above the footer and reaches the last command", async () => {
  const page = await open("ohbox");
  await page.locator(".fr-frame").waitFor();
  await page.keyboard.press("Control+k");
  const list = page.getByRole("listbox", { name: "Command palette" });
  await list.waitFor();
  const first = list.getByRole("option").first();
  const heights = await first.evaluate((row) => [row.parentElement!.clientHeight, (row as HTMLElement).offsetHeight]);
  expect(heights[0]! % heights[1]!).toBe(0);
  await page.keyboard.press("ArrowUp");
  const last = list.getByRole("option").last();
  // Both read in one frame: the palette is still growing to its place while it opens.
  await expect
    .poll(() =>
      last.evaluate(
        (row) =>
          row.getBoundingClientRect().bottom - row.closest("[role=listbox]")!.getBoundingClientRect().bottom,
      ),
    )
    .toBeLessThanOrEqual(1);
  await capture(page, "palette");
}, 20_000);

it("adds a batch screen-out to its badge and restores the waiting counts on Undo", async () => {
  const page = await open("screener");
  const screened = page.getByRole("button", { name: /^Screened out \d+$/ });
  await screened.waitFor();
  const waiting = page.getByRole("button", { name: /^Waiting\b/ });
  const railCount = async (label: RegExp) => Number(await page
    .getByRole("button", { name: label })
    .locator(".oh-railentry-count")
    .innerText());
  const before = [await railCount(/^Ohbox\b/), await railCount(/^News\b/)];
  expect(await screened.innerText()).toMatch(/2$/);
  await page.getByRole("button", { name: /^Apply/ }).click();
  const undo = page.locator(".fr-report").getByRole("button", { name: /^Undo/ });
  await undo.waitFor();
  await page.locator(".fr-report .oh-report-said").filter({ hasText: batchSummary }).waitFor();
  expect(await screened.innerText()).toMatch(/3$/);
  expect(await railCount(/^Ohbox\b/)).toBeGreaterThan(before[0]!);
  expect(await railCount(/^News\b/)).toBeGreaterThan(before[1]!);
  await undo.click();
  expect(await waiting.innerText()).toMatch(/3$/);
  expect([await railCount(/^Ohbox\b/), await railCount(/^News\b/)]).toEqual(before);
  expect(await screened.innerText()).toMatch(/2$/);
}, 20_000);

it("moves a screened sender back to Waiting when asked again", async () => {
  const page = await open("screener");
  const screened = page.getByRole("button", { name: /^Screened out \d+$/ });
  await screened.click();
  // The subject line offers the destinations under a pointer. Open the letter from its sender line.
  await page.locator(".oh-row[data-listing]").first().click({ position: { x: 80, y: 5 } });
  await page.getByRole("button", { name: /^Ask me again/ }).click();
  expect(await screened.innerText()).toMatch(/1$/);
  expect(await page.getByRole("button", { name: /^Waiting\b/ }).innerText()).toMatch(/4$/);
}, 20_000);

it("says why the demo invitation cannot be answered", async () => {
  const page = await open("ohbox", true);
  await page.getByRole("button", { name: /Invitation: Tech check/ }).press("Enter");
  const card = page.locator(".rd-invitation .ics-card");
  await card.waitFor();
  await capture(page, "invitation");
  expect(await card.innerText()).toContain("You can respond to invitations from your own mailbox.");
}, 20_000);

it("gives Undo to the batch while it is running after a single decision", async () => {
  const page = await open("screener");
  // The subject line offers the destinations under a pointer. Open the letter from its sender line.
  await page.locator(".oh-row[data-listing]").first().click({ position: { x: 80, y: 5 } });
  await page.keyboard.press("n");
  const undo = page.locator(".fr-report").getByRole("button", { name: /^Undo/ });
  await undo.waitFor();
  await page.getByRole("button", { name: /^Apply/ }).click();
  await undo.click();
  await page.waitForFunction(() => !document.querySelector(".sc-applying"));
  expect(await page.getByRole("button", { name: /^Waiting\b/ }).innerText()).toMatch(/2$/);
}, 20_000);

it.each(["progress", "summary"])("undoes the whole batch from its %s after switching sections", async (when) => {
  const page = await open("screener", when === "summary");
  const waiting = page.getByRole("button", { name: /^Waiting\b/ });
  const screened = page.getByRole("button", { name: /^Screened out \d+$/ });
  await expect.poll(() => waiting.innerText()).toMatch(/3$/);
  await expect.poll(() => screened.innerText()).toMatch(/2$/);
  const before = await waiting.innerText();
  const beforeScreened = await screened.innerText();
  // Stop between decisions so the section switch always happens during the batch.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
  await page.getByRole("button", { name: /^Apply/ }).click();
  await page.clock.runFor(100);
  await expect.poll(() => waiting.innerText()).toMatch(/2$/);
  await screened.click();
  const report = page.locator(".fr-report");
  if (when === "summary") {
    await page.clock.runFor(700);
    await expect.poll(() => report.innerText()).toContain(batchSummary);
  } else {
    await expect.poll(() => report.innerText()).toMatch(/applying/i);
  }
  await report.getByRole("button", { name: /^Undo/ }).click();
  await page.clock.resume();
  await expect.poll(() => waiting.innerText()).toBe(before);
  expect(await screened.innerText()).toBe(beforeScreened);
  await capture(page, `apply-after-section-${when}`);
}, 20_000);

it("keeps the German invitation's last line above the phone actions", async () => {
  const page = await open("ohbox", true, true, "de");
  await page.getByRole("button", { name: /Tech check/ }).first().press("Enter");
  const status = page.getByText("Du kannst Einladungen in deinem eigenen Postfach beantworten.", { exact: true });
  const pill = page.locator(".oh-actionpanel-bar").filter({ visible: true }).first();
  await status.waitFor();
  await pill.waitFor();
  await expect.poll(async () => {
    const bottom = await status.evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect().bottom;
    });
    return bottom - (await pill.boundingBox())!.y;
  }).toBeLessThanOrEqual(0);
  await capture(page, "invitation-phone-de");
}, 15_000);

it("keeps Screener sender names legible and opens the place menu clear of scope", async () => {
  const page = await open("screener");
  const names = page.getByRole("button", { name: /Lena Kaufmann|JackpotJodel Promo/ }).locator("xpath=parent::*[@data-listing]");
  await names.first().waitFor();
  const width = await names.locator(".oh-row-who").evaluateAll((nodes) =>
    nodes.map((name) => {
      const range = document.createRange();
      range.selectNodeContents(name);
      return [range.getBoundingClientRect().width, name.clientWidth];
    }),
  );
  // The subject line offers the destinations under a pointer. Open the letter from its sender line.
  await names.first().click({ position: { x: 80, y: 5 } });
  const place = page.locator(".fr-reading h2 button[aria-haspopup=menu]");
  await place.click();
  const scope = page.locator(".sc-sentence-tools button[aria-haspopup=menu]");
  const menu = page.getByRole("menu");
  await menu.waitFor();
  await capture(page, "screener-menu");
  expect(width).toHaveLength(2);
  for (const [text, cell] of width) expect(text!).toBeLessThanOrEqual(cell! + 1);
  const [menuBox, scopeBox] = await Promise.all([menu.boundingBox(), scope.boundingBox()]);
  expect(menuBox!.y).toBeGreaterThanOrEqual(scopeBox!.y + scopeBox!.height - 1);
}, 20_000);

it("enables Send for a typed recipient with a comma in the quoted name", async () => {
  const page = await open("ohbox");
  const editor = await write(page);
  await editor.fill("Here are the sketches.");
  const to = page.getByRole("group", { name: "To", exact: true });
  const input = to.locator("input");
  const send = page.getByRole("button", { name: "Send", exact: true }).first();
  expect(await send.isDisabled()).toBe(true);
  await input.pressSequentially('"Lume, Tavi" <tavi@post.example>');
  await input.press("Enter");
  expect(await send.isEnabled()).toBe(true);
  expect(await to.locator("[data-person]").count()).toBe(1);
}, 20_000);
