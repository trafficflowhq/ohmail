import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { readerStatesPage } from "../../../packages/app/test/states/reader-states.mjs";

const requireFromRoot = createRequire(resolve(process.cwd(), "package.json"));
const { chromium } = requireFromRoot("@playwright/test") as typeof import("@playwright/test");

it("keeps the German release actions accessible without splitting the introductory word", async () => {
  const body = await readerStatesPage("apps/webapp/test/screener-geometry-page.tsx");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1024, height: 760 } });
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body }));
    await page.goto("https://screener.states.invalid/?lang=de");
    const panel = page.getByRole("toolbar").filter({ hasText: "Zulassen" });
    const more = panel.getByRole("button", { name: "Mehr", exact: true });
    await more.waitFor();
    await page.evaluate(() => document.fonts.ready);
    const lines = await panel.getByText("Zulassen", { exact: true }).evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getClientRects().length;
    });
    expect(lines).toBeLessThanOrEqual(1);
    for (const name of ["Ohbox", "News", "Belege"]) {
      expect(await panel.getByRole("button", { name }).isVisible()).toBe(true);
    }
    await more.click();
    await page.getByRole("menuitem", { name: "Noch einmal fragen", exact: true }).waitFor();
  } finally {
    await browser.close();
  }
}, 90000);

/** A press where the first row's subject is drawn. On a touch screen the row's open control takes it. */
async function pressSubject(page: import("@playwright/test").Page, how: "click" | "tap") {
  const subject = page.locator(".oh-row[data-listing]").first().locator(".oh-row-subject").first();
  await subject.waitFor();
  const box = (await subject.boundingBox())!;
  const [x, y] = [box.x + Math.min(8, box.width / 2), box.y + box.height / 2];
  if (how === "tap") await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
}

it("keeps Receipts reachable from a screened sender on a phone", async () => {
  const body = await readerStatesPage("apps/webapp/test/screener-geometry-page.tsx");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body }));
    await page.goto("https://screener.states.invalid/?lang=de");
    await pressSubject(page, "click");
    const bar = page.getByRole("toolbar").filter({ hasText: "Zulassen" });
    await page.evaluate(() => document.fonts.ready);
    await bar.getByRole("button", { name: "Mehr", exact: true }).click();
    await page.getByRole("menuitem", { name: "Noch einmal fragen", exact: true }).waitFor();
    const receipts = page.getByRole("menuitem", { name: "Belege", exact: true });
    await receipts.click({ trial: true });
    const box = await receipts.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  } finally {
    await browser.close();
  }
}, 90000);

async function onPhone(
  section: string,
  lang: string,
  width: number,
  check: (page: import("@playwright/test").Page) => Promise<void>,
) {
  const body = await readerStatesPage("apps/webapp/test/screener-geometry-page.tsx");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: true });
    page.setDefaultTimeout(5000);
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body }));
    await page.goto(`https://screener.states.invalid/?lang=${lang}&section=${section}`);
    await page.locator(".oh-row[data-listing]").first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    await check(page);
  } finally {
    await browser.close();
  }
}

it.each(["en", "de"])(
  "lets a tap reach the final suggestion group above the dock in %s",
  async (lang) => {
    await onPhone("waiting", lang, 390, async (page) => {
      await page.locator(".sc-tool-heading button").tap();
      const last = page.getByRole("menuitemradio", { name: /No suggestion|Kein Vorschlag/ });
      await last.tap({ timeout: 2500 });
      await page.locator(".oh-row-open").and(page.getByRole("button", { name: /Visitor/ })).waitFor();
      expect(await page.locator(".oh-row[data-listing]").count()).toBe(1);
    });
  },
  90000,
);

it.each([
  ["spam", "en", 360],
  ["spam", "de", 360],
  ["spam", "en", 390],
  ["spam", "de", 390],
  ["screened", "en", 360],
  ["screened", "de", 390],
  ["failed", "de", 390],
] as const)(
  "fits the %s actions within the %s phone bar at %i",
  async (section, lang, width) => {
    await onPhone(section, lang, width, async (page) => {
      await pressSubject(page, "tap");
      const bar = page.locator(".oh-actionpanel-bar").last();
      await bar.waitFor();
      await page.evaluate(() => document.fonts.ready);
      const edges = await bar.evaluate((node) => {
        const clip = Math.min(
          node.parentElement!.getBoundingClientRect().right,
          node.getBoundingClientRect().right,
        );
        return [...node.querySelectorAll("button")]
          .filter((b) => b.getBoundingClientRect().width > 0)
          .map((b) => b.getBoundingClientRect().right - clip);
      });
      expect(Math.max(...edges)).toBeLessThanOrEqual(0.5);
      const more = bar.getByRole("button", { name: /^(More|Mehr)$/ });
      if (await more.isVisible()) await more.tap();
      const label = section === "failed" ? "Doch vom Absender" : lang === "de" ? "Belege" : "Receipts";
      await page
        .getByRole("menuitem", { name: label })
        .or(bar.getByRole("button", { name: label }))
        .waitFor();
    });
  },
  90000,
);
