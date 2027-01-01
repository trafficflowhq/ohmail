/**
 * LARGER TEXT ON AN ANDROID PHONE. The system's text size makes the app's words larger there and nothing else: heights,
 * gaps and columns stay as they are drawn. `text-size-adjust` on a phone's page does the same in this browser. No word
 * of a list row or of a reply's head may be cut by its box or stand on another one.
 */
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { Page } from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import { writeStatesPage } from "./write-states.mjs";

const { chromium } = createRequire(resolve(process.cwd(), "package.json"))(
  "@playwright/test",
) as typeof import("@playwright/test");
const ORIGIN = "http://larger.states.invalid";
let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
const html = { rows: "", write: "" };

beforeAll(async () => {
  const states = (await import("./touch-states.mjs")) as { touchStatesPage: () => Promise<string> };
  [html.rows, html.write] = await Promise.all([states.touchStatesPage(), writeStatesPage()]);
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

async function phone(check: (page: Page) => Promise<void>): Promise<void> {
  const context = await browser!.newContext({
    viewport: { width: 360, height: 780 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    await check(await context.newPage());
  } finally {
    await context.close();
  }
}
async function openAt(page: Page, body: string, query: string, ready: string): Promise<void> {
  await page.route(`${ORIGIN}/**`, (route) =>
    route.fulfill({ contentType: "text/html; charset=utf-8", body }),
  );
  await page.goto(`${ORIGIN}/?${query}`);
  await page.locator(ready).first().waitFor();
}

/** What is wrong with the words of each `box`, and how tall its first word is drawn. */
async function wordsOf(
  page: Page,
  box: string,
  scale: number,
): Promise<{ faults: string[]; tall: number; boxes: number }> {
  await page.evaluate((size) => {
    document.documentElement.style.setProperty("text-size-adjust", `${size * 100}%`);
    return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  }, scale);
  return page.evaluate((selector) => {
    const faults: string[] = [];
    let tall = 0;
    const boxes = [...document.querySelectorAll<HTMLElement>(selector)].filter(
      (el) => el.getClientRects().length > 0,
    );
    for (const el of boxes) {
      const [box, words] = [el.getBoundingClientRect(), [] as { said: string; at: DOMRect }[]];
      for (const line of el.children) {
        const at = line.getBoundingClientRect();
        if (at.height > 0 && line.textContent!.trim() && (at.top < box.top - 1 || at.bottom > box.bottom + 1))
          faults.push(`stands out: ${line.textContent!.trim()}`);
      }
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walk.nextNode(); node; node = walk.nextNode()) {
        const said = node.textContent!.trim();
        const range = document.createRange();
        range.selectNodeContents(node);
        const at = range.getBoundingClientRect();
        const hidden = !node.parentElement!.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        });
        if (!said || hidden || at.width < 2 || node.parentElement!.clientHeight === 1) continue;
        const own = node.parentElement!;
        if (at.right > own.getBoundingClientRect().right + 1 && getComputedStyle(own).overflowX === "visible")
          faults.push(`runs out of its box: ${said}`);
        // A face's own ascent and descent reach a little past its line.
        const spare = at.height * 0.2;
        let [left, right] = [at.left, at.right];
        for (let up: Element | null = node.parentElement; up && el.contains(up); up = up.parentElement) {
          const edge = up.getBoundingClientRect();
          if (up !== el && getComputedStyle(up).overflowY === "visible") continue;
          // The address beside a name gives way whole where the line has no room for both.
          if (up !== el && said.includes("@") && at.top >= edge.bottom - spare) right = left;
          if (right === left) break;
          if (at.top < edge.top - spare || at.bottom > edge.bottom + spare) faults.push(`cut: ${said}`);
          [left, right] = [Math.max(left, edge.left), Math.min(right, edge.right)];
        }
        if (right - left < 2) continue;
        tall ||= at.height;
        const seen = new DOMRect(left, at.top + spare, right - left, at.height - 2 * spare);
        for (const other of words)
          if (
            Math.min(seen.right, other.at.right) - Math.max(seen.left, other.at.left) > 2 &&
            Math.min(seen.bottom, other.at.bottom) - Math.max(seen.top, other.at.top) > 2
          )
            faults.push(`on each other: ${other.said} / ${said}`);
        words.push({ said, at: seen });
      }
    }
    return { faults: [...new Set(faults)], tall, boxes: boxes.length };
  }, box);
}

async function growing(page: Page, box: string): Promise<void> {
  const usual = await wordsOf(page, box, 1);
  expect(usual.boxes).toBeGreaterThan(0);
  expect(usual.faults, "the usual size").toEqual([]);
  for (const scale of [1.3, 1.5, 2]) {
    const larger = await wordsOf(page, box, scale);
    expect(larger.tall / usual.tall, "the words are larger").toBeGreaterThan(scale * 0.9);
    expect.soft(larger.faults, `at ${scale}`).toEqual([]);
  }
}

it("a mail row grows with its words", async () => {
  await phone(async (page) => {
    await openAt(page, html.rows, "", ".oh-row[data-listing][data-id]");
    const height = await page
      .locator(".oh-row[data-listing][data-id]")
      .first()
      .evaluate((row) => row.offsetHeight);
    expect(height, "the usual size keeps the usual row").toBe(88);
    await growing(page, ".oh-row[data-listing][data-id]");
  });
}, 60_000);

it.each(["reply", "forward"])(
  "the lines over a %s keep their labels clear of what they name",
  async (mode) => {
    await phone(async (page) => {
      const opened = { to: '"Vera Frei" <vera@home.example>, ', cc: "", bcc: "" };
      const asked = encodeURIComponent(JSON.stringify({ opened }));
      await openAt(
        page,
        html.write,
        `state=draft&device=phone&inline=${mode}&people=${asked}`,
        'html[data-ready="1"]',
      );
      await growing(page, ".oh-recipients");
    });
  },
  60_000,
);

it.each(["en", "de"])(
  "the words of an open signature stay on the letter (%s)",
  async (lang) => {
    await phone(async (page) => {
      await openAt(page, html.write, `state=draft&device=phone&lang=${lang}`, 'html[data-ready="1"]');
      await page.locator(".oh-composer-sigline .oh-composer-word").click();
      const words = page.locator(".oh-composer-sigline .oh-composer-word");
      await expect.poll(() => words.count()).toBe(2);
      const tops = async () => {
        const line = (await page.locator(".oh-composer-meta").boundingBox())!;
        const boxes = await Promise.all((await words.all()).map((word) => word.boundingBox()));
        for (const box of boxes)
          expect.soft(box!.x + box!.width).toBeLessThanOrEqual(line.x + line.width + 1);
        return boxes.map((box) => Math.round(box!.y));
      };
      const usual = await tops();
      expect(usual[1], "one line at the usual size").toBe(usual[0]);
      for (const scale of [1.3, 1.5, 2]) {
        await wordsOf(page, ".oh-composer-meta", scale);
        await tops();
      }
    });
  },
  60_000,
);

/* Edit is pressed while the keyboard is down; it comes up after, and the phone's window ends above it. */
it.each([
  [1, 360, 780, 300],
  [1.5, 360, 800, 280],
  [2, 393, 851, 330],
])(
  "the signature being written in a reply is seen above the keyboard (text %f)",
  async (size, width, height, keys) => {
    await phone(async (page) => {
      await page.setViewportSize({ width, height });
      const query = "state=draft&device=phone&lang=de&resize=1&inline=reply";
      await openAt(page, html.write, query, 'html[data-ready="1"]');
      await wordsOf(page, ".oh-composer-meta", size);
      await page.locator(".oh-composer-sigline .oh-composer-word").first().click();
      await page.setViewportSize({ width, height: height - keys });
      await page.keyboard.type("a");
      const seen = () =>
        page.evaluate(() => {
          const line = getSelection()!.getRangeAt(0).getClientRects()[0]!;
          const box = document.querySelector(".oh-composer-scroll")!.getBoundingClientRect();
          const [top, bottom] = [Math.max(box.top, 0), Math.min(box.bottom, innerHeight)];
          return (Math.min(line.bottom, bottom) - Math.max(line.top, top)) / line.height;
        });
      await expect.poll(seen, { timeout: 4000 }).toBeGreaterThan(0.99);
    });
  },
  60_000,
);
