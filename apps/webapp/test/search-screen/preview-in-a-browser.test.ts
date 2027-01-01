import { chromium, type Browser, type Page } from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { dayLong } from "@ohmail/app-logic/calendar";

const origin = "https://search-preview.test";
let browser: Browser;
let html: string;

beforeAll(async () => {
  const bundle = await build({
    entryPoints: ["apps/webapp/test/search-screen/preview-page.tsx"],
    outdir: "out", bundle: true, write: false, format: "esm", platform: "browser",
    conditions: ["ohmail-source"], jsx: "automatic", loader: { ".woff2": "dataurl" },
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const css = bundle.outputFiles.find((file) => file.path.endsWith(".css"))!.text;
  const js = bundle.outputFiles.find((file) => file.path.endsWith(".js"))!.text;
  html = `<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <style>${css}html,body,#root{margin:0;height:100%}</style>
    <body class="today"><div id="root"></div>
    <script type="module">${js.replace(/<\/script/g, "<\\/script")}</script></body></html>`;
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => { await browser?.close(); });

async function inBrowser(run: (page: Page) => Promise<void>, at = "#/search", width = 1440) {
  const page = await browser.newPage({ viewport: { width, height: 680 }, reducedMotion: "reduce" });
  try {
    await page.route(`${origin}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
    page.setDefaultTimeout(4_000);
    await page.goto(origin + at);
    await run(page);
  } finally {
    await page.close();
  }
}

const field = (page: Page) => page.getByRole("textbox", { name: "Search", exact: true });
const row = (page: Page, n: number) => page.locator(`[data-hit="sample-${n}"] .oh-row`);
const reader = (page: Page) => page.locator(".fr-reading");
const scroll = (page: Page) => page.locator(".sr-scroll");
const hash = (page: Page) => new URL(page.url()).hash;

const thisYear = String(new Date().getFullYear());
const dayButton = (page: Page, day: string) =>
  page.getByRole("button", { name: dayLong(day, "en", thisYear), exact: true });

/** Presses the field's word and goes to the day's month by the month's own ways on. */
async function openAt(page: Page, fieldName: "Since" | "Until", day: string) {
  await page.getByRole("button", { name: fieldName, exact: true }).click();
  const target = Date.parse(`${day.slice(0, 7)}-15`);
  for (let at = 0; at < 240 && !(await dayButton(page, day).isVisible()); at++) {
    const shown = (await page.getByRole("grid").getAttribute("aria-label"))!;
    const first = Date.parse(`1 ${shown}${/\d{4}/.test(shown) ? "" : ` ${thisYear}`}`);
    await page.getByRole("button", { name: first > target ? "Previous month" : "Next month" }).click();
  }
}

async function pickDay(page: Page, fieldName: "Since" | "Until", day: string) {
  await openAt(page, fieldName, day);
  await dayButton(page, day).click();
}

async function enterSearch(page: Page) {
  await page.evaluate(() => {
    window.location.hash = "/search";
  });
  await field(page).waitFor();
}

async function search(page: Page) {
  await field(page).fill("glaze");
  await row(page, 1).waitFor();
}

it.each([1_440, 390])("shows offline dotted typo suggestions at %i pixels", (width) => inBrowser(async (page) => {
  await page.context().setOffline(true);
  await field(page).pressSequentially("/usr/bi");
  expect(await field(page).inputValue()).toBe("/usr/bi");
  await row(page, 1).waitFor();
  await field(page).fill("billing.example");
  await row(page, 1).waitFor();
  await field(page).fill("billiing.example");
  await page.locator('[data-hit="sample-1"][data-similar="hit"]').waitFor();
}, "?punctuation=1#/search", width));

async function open(page: Page, n: number) {
  await row(page, n).click();
  await expect.poll(() => hash(page)).toMatch(new RegExp(`/m/sample-${n}(?:\\?|$)`));
}

it.each(["/", "Shift+NumpadDivide"])("the Search shortcut %s replaces an active query and updates the results", (shortcut) =>
  inBrowser(async (page) => {
    await search(page);
    await page.getByRole("button", { name: "Place", exact: true }).focus();
    await page.keyboard.press(shortcut);
    await page.keyboard.type("sample 25");
    expect(await field(page).inputValue()).toBe("sample 25");
    await row(page, 25).waitFor();
    await row(page, 1).waitFor({ state: "detached" });
  }));

it.each([1_440, 390])("the modified Search shortcut selects the focused query at %i pixels", (width) =>
  inBrowser(async (page) => {
    await search(page);
    await field(page).press("End");
    await page.keyboard.press("ControlOrMeta+/");
    expect(await field(page).inputValue()).toBe("glaze");
    expect(await field(page).evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 5]);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type(" sample 25");
    expect(await field(page).inputValue()).toBe("glaze sample 25");
    await row(page, 25).waitFor();
    await page.keyboard.press("ControlOrMeta+/");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.type("new ");
    expect(await field(page).inputValue()).toBe("new glaze sample 25");
    await page.keyboard.press("ControlOrMeta+/");
    await page.keyboard.type("sample 25");
    expect(await field(page).inputValue()).toBe("sample 25");
    await row(page, 25).waitFor();
  }, "#/search", width));

it("returns from Ohbox to the query after previewing a result", () =>
  inBrowser(async (page) => {
    await search(page);
    await open(page, 2);
    await page.getByRole("button", { name: "Ohbox", exact: true }).click();
    await page.locator(".fr-list .ob-scroll").waitFor();
    await enterSearch(page);
    expect(await field(page).inputValue()).toBe("glaze");
    await page.keyboard.press("ControlOrMeta+/");
    expect(await field(page).evaluate((el) => el === document.activeElement)).toBe(true);
    await page.keyboard.type("sample 25");
    expect(await field(page).inputValue()).toBe("sample 25");
    await row(page, 25).waitFor();
  }));

it("slash focuses quick find and keeps the Ohbox open", () =>
  inBrowser(async (page) => {
    const quick = page.getByRole("textbox", { name: "Search the Ohbox", exact: true });
    await quick.waitFor();
    await page.keyboard.press("/");
    await expect.poll(() => quick.evaluate((input) => document.activeElement === input)).toBe(true);
    await page.keyboard.type("glaze");
    expect(await quick.inputValue()).toBe("glaze");
    expect(hash(page)).toBe("#/ohbox");
  }, "#/ohbox"));

it("opens a News result within Search and highlights the result", () => inBrowser(async (page) => {
  await search(page);
  await open(page, 1);
  expect(hash(page)).toMatch(/^#\/search\/m\/sample-1/);
  expect(await field(page).inputValue()).toBe("glaze");
  expect(await row(page, 1).getAttribute("data-open")).toBe("");
  await reader(page).getByRole("heading", { name: "Glaze sample 1", exact: true }).waitFor();
}));

it("keeps the scrolled results and the attachment facet on open", () => inBrowser(async (page) => {
  await search(page);
  const facet = page.getByRole("button", { name: /has attachment/i });
  await facet.click();
  await expect.poll(() => facet.getAttribute("aria-pressed")).toBe("true");
  await scroll(page).evaluate((el) => { el.scrollTop = el.scrollHeight * 19 / 48; });
  await page.locator('[data-hit="sample-20"][aria-posinset]').waitFor();
  const hit = row(page, 20);
  await hit.scrollIntoViewIfNeeded();
  const top = await scroll(page).evaluate((el) => el.scrollTop);
  expect(top).toBeGreaterThan(0);
  await open(page, 20);
  expect(await scroll(page).evaluate((el) => el.scrollTop)).toBe(top);
  expect(await facet.getAttribute("aria-pressed")).toBe("true");
}));

it("arrows and j/k walk the results with the reader following", () => inBrowser(async (page) => {
  await search(page);
  await open(page, 2);
  for (const [key, id] of [["ArrowDown", 3], ["j", 4], ["k", 3], ["ArrowUp", 2]] as const) {
    await page.keyboard.press(key);
    await expect.poll(() => hash(page)).toMatch(new RegExp(`^#/search/m/sample-${id}(?:\\?|$)`));
    expect(await row(page, id).getAttribute("data-open")).toBe("");
  }
}));

it("arrows scroll the focused reader and j walks to the next result", () => inBrowser(async (page) => {
  await search(page);
  await open(page, 2);
  const letter = reader(page).locator("[data-reading-scroll]");
  const top = () => letter.evaluate((el) => el.scrollTop);
  await expect.poll(() => letter.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(300);
  await reader(page).getByRole("button", { name: "Reply", exact: true }).focus();
  const before = await top();
  await page.keyboard.press("ArrowDown");
  await expect.poll(top).toBeGreaterThan(before);
  expect(hash(page)).toMatch(/^#\/search\/m\/sample-2/);
  const scrolled = await top();
  await page.keyboard.press("ArrowUp");
  await expect.poll(top).toBeLessThan(scrolled);
  expect(hash(page)).toMatch(/^#\/search\/m\/sample-2/);
  await page.keyboard.press("j");
  await expect.poll(() => hash(page)).toMatch(/^#\/search\/m\/sample-3/);
}, "?long=1#/search"));

it("browser Back closes the preview after walking several results", () => inBrowser(async (page) => {
  await search(page);
  await open(page, 2);
  await page.keyboard.press("j");
  await expect.poll(() => hash(page)).toMatch(/^#\/search\/m\/sample-3/);
  await page.goBack();
  await expect.poll(() => hash(page)).toMatch(/^#\/search(?:\?|$)/);
  expect(await field(page).inputValue()).toBe("glaze");
  await page.locator('[data-hit="sample-3"][aria-posinset]').waitFor();
  await expect.poll(() => row(page, 3).evaluate((el) => el.matches('[role="button"]:focus'))).toBe(true);
}));

it("Escape closes the reader and returns focus to the hit", () => inBrowser(async (page) => {
  await search(page);
  await open(page, 2);
  await reader(page).getByRole("button", { name: "Reply", exact: true }).focus();
  await page.keyboard.press("Escape");
  await expect.poll(() => hash(page)).toMatch(/^#\/search(?:\?|$)/);
  expect(await field(page).inputValue()).toBe("glaze");
  await page.locator('[data-hit="sample-2"][aria-posinset]').waitFor();
  await expect.poll(() => row(page, 2).evaluate((el) => el.matches('[role="button"]:focus'))).toBe(true);
}));

it("Escape unwinds a pushed preview and the next Back leaves Search", () => inBrowser(async (page) => {
  await page.locator(".fr-list .ob-scroll").waitFor();
  await enterSearch(page);
  await search(page);
  await open(page, 2);
  await page.keyboard.press("j");
  await expect.poll(() => hash(page)).toMatch(/^#\/search\/m\/sample-3/);
  await page.getByRole("button", { name: /has attachment/i }).click();
  await expect.poll(() => hash(page)).toBe("#/search/m/sample-3?q=glaze&files=1");
  await page.keyboard.press("Escape");
  await expect.poll(() => hash(page)).toBe("#/search?q=glaze&files=1");
  await page.goBack();
  await expect.poll(() => hash(page)).toBe("#/ohbox");
}, "#/ohbox"));

it("Escape closes a directly linked preview and keeps focus in the Search box", () => inBrowser(async (page) => {
  await page.locator(".fr-list .ob-scroll").waitFor();
  await page.evaluate(() => { location.hash = "/search/m/sample-2?q=glaze"; });
  await reader(page).getByRole("heading", { name: "Glaze sample 2", exact: true }).waitFor();
  await field(page).focus();
  await page.keyboard.press("Escape");
  await expect.poll(() => hash(page)).toBe("#/search?q=glaze");
  await expect.poll(() => field(page).evaluate((el) => el === document.activeElement)).toBe(true);
  expect(await field(page).inputValue()).toBe("glaze");
}, "#/ohbox"));

it("facet and unread changes replace the Search link for the current question", () => inBrowser(async (page) => {
  await search(page);
  const entries = await page.evaluate(() => history.length);
  await page.getByRole("button", { name: /has attachment/i }).click();
  await expect.poll(() => hash(page)).toBe("#/search?q=glaze&files=1");
  await page.getByRole("button", { name: "Unread", exact: true }).click();
  await expect.poll(() => hash(page)).toBe("#/search?q=glaze&files=1&unread=1");
  await page.getByRole("button", { name: "Unread", exact: true, pressed: true }).click();
  await expect.poll(() => hash(page)).toBe("#/search?q=glaze&files=1");
  expect(await page.evaluate(() => history.length)).toBe(entries);
}, "?unread=1#/search"));

it("walking past an unread result leaves it unread after the reader dwell", () => inBrowser(async (page) => {
  await page.locator('[data-hit="sample-1"][aria-posinset]').waitFor();
  await open(page, 1);
  expect(await row(page, 2).getAttribute("data-unread")).toBe("");
  await page.keyboard.press("j");
  await reader(page).getByRole("heading", { name: "Glaze sample 2", exact: true }).waitFor();
  await page.waitForTimeout(1_000);
  await page.keyboard.press("j");
  await expect.poll(() => hash(page)).toMatch(/\/m\/sample-3/);
  expect(await row(page, 2).getAttribute("data-unread")).toBe("");
}, "?unread=1#/search?q=glaze"));

it("keeps an explicitly opened unread-filter result listed after reading it", () => inBrowser(async (page) => {
  await page.locator('[data-hit="sample-2"][aria-posinset]').waitFor();
  await open(page, 2);
  await reader(page).getByRole("button", { name: "Mark unread", exact: true }).waitFor();
  expect(await row(page, 2).getAttribute("data-open")).toBe("");
  expect(await row(page, 2).getAttribute("data-unread")).toBeNull();
}, "?unread=1#/search?q=glaze&unread=1"));

it("updates the result in place after Mark unread", () => inBrowser(async (page) => {
  await search(page);
  await open(page, 2);
  const selected = row(page, 2);
  expect(await selected.getAttribute("data-unread")).toBeNull();
  await reader(page).getByRole("button", { name: "Mark unread", exact: true }).click();
  await expect.poll(() => selected.getAttribute("data-unread")).toBe("");
  expect(hash(page)).toMatch(/^#\/search\/m\/sample-2/);
}));

async function searchOhbox(page: Page, text: string) {
  await field(page).fill(text);
  await page.getByRole("button", { name: "Place", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Ohbox/ }).click();
  await expect.poll(() => page.getByRole("button", { name: "Place: Ohbox", exact: true, pressed: true }).count()).toBe(1);
}

async function moveToReceipts(page: Page) {
  const column = reader(page);
  // The shared reader handles the same keyboard gesture as its Move control.
  await column.getByRole("button", { name: "Reply", exact: true }).focus();
  await page.keyboard.press("m");
  await page.getByRole("menu", { name: "Move", exact: true }).getByRole("menuitem", { name: "Receipts" }).click();
}

it("filing a result outside the current place advances the preview without scrolling", () => inBrowser(async (page) => {
  await searchOhbox(page, "glaze");
  await scroll(page).evaluate((el) => { el.scrollTop = el.scrollHeight * 19 / 48; });
  await page.locator('[data-hit="sample-20"][aria-posinset]').waitFor();
  await row(page, 20).scrollIntoViewIfNeeded();
  const top = await scroll(page).evaluate((el) => el.scrollTop);
  expect(top).toBeGreaterThan(0);
  await open(page, 20);
  await moveToReceipts(page);

  await reader(page).getByRole("heading", { name: "Glaze sample 21", exact: true }).waitFor();
  await row(page, 20).waitFor({ state: "detached" });
  expect(await row(page, 21).getAttribute("data-open")).toBe("");
  expect(await field(page).inputValue()).toBe("glaze");
  expect(await page.getByRole("button", { name: "Place: Ohbox", exact: true, pressed: true }).count()).toBe(1);
  expect(await scroll(page).evaluate((el) => el.scrollTop)).toBe(top);
}));

it("filing the last matching result closes only the preview", () => inBrowser(async (page) => {
  await searchOhbox(page, "sample 48");
  await page.locator('[data-hit="sample-48"][aria-posinset]').waitFor();
  await open(page, 48);
  await moveToReceipts(page);

  await expect.poll(() => hash(page)).toMatch(/^#\/search(?:\?|$)/);
  await row(page, 48).waitFor({ state: "detached" });
  expect(await field(page).inputValue()).toBe("sample 48");
  expect(await page.getByRole("button", { name: "Place: Ohbox", exact: true, pressed: true }).count()).toBe(1);
}));

it("filing within an unfiltered search keeps the same result open", () => inBrowser(async (page) => {
  await search(page);
  await page.locator('[data-hit="sample-2"][aria-posinset]').waitFor();
  await open(page, 2);
  await moveToReceipts(page);

  await row(page, 2).getByText("Receipts", { exact: true }).waitFor();
  expect(await row(page, 2).getAttribute("data-open")).toBe("");
  expect(hash(page)).toMatch(/^#\/search\/m\/sample-2/);
}));

it("Mark read advances inside the unread filter and leaves the next message unread", () => inBrowser(async (page) => {
  await page.locator('[data-hit="sample-2"][aria-posinset]').waitFor();
  await reader(page).getByRole("button", { name: "Mark read", exact: true }).click();
  await reader(page).getByRole("heading", { name: "Glaze sample 3", exact: true }).waitFor();
  await row(page, 2).waitFor({ state: "detached" });
  expect(await row(page, 3).getAttribute("data-unread")).toBe("");
  expect(await page.getByRole("button", { name: "Unread", exact: true, pressed: true }).count()).toBe(1);
}, "?unread=1#/search/m/sample-2?q=glaze&unread=1"));

it("Trash advances the preview and Undo restores the row without reopening it", () => inBrowser(async (page) => {
  await search(page);
  await page.locator('[data-hit="sample-2"][aria-posinset]').waitFor();
  await open(page, 2);
  await reader(page).getByRole("button", { name: "Reply", exact: true }).focus();
  await page.keyboard.press("Delete");
  await reader(page).getByRole("heading", { name: "Glaze sample 3", exact: true }).waitFor();
  await row(page, 2).waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await row(page, 2).waitFor();
  expect(await row(page, 3).getAttribute("data-open")).toBe("");
}));

it("opens a reply for the result inside the Search reader", () => inBrowser(async (page) => {
  await search(page);
  await open(page, 2);
  await reader(page).getByRole("button", { name: "Reply", exact: true }).click();
  await reader(page).getByRole("textbox", { name: "Reply body" }).waitFor();
  expect(await row(page, 2).getAttribute("data-open")).toBe("");
  expect(hash(page)).toMatch(/^#\/search\/m\/sample-2/);
  await page.keyboard.press("Escape");
  await reader(page).getByRole("textbox", { name: "Reply body" }).waitFor({ state: "hidden" });
  expect(hash(page)).toMatch(/^#\/search\/m\/sample-2/);
}));

it("leaves the Ohbox scroll position alone", () => inBrowser(async (page) => {
  const ohbox = page.locator(".fr-list .ob-scroll");
  await ohbox.waitFor();
  await expect.poll(() => ohbox.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(150);
  await ohbox.evaluate((el) => { el.scrollTop = 150; });
  const before = await ohbox.evaluate((el) => el.scrollTop);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await search(page);
  await open(page, 2);
  expect(await ohbox.count()).toBe(0);
  await page.getByRole("navigation", { name: "Places", exact: true }).getByRole("button", { name: /^Ohbox/ }).click();
  await expect.poll(() => ohbox.evaluate((el) => el.scrollTop)).toBe(before);
}, "#/ohbox"));

it.each([1440, 390])("keeps the sorted query on reload after browser Back at %i pixels", (width) =>
  inBrowser(async (page) => {
    await search(page);
    await page.getByRole("button", { name: /^Sorted by / }).click();
    await page.getByRole("menuitemradio", { name: "Mailbox", exact: true }).click();
    await open(page, 2);
    await page.goBack();
    await expect.poll(() => hash(page)).toMatch(/^#\/search(?:\?|$)/);
    expect(await field(page).inputValue()).toBe("glaze");
    await page.reload();
    await row(page, 2).waitFor();
    expect(await field(page).inputValue()).toBe("glaze");
    await page.getByRole("button", { name: "Sorted by Mailbox" }).waitFor();
  }, "#/search", width),
);

it("restores the query and the reader from a Search link", () => inBrowser(async (page) => {
  await row(page, 2).waitFor();
  expect(await field(page).inputValue()).toBe("glaze");
  await expect.poll(() => page.getByRole("button", { name: /has attachment/i }).getAttribute("aria-pressed")).toBe("true");
  await reader(page).getByRole("heading", { name: "Glaze sample 2", exact: true }).waitFor();
  expect(await row(page, 2).getAttribute("data-open")).toBe("");
}, "#/search/m/sample-2?q=glaze&files=1"));

it("Back on a phone returns to the query and focuses the opened result", () => inBrowser(async (page) => {
  await search(page);
  await open(page, 2);
  await reader(page).getByRole("button", { name: "Search", exact: true }).click();
  await expect.poll(() => hash(page)).toMatch(/^#\/search(?:\?|$)/);
  expect(await field(page).inputValue()).toBe("glaze");
  await page.locator('[data-hit="sample-2"][aria-posinset]').waitFor();
  await expect.poll(() => row(page, 2).evaluate((el) => el.matches('[role="button"]:focus'))).toBe(true);
}, "#/search", 390));

it.each([1440, 390])("opens older Receipts in Search at %i px", (width) => inBrowser(async (page) => {
  const footer = page.getByRole("button", { name: "Older in Search" });
  await page.getByText("Glaze sample 5", { exact: true }).first().waitFor();
  await footer.click();
  const receipts = page.getByRole("button", { name: "Place: Receipts", exact: true, pressed: true });
  const until = page.getByRole("button", { name: /^Until /, pressed: true });
  await receipts.waitFor();
  await until.waitFor();
  await field(page).fill("glaze");
  await row(page, 2).waitFor();
  await row(page, 6).waitFor();
  for (const id of [1, 3, 4, 5]) expect(await row(page, id).count()).toBe(0);
  await expect.poll(() => hash(page), { timeout: 5_000 }).toContain("q=glaze");
  await page.reload();
  await receipts.waitFor();
  await until.waitFor();
  expect(await field(page).inputValue()).toBe("glaze");
}, "?older=1#/receipts", width));

it("keeps the exact older Receipts cutoff on a host with basic Search", () => inBrowser(async (page) => {
  await page.getByRole("button", { name: "Older in Search" }).click();
  await field(page).fill("glaze");
  await row(page, 2).waitFor();
  await row(page, 6).waitFor();
  for (const id of [1, 3, 4, 5]) expect(await row(page, id).count()).toBe(0);
}, "?older=words#/receipts"));

it.each([1440, 390])("Enter picks the day under the keys and sends no search before Apply at %i pixels", (width) =>
  inBrowser(async (page) => {
    await search(page);
    await page.getByRole("button", { name: "Date", exact: true }).click();
    await pickDay(page, "Since", "2026-11-19");
    const until = page.getByRole("button", { name: "Until", exact: true });
    await openAt(page, "Until", "2026-11-20");
    await dayButton(page, "2026-11-20").focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await expect.poll(() => until.evaluate((el) => el === document.activeElement)).toBe(true);
    expect(await page.getByRole("grid").count()).toBe(0);
    expect(await hash(page)).not.toContain("since=");
    await page.getByRole("menuitem", { name: "Apply" }).press("Enter");
    const year = thisYear === "2026" ? "" : " 2026";
    await page.getByRole("button", { name: `19 Nov${year} – 21 Nov${year}`, pressed: true }).waitFor();
    expect(await hash(page)).toContain("since=2026-11-19&until=2026-11-21");
  }, "?date=1#/search", width));

it("closes the open letter when the date range excludes it", () => inBrowser(async (page) => {
  await search(page);
  await open(page, 2);
  const subject = reader(page).getByRole("heading", { name: "Glaze sample 2", exact: true });
  await subject.waitFor();
  const date = page.getByRole("button", { name: "Date", exact: true });
  await date.click();
  await pickDay(page, "Since", "2026-11-20");
  await page.getByRole("menuitem", { name: "Apply" }).click();
  const since = page.getByRole("button", { name: /^Since /, pressed: true });
  await since.waitFor();
  expect(await subject.count()).toBe(1);
  await since.click();
  await date.click();
  await pickDay(page, "Since", "2026-11-21");
  await page.getByRole("menuitem", { name: "Apply" }).click();
  await row(page, 2).waitFor({ state: "detached" });
  await subject.waitFor({ state: "detached" });
  expect(await reader(page).getByRole("button", { name: "Reply", exact: true }).count()).toBe(0);
}, "?date=1#/search"));

it("closes the open letter when the words change while offline", () => inBrowser(async (page) => {
  await search(page);
  await open(page, 2);
  const subject = reader(page).getByRole("heading", { name: "Glaze sample 2", exact: true });
  await subject.waitFor();
  await page.context().setOffline(true);
  await field(page).fill("unmatched dispatch");
  await row(page, 2).waitFor({ state: "detached" });
  await subject.waitFor({ state: "detached" });
}));

it.each(["pair", "single"])("keeps the opened Unread letter after a matching date (%s)", (unread) => inBrowser(async (page) => {
  await row(page, 2).waitFor();
  await open(page, 2);
  await reader(page).getByRole("button", { name: "Mark unread", exact: true }).waitFor();
  expect(await row(page, 2).getAttribute("data-unread")).toBeNull();
  await page.getByRole("button", { name: "Date", exact: true }).click();
  await pickDay(page, "Since", "2026-11-20");
  await pickDay(page, "Until", "2026-11-20");
  await page.getByRole("menuitem", { name: "Apply" }).click();
  await expect.poll(() => hash(page)).toBe("#/search/m/sample-2?q=glaze&unread=1&since=2026-11-20&until=2026-11-20");
  // The fixture reports the synced scope only with its answer to this date refinement.
  await page.getByText(/only the mail synced so far was searched/i).waitFor();
  await reader(page).getByRole("button", { name: "Reply", exact: true }).waitFor();
  expect(await row(page, 2).count()).toBe(1);
  expect(await row(page, 2).getAttribute("data-open")).toBe("");
  expect(await row(page, 3).count()).toBe(unread === "pair" ? 1 : 0);
  await reader(page).getByRole("button", { name: "Reply", exact: true }).focus();
  await page.keyboard.press("Escape");
  await row(page, 2).waitFor({ state: "detached" });
  expect(await row(page, 3).count()).toBe(unread === "pair" ? 1 : 0);
}, `?unread=${unread}#/search?q=glaze&unread=1`));

it("after a reload, the open letter stays with its filtered Unread result", () => inBrowser(async (page) => {
  // A reload brings the reader back from the link; the letter it shows was read before the reload.
  await reader(page).getByRole("heading", { name: "Glaze sample 4", exact: true }).waitFor();
  await page.getByText(/only the mail synced so far was searched/i).waitFor();
  await row(page, 2).waitFor();
  await row(page, 4).waitFor();
  expect(await row(page, 4).getAttribute("data-open")).toBe("");
  await reader(page).getByRole("button", { name: "Reply", exact: true }).focus();
  await page.keyboard.press("Escape");
  await row(page, 4).waitFor({ state: "detached" });
  expect(await row(page, 2).count()).toBe(1);
}, "?unread=single#/search/m/sample-4?q=glaze&unread=1&since=2026-11-20&until=2026-11-20"));

it.each(["date", "words"] as const)("Back leaves Search after an automatic close by %s", (change) => inBrowser(async (page) => {
  await page.locator(".fr-list .ob-scroll").waitFor();
  await enterSearch(page);
  await search(page);
  await open(page, 2);
  if (change === "date") {
    await page.getByRole("button", { name: "Date", exact: true }).click();
    await pickDay(page, "Since", "2026-11-21");
    await page.getByRole("menuitem", { name: "Apply" }).click();
    await expect.poll(() => hash(page)).toBe("#/search?q=glaze&since=2026-11-21");
  } else {
    await field(page).evaluate((input) => {
      if (!(input instanceof HTMLInputElement)) throw new Error("Search field is missing");
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setValue.call(input, "clay");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      setValue.call(input, input.value + " study");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // The address takes the words once the field has rested for a second.
  await expect.poll(() => hash(page), { timeout: 5_000 }).toBe("#/search?q=clay+study");
    expect(await field(page).inputValue()).toBe("clay study");
  }
  await page.goBack();
  await expect.poll(() => hash(page)).toBe("#/ohbox");
}, "?date=1#/ohbox"));

it.each([0, 10, 20])("keeps every character while closing an open result at %i ms per key", (delay) => inBrowser(async (page) => {
  await page.locator(".fr-list .ob-scroll").waitFor();
  await enterSearch(page);
  await search(page);
  await open(page, 2);
  const subject = reader(page).getByRole("heading", { name: "Glaze sample 2", exact: true });
  await subject.waitFor();
  const input = field(page);
  await input.selectText();
  await input.pressSequentially("clay study", { delay });
  await subject.waitFor({ state: "detached" });
  // The address takes the words once the field has rested for a second.
  await expect.poll(() => hash(page), { timeout: 5_000 }).toBe("#/search?q=clay+study");
  expect(await input.inputValue()).toBe("clay study");
  await page.goBack();
  await expect.poll(() => hash(page)).toBe("#/ohbox");
}, "?date=1#/ohbox"));

it("keeps the opened letter when tighter search words still match it", () => inBrowser(async (page) => {
  await search(page);
  await open(page, 2);
  const subject = reader(page).getByRole("heading", { name: "Glaze sample 2", exact: true });
  await subject.waitFor();
  await field(page).fill("glaze sample 2");
  await row(page, 1).waitFor({ state: "detached" });
  await row(page, 2).waitFor();
  await expect.poll(() => subject.count()).toBe(1);
}));

it("keeps an opened archive letter when the new search still returns it", () => inBrowser(async (page) => {
  await page.getByRole("button", { name: "Older in Search" }).click();
  await field(page).fill("glaze");
  await row(page, 6).waitFor();
  await open(page, 6);
  const subject = reader(page).getByRole("heading", { name: "Glaze sample 6", exact: true });
  await subject.waitFor();
  await field(page).fill("glaze sample 6");
  await row(page, 2).waitFor({ state: "detached" });
  await row(page, 6).waitFor();
  expect(await subject.count()).toBe(1);
  await field(page).fill("not in the archive");
  await subject.waitFor({ state: "detached" });
}, "?older=1#/receipts"));
