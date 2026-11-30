import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readerStatesPage } from "../../../packages/app/test/states/reader-states.mjs";

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const { chromium } = require_("@playwright/test") as typeof import("@playwright/test");
type Browser = Awaited<ReturnType<typeof chromium.launch>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;

const ORIGIN = "https://news-reader-layout.states.invalid";
const captureDir = process.env.NEWS_READER_CAPTURE_DIR ?? ".";
let browser: Browser | null = null;
let html: Promise<string> | undefined;

beforeAll(async () => {
  browser = await chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
});

async function open(page: Page, width: number) {
  const content = await (html ??= readerStatesPage());
  await page.route("**/*", (route) =>
    route.request().url().startsWith(ORIGIN + "/")
      ? route.fulfill({ contentType: "text/html", body: content })
      : route.abort(),
  );
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`${ORIGIN}/?read=1&wide=1&open=rd-a`);
  const reader = page.getByRole("region", { name: "Open message", exact: true });
  await reader.locator("[data-conv-id] .oh-message").first().waitFor({ timeout: 6_000 });
  return reader;
}

describe("a thread's reading cards keep one column", () => {
  it("RED CONTROL: wide HTML in the open letter must not move the other cards", async () => {
    const page = await browser!.newPage({ reducedMotion: "reduce" });
    try {
      const reader = await open(page, 1280);
      await page.addStyleTag({ content: ".rd-letter:first-child > article.oh-message { width: max-content; }" });
      const geometry = await reader.evaluate((root) => {
        const scroll = root.querySelector<HTMLElement>("[data-reading-scroll]")!;
        scroll.scrollTop = scroll.scrollHeight;
        const cards = [...root.querySelectorAll<HTMLElement>("[data-conv-id] .oh-message")].slice(0, 3);
        const boxes = cards.map((card) => {
          const box = card.getBoundingClientRect();
          return { left: box.left, right: box.right, top: box.top, bottom: box.bottom };
        });
        const foot = root.querySelector<HTMLElement>(".oh-sheet-foot")!.getBoundingClientRect();
        return { boxes, scrollBottom: scroll.getBoundingClientRect().bottom, footTop: foot.top };
      });
      expect(geometry.boxes).toHaveLength(3);
      expect(geometry.boxes.map(({ left, right }) => [left, right]), "all cards share the reading column").toEqual(
        Array.from({ length: 3 }, () => [geometry.boxes[0]!.left, geometry.boxes[0]!.right]),
      );
      expect(geometry.boxes[2]!.bottom, "the action bar covers no card").toBeLessThanOrEqual(geometry.footTop);
      expect(geometry.scrollBottom, "the action bar stays inside the reader").toBeGreaterThanOrEqual(geometry.footTop);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("captures the broken and corrected geometry at the supported desktop widths", async () => {
    const page = await browser!.newPage({ reducedMotion: "reduce" });
    try {
      for (const width of [1280, 1920, 3300]) {
        const reader = await open(page, width);
        const broken = await page.addStyleTag({ content: ".rd-letter:first-child > article.oh-message { width: max-content; }" });
        await page.screenshot({ path: join(captureDir, `before-${width}.png`) });
        await broken.evaluate((style) => (style as HTMLStyleElement).remove());
        await page.screenshot({ path: join(captureDir, `after-${width}.png`) });
        await reader.waitFor();
      }
    } finally {
      await page.close();
    }
  }, 60_000);
});
