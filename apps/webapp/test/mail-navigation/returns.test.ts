import { chromium, type Browser, type Locator, type Page } from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";

const origin = "https://mail-navigation.test";
let browser: Browser;
let html: string;

beforeAll(async () => {
  const bundle = await build({
    entryPoints: ["apps/webapp/test/mail-navigation/page.tsx"],
    outdir: "out",
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    conditions: ["ohmail-source"],
    jsx: "automatic",
    loader: { ".woff2": "dataurl" },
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
});
afterAll(async () => {
  await browser?.close();
});

async function visit(width: number, start: string, test: (page: Page) => Promise<void>) {
  const page = await browser.newPage({
    viewport: { width, height: 680 },
    reducedMotion: "reduce",
    hasTouch: width === 390,
  });
  try {
    await page.route(`${origin}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
    page.setDefaultTimeout(4_000);
    await page.goto(origin + start);
    await test(page);
  } finally {
    await page.close();
  }
}

const hash = (page: Page) => new URL(page.url()).hash;
const ohbox = (page: Page) => page.locator(".fr-list .ob-scroll");
const byId = (page: Page, id: string) => page.locator(`.fr-list .oh-row[data-id="${id}"]`);

interface ViewportPosition {
  id: string | null;
  offset: number;
  footer: number | undefined;
  top: number;
  max: number;
}

async function position(list: Locator, rows: string, footer?: string, beforeClick = false) {
  return list.evaluate(
    (el, { rows, footer, beforeClick }) => {
      const read = (): ViewportPosition => {
        const port = el.getBoundingClientRect();
        const row = [...el.querySelectorAll<HTMLElement>(rows)].find((row) => {
          const bounds = row.getBoundingClientRect();
          return bounds.bottom > port.top && bounds.top < port.bottom;
        });
        const end = footer ? el.querySelector(footer)?.getBoundingClientRect() : undefined;
        return {
          id: row?.dataset.id ?? row?.dataset.streamItem ?? null,
          offset: Math.round((row?.getBoundingClientRect().top ?? port.top) - port.top),
          footer: end ? Math.round(end.bottom - port.bottom) : undefined,
          top: el.scrollTop,
          max: el.scrollHeight - el.clientHeight,
        };
      };
      if (beforeClick) {
        const press = new Promise<ViewportPosition>((resolve) => {
          el.addEventListener("click", () => resolve(read()), { capture: true, once: true });
        });
        (window as Window & { departingList?: Promise<ViewportPosition> }).departingList = press;
      }
      return read();
    },
    { rows, footer, beforeClick },
  );
}

async function departed(page: Page) {
  return page.evaluate(
    () => (window as Window & { departingList?: Promise<ViewportPosition> }).departingList!,
  );
}

async function scrolled(list: Locator, top: number) {
  await list.waitFor();
  await expect.poll(() => list.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(150);
  await list.evaluate((el, top) => {
    el.scrollTop = top;
  }, top);
}

async function expectPosition(
  list: Locator,
  rows: string,
  before: Awaited<ReturnType<typeof position>>,
  footer?: string,
) {
  let after: ViewportPosition | undefined;
  try {
    await expect
      .poll(
        async () => {
          after = await position(list, rows, footer);
          return {
            id: after.id,
            offset: Math.abs(after.offset - before.offset) <= 2,
            footer:
              before.footer === undefined || after.footer === undefined
                ? after.footer === before.footer
                : Math.abs(after.footer - before.footer) <= 2,
          };
        },
        { message: `Restore the viewport from ${JSON.stringify(before)}` },
      )
      .toEqual({ id: before.id, offset: true, footer: true });
  } catch (cause) {
    const saved = await list.evaluate(() => history.state?.ohmailListPosition);
    throw new Error(`Returned viewport: ${JSON.stringify({ after, saved })}`, { cause });
  }
}

const ohboxRows = ".oh-row[data-id]";
it.each([false, true])("returns to the Ohbox footer from History with reload=%s", (reload) =>
  visit(390, "#/ohbox", async (page) => {
    const list = ohbox(page);
    const button = list.getByRole("button", { name: "History", exact: true });
    await scrolled(list, 100_000);
    await button.scrollIntoViewIfNeeded();
    await position(list, ohboxRows, ".oh-listtail", true);
    await button.click();
    const before = await departed(page);
    expect(before.id).not.toBeNull();
    expect(before.top).toBeGreaterThan(0);
    expect(before.footer).toBeDefined();
    await expect.poll(() => hash(page)).toMatch(/^#\/history/);
    if (reload) await page.reload();
    await page.goBack();
    await expect.poll(() => hash(page)).toBe("#/ohbox");
    await expectPosition(list, ohboxRows, before, ".oh-listtail");
    expect(await button.isVisible()).toBe(true);
  }),
);

it.each([470, 740])("returns from the Screener shortcut to Ohbox at %i px", (top) =>
  visit(1440, "#/ohbox", async (page) => {
    const list = ohbox(page);
    const door = page.getByRole("button", { name: /sender.*waiting.*open the Screener/i });
    await door.waitFor();
    await scrolled(list, top);
    const before = await position(list, ohboxRows);
    expect(before.top).toBe(top);
    expect(before.id).not.toBeNull();
    await door.click();
    await expect.poll(() => hash(page)).toMatch(/^#\/screener/);
    await page.goBack();
    await expectPosition(list, ohboxRows, before);
  }),
);

it.each([390, 1440])("returns to the updated Ohbox position after Forward and Back at %i px", (width) =>
  visit(width, "#/ohbox", async (page) => {
    const list = ohbox(page);
    const door = page.getByRole("button", { name: /sender.*waiting.*open the Screener/i });
    await door.waitFor();
    await scrolled(list, 470);
    const first = await position(list, ohboxRows);
    await door.click();
    await expect.poll(() => hash(page)).toMatch(/^#\/screener/);
    await page.goBack();
    await expectPosition(list, ohboxRows, first);
    for (const [top, reload] of [
      [1010, false],
      [1240, true],
    ] as const) {
      await scrolled(list, top);
      const updated = await position(list, ohboxRows);
      expect(updated.id).not.toBe(first.id);
      await page.goForward();
      await expect.poll(() => hash(page)).toMatch(/^#\/screener/);
      if (reload) await page.reload();
      await page.goBack();
      await expectPosition(list, ohboxRows, updated);
    }
  }),
);

it.each([390, 1440])("returns to the older Receipts footer at %i px", (width) =>
  visit(width, "#/receipts", async (page) => {
    const list = page.locator(width === 390 ? ".fr-list [data-reading-scroll]" : ".fr-list .pl-scroll");
    const rows = width === 390 ? "[data-stream-item]" : ".oh-row[data-id]";
    const footer = ".st-search-tail";
    const button = page.getByRole("button", { name: "Older in Search" });
    for (const reload of [false, true]) {
      await scrolled(list, 100_000);
      await button.scrollIntoViewIfNeeded();
      await position(list, rows, footer, true);
      await button.click();
      const before = await departed(page);
      expect(before.top).toBeGreaterThan(0);
      expect(before.id).not.toBeNull();
      expect(before.footer).toBeDefined();
      await expect.poll(() => hash(page)).toMatch(/^#\/search\?/);
      await page.getByRole("textbox", { name: "Search", exact: true }).waitFor();
      if (reload) await page.reload();
      await page.goBack();
      await expect.poll(() => hash(page)).toBe("#/receipts");
      await expectPosition(list, rows, before, footer);
    }
  }),
);

async function place(page: Page, width: number, name: string) {
  if (width === 390) await page.getByRole("button", { name: "More", exact: true }).click();
  await page
    .getByRole("navigation", { name: "Places", exact: true })
    .getByRole("button", { name: new RegExp(`^${name}(?:$|[ ,])`) })
    .click();
}

it("a single Back after reloading returns to the preceding tag", () =>
  visit(1440, "#/ohbox", async (page) => {
    await place(page, 1440, "Tags");
    await place(page, 1440, "Workshop project");
    await expect.poll(() => hash(page)).toMatch(/^#\/tag\/workshop\/m\//);
    await place(page, 1440, "Studio project");
    await expect.poll(() => hash(page)).toMatch(/^#\/tag\/studio\/m\//);
    await page.reload();
    await page.goBack();
    await expect.poll(() => hash(page)).toMatch(/^#\/tag\/workshop\/m\//);
    const arrival = hash(page);
    const other = arrival.endsWith("/inbox-2") ? "inbox-3" : "inbox-2";
    await byId(page, other).click();
    await expect.poll(() => hash(page)).toBe(`#/tag/workshop/m/${other}`);
    await page.goBack();
    await expect.poll(() => hash(page)).toBe(arrival);
  }));

it.each([390, 1440])("keeps the Mailbox-sorted search after Back and reload at %i px", (width) =>
  visit(width, "#/search", async (page) => {
    const query = page.getByRole("textbox", { name: "Search", exact: true });
    await query.fill("Atlas");
    const hits = page.locator(".fr-list [data-hit]");
    const readHits = () => hits.evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset.hit));
    await expect.poll(() => hits.count()).toBe(5);
    await page.getByRole("button", { name: /^Sorted by/ }).click();
    await page.getByRole("menuitemradio", { name: "Mailbox" }).click();
    await page.getByRole("button", { name: "Sorted by Mailbox" }).waitFor();
    const sorted = await readHits();
    expect([...sorted].sort()).toEqual(["inbox-2", "inbox-3", "inbox-4", "inbox-5", "inbox-6"]);
    await hits.nth(2).locator(".oh-row").click();
    await expect.poll(() => hash(page)).toMatch(/\/m\/inbox-/);
    await page.goBack();
    await expect.poll(() => hash(page)).toMatch(/^#\/search(?:\?|$)/);
    await page.reload();
    await expect.poll(() => query.inputValue()).toBe("Atlas");
    await page.getByRole("button", { name: "Sorted by Mailbox" }).waitFor();
    await expect.poll(readHits).toEqual(sorted);
  }),
);

it.each([false, true])("returns to the phone Ohbox from Calendar with reload=%s", (reload) =>
  visit(390, "#/ohbox", async (page) => {
    const list = ohbox(page);
    await scrolled(list, 416);
    const before = await position(list, ohboxRows);
    expect(before.top).toBe(416);
    expect(before.id).not.toBeNull();
    await place(page, 390, "ohcal · Calendar");
    await expect.poll(() => hash(page)).toBe("#/cal/agenda");
    if (reload) await page.reload();
    await page.getByRole("button", { name: "Mail", exact: true }).click();
    await expect.poll(() => hash(page)).toBe("#/ohbox");
    await expectPosition(list, ohboxRows, before);
  }),
);

it.each([390, 1440])("toggles the open letter's tag from Ohbox and a tag at %i px", (width) =>
  visit(width, "#/ohbox/m/inbox-2", async (page) => {
    const heading = page.getByRole("heading", { name: "Atlas sample 2", exact: true });
    const tag = page.locator(".fr-reading").getByText("Workshop project", { exact: true });
    const toggle = async () => {
      await heading.waitFor();
      await page.keyboard.press("Control+k");
      await page.getByPlaceholder("Type a command…").fill("Workshop project");
      await page.getByRole("option", { name: /Tag: Workshop project/ }).click();
    };
    await tag.waitFor();
    await toggle();
    await tag.waitFor({ state: "hidden" });
    await page.evaluate(() => {
      location.hash = "/tag/studio/m/inbox-2";
    });
    await heading.waitFor();
    await toggle();
    await tag.waitFor();
  }),
);

it.each([390, 1440])("names the receiving mailboxes on distinct and folded rows at %i px", (width) =>
  visit(width, "#/ohbox", async (page) => {
    for (const [id, name, word] of [
      ["inbox-0", "Workshop Mail", "prim…"],
      ["inbox-1", "Studio Mail", "seco…"],
    ] as const) {
      const row = byId(page, id);
      const chip = row.locator(".oh-row-mailbox [title]");
      await chip.waitFor();
      expect(await chip.innerText()).toBe(word);
      expect(await chip.getAttribute("title")).toContain(name);
      expect(await row.locator(".oh-row-open").getAttribute("aria-description")).toContain(name);
    }
    const folded = ohbox(page).locator(ohboxRows).filter({ hasText: "Daily dispatch" });
    expect(await folded.count()).toBe(1);
    const pair = folded.locator(".oh-row-mailbox [title]");
    await pair.waitFor();
    expect((await pair.innerText()).split(" ").sort()).toEqual(["prim…", "seco…"].sort());
    const description = await folded.locator(".oh-row-open").getAttribute("aria-description");
    expect(description).toContain("Workshop Mail");
    expect(description).toContain("Studio Mail");
  }),
);

it("leaves the mailbox label off when there is only one mailbox", () =>
  visit(390, "?single=1#/ohbox", async (page) => {
    const row = byId(page, "inbox-0");
    await row.waitFor();
    expect(await row.getByText("Workshop Mail", { exact: true }).count()).toBe(0);
    expect(await row.locator(".oh-row-mailbox").count()).toBe(0);
  }));

it.each([390, 1440])("keeps receiving mailbox labels visible with a long sender at %i px", (width) =>
  visit(width, "?long-sender=1#/ohbox", async (page) => {
    for (const [id, name] of [
      ["inbox-0", "Workshop Mail"],
      ["inbox-1", "Studio Mail"],
    ]) {
      const label = byId(page, id!).locator(".oh-row-mailbox [title]");
      await label.waitFor();
      expect(await label.getAttribute("title")).toContain(name);
      await expect
        .poll(() =>
          label.evaluate((el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            const text = range.getBoundingClientRect();
            for (let parent = el.parentElement; parent; parent = parent.parentElement) {
              const style = getComputedStyle(parent);
              const box = parent.getBoundingClientRect();
              if (style.overflowX !== "visible" && (text.left < box.left - 1 || text.right > box.right + 1))
                return false;
              if (style.overflowY !== "visible" && (text.top < box.top - 1 || text.bottom > box.bottom + 1))
                return false;
              if (parent.classList.contains("oh-row")) {
                return text.width > 0 && text.left >= box.left && text.right <= box.right;
              }
            }
            return text.width > 0;
          }),
        )
        .toBe(true);
    }
  }),
);
