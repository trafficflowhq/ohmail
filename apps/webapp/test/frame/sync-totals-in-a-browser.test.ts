import { createRequire } from "node:module";
import { resolve } from "node:path";
import { afterAll, expect, it } from "vitest";

const require_ = createRequire(resolve("package.json"));
const { chromium } = require_("@playwright/test") as typeof import("@playwright/test");
let browser: Awaited<ReturnType<typeof chromium.launch>>;
let script: string;
let css: string;

/* Built while the file is read: the page's bundle is seconds of work on a busy host, and a hook has ten. */
{
  const { build } = await import("esbuild");
  const { outputFiles } = await build({
    entryPoints: ["apps/webapp/test/frame/sync-totals-page/entry.tsx"],
    outdir: "out",
    write: false,
    bundle: true,
    platform: "browser",
    conditions: ["ohmail-source"],
    jsx: "automatic",
    loader: { ".woff": "dataurl", ".woff2": "dataurl" },
    alias: { "next-intl": resolve("apps/webapp/test/editor-feel/intl-shim.mjs") },
    banner: { js: "window.process = window.process || { env: {} };" },
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
  });
  script = outputFiles.find(({ path }) => path.endsWith(".js"))!.text;
  css = outputFiles.find(({ path }) => path.endsWith(".css"))!.text;
  browser = await chromium.launch();
}
afterAll(async () => {
  await browser?.close();
});

it.each([
  ["en", "of", "messages", "7 so far", "1 mailbox counting"],
  ["de", "von", "Nachrichten", "Bisher 7", "1 Postfach wird gezählt"],
] as const)(
  "keeps the sync totals when a mailbox is added mid-sync and a read fails (%s)",
  async (lang, of, messages, added, counting) => {
    const n = new Intl.NumberFormat(lang).format;
    const pair = (count: number, total: number) => `${n(count)} ${of} ${n(total)}`;
    const header = `${pair(36000, 78000)} ${messages}`;
    const first = pair(12000, 30000);
    const second = pair(24000, 48000);
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(8000);
    try {
      await page.route("https://app.ohmail.test/**", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `<html lang="${lang}"><body class="oh-root"><div id="app" style="width:240px"></div></body></html>`,
        }),
      );
      await page.goto("https://app.ohmail.test/");
      await page.addStyleTag({ content: css });
      await page.addScriptTag({ content: script });
      const trigger = page.getByRole("button").first();
      const percent = Math.floor((36000 * 100) / 78000) + "%";
      await expect.poll(() => trigger.getAttribute("data-tip")).toContain(percent);
      expect(await trigger.innerText()).toBe(pair(36000, 78000));
      await page.locator('.oh-sync-rail button[aria-haspopup="dialog"]').click();
      const card = page.getByRole("dialog");
      await card.waitFor();
      const total = card.locator(".sync-total");
      await expect.poll(() => total.textContent()).toContain(header);
      expect(await total.textContent()).not.toContain(counting);

      await page.evaluate(() => (window as unknown as { syncTotals: { add(): void } }).syncTotals.add());
      await expect.poll(() => card.textContent(), { timeout: 8000 }).toContain(added);
      expect(await total.textContent()).toContain(`${header} · ${counting}`);
      // The counting phrase wraps as one unit, never leaving a word alone on the next line.
      const phrase = total.locator(".sync-counting");
      expect(await phrase.textContent()).toBe(`· ${counting}`);
      expect(await phrase.evaluate((el) => new Set([...el.getClientRects()].map((r) => r.top)).size)).toBe(1);
      expect(await total.locator(".oh-sync-meter").count()).toBe(1);
      const entries = card.locator(".sync-entry");
      expect(await entries.count()).toBe(3);
      expect(await entries.nth(0).textContent()).toContain(first);
      expect(await entries.nth(1).textContent()).toContain(second);
      expect(await entries.locator(".oh-sync-meter").count()).toBe(2);
      expect(await entries.nth(2).locator(".oh-sync-meter").count()).toBe(0);
      expect(await trigger.getAttribute("data-tip")).toContain(percent);
      expect(await trigger.innerText()).toBe(pair(36000, 78000));
      expect(await trigger.locator(".oh-sync-fill").evaluate((el) => new DOMMatrix(el.style.transform).a)).toBeCloseTo(36000 / 78000, 6);

      // A failed read falls back to what the mail state holds: the totals stay.
      await page.evaluate(() => (window as unknown as { syncTotals: { fail(on: boolean): void } }).syncTotals.fail(true));
      await page.waitForTimeout(5500);
      expect(await total.textContent()).toContain(header);
      expect(await entries.nth(0).textContent()).toContain(first);
      expect(await trigger.getAttribute("data-tip")).toContain(percent);
      expect(await trigger.innerText()).toBe(pair(36000, 78000));
      expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      const shots = process.env.SYNC_TOTALS_SHOTS;
      if (shots) await page.screenshot({ path: `${shots}/sync-totals-${lang}.png` });
    } finally {
      await page.close();
    }
  },
  30_000,
);

/* The mailbox a check names is its address, whole — the fixture's boxes live at the addresses "1" and "2". */
it.each([
  ["en", "Checking 2 mailboxes…", "Up to date", "Waiting for 2", "2 new", "Couldn’t check 2"],
  ["de", "Prüfe 2 Postfächer…", "Auf dem neuesten Stand", "Warte auf 2", "2 neu", "Prüfung für 2 fehlgeschlagen"],
] as const)("names the check and a slow mailbox on the rail (%s)", async (lang, checking, current, waiting, arrived, failed) => {
  const page = await browser.newPage();
  try {
    const now = new Date().toISOString();
    const mailboxes = ["1", "2"].map((id) => ({ id, requestedAt: now }));
    let deliver = false;
    await page.route("**/*", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/sync-check") return route.fulfill({
        contentType: "text/html",
        body: `<html lang="${lang}"><body class="oh-root"><div id="app" style="width:240px"></div></body></html>`,
      });
      const creates = deliver && path === "/api/sync" ? [1, 2].map((seq) => ({
        type: "message", op: "create", seq, id: String(seq), updatedAt: now,
        entity: { id: String(seq), mailboxId: "1", folder: "INBOX", updatedAt: now },
      })) : [];
      if (creates.length) deliver = false;
      return route.fulfill({ json: path.endsWith("/pull")
        ? { requested: 2, mailboxes, requestedAt: now }
        : { changes: { creates, updates: [], moves: [], deletes: [] }, cursor: "end", hasMore: false, serverTime: now },
      });
    });
    await page.goto("https://app.ohmail.test/sync-check");
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: script });
    const trigger = page.getByRole("button").first();
    await trigger.waitFor({ timeout: 5000 });
    const press = (mode: string) => page.evaluate((action) =>
      (window as unknown as { checkMail(value: string): void }).checkMail(action), mode);
    await press("current");
    await expect.poll(() => trigger.textContent(), { timeout: 1500 }).toContain(checking);
    expect(await trigger.locator(".oh-railentry-name").innerText()).toBe(lang === "de" ? "Prüfe Mails" : "Checking");
    expect(await trigger.getAttribute("data-pull-active")).toBe("");
    expect(await trigger.getAttribute("data-tip")).toBe(checking);
    /* The sentence reaches a screen reader too: the entry describes itself with it while it checks. */
    const described = await trigger.getAttribute("aria-describedby");
    expect(described, "the entry describes itself while it checks").toBeTruthy();
    expect(await page.locator(`[id="${described}"]`).textContent()).toBe(checking);
    await expect.poll(() => trigger.textContent(), { timeout: 5000 }).toContain(current);
    deliver = true;
    await press("new");
    await expect.poll(() => trigger.textContent(), { timeout: 5000 }).toContain(arrived);
    await press("slow");
    await expect.poll(() => trigger.textContent(), { timeout: 6000 }).toContain(waiting);
    await press("failed");
    await expect.poll(() => trigger.textContent(), { timeout: 5000 }).toContain(failed);
  } finally {
    await page.close();
  }
}, 20_000);
