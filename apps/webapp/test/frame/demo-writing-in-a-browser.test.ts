import { chromium, type Browser, type Locator, type Page } from "@playwright/test";
import { build } from "esbuild";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";

const ORIGIN = "https://mail.browser.test";
const PETRA = /Your talk is in!/;
let browser: Browser;
let page: Page | undefined;
let js: string;
let css: string;

beforeAll(async () => {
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
});

afterEach(async () => {
  await page?.context().close();
  page = undefined;
});
afterAll(async () => browser?.close());

async function open(at: string, phone = false, touch = phone): Promise<Page> {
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
  await page.goto(`${ORIGIN}/demo#/${at}`);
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
  await page.getByRole("option", { name: PETRA }).click();
  await page.getByRole("button", { name: "Reply", exact: true }).first().click();
  const editor = page.getByRole("textbox", { name: /reply/i });
  await editor.waitFor();
  return editor;
}

it("keeps a fresh Write blank beside Drafts and counts the same rows on the rail", async () => {
  const page = await open("drafts");
  await page.getByRole("listbox", { name: "Drafts" }).waitFor();
  const editor = await write(page);
  await capture(page, "blank-draft");
  expect((await editor.innerText()).trim()).toBe("");
  expect(await page.getByText(/AI draft.*not sent/i).count()).toBe(0);
  const count = await page.getByRole("listbox", { name: "Drafts" }).getByRole("option").count();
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
  await page.getByRole("option", { name: PETRA }).click();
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
  await page.getByRole("option", { name: /Ideen für kleine Räume/ }).click();
  await figure.first().evaluate((element) => element.scrollIntoView({ block: "center" }));
  await capture(page, "newsletter-figure");
  expect(await page.getByText(/\[\[img\]\]/).count()).toBe(0);
}, 20_000);
