import { createRequire } from "node:module";
import { resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

const require_ = createRequire(resolve("package.json"));
const { chromium } = require_("@playwright/test") as typeof import("@playwright/test");
let browser: Awaited<ReturnType<typeof chromium.launch>>;
let script: string;
let css: string;

beforeAll(async () => {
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
});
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
      await expect.poll(() => trigger.textContent()).toContain(percent);
      await trigger.click();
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
      expect(await trigger.textContent()).toContain(percent);
      expect(await trigger.locator(".oh-sync-fill").evaluate((el) => (el as HTMLElement).style.width)).toBe(percent);

      // A failed read falls back to what the mail state holds: the totals stay.
      await page.evaluate(() => (window as unknown as { syncTotals: { fail(on: boolean): void } }).syncTotals.fail(true));
      await page.waitForTimeout(5500);
      expect(await total.textContent()).toContain(header);
      expect(await entries.nth(0).textContent()).toContain(first);
      expect(await trigger.textContent()).toContain(percent);
      expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      const shots = process.env.SYNC_TOTALS_SHOTS;
      if (shots) await page.screenshot({ path: `${shots}/sync-totals-${lang}.png` });
    } finally {
      await page.close();
    }
  },
  30_000,
);
