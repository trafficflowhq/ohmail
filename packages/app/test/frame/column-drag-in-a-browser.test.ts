/**
 * A COLUMN'S HANDLE DRAGGED ACROSS THE PAGE, IN TWO REAL ENGINES. The Ohbox's states page with a conversation open,
 * at the size of the desktop app's window, in Chromium and in WebKit (the engine the Linux and macOS apps draw in). A
 * drag that starts on the list's handle or the sidebar's and runs fast over the list, the letter or past the window's
 * edge sets the width and selects no text on its way, during the drag or after it; a person's own selection and focus
 * stay where they were, and a double press still gives the theme's width back.
 */
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { Browser, BrowserType, Locator, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const { chromium, webkit } = require_("@playwright/test") as typeof import("@playwright/test");

const ORIGIN = "https://column.drag.states.invalid";
const ENGINES: [string, BrowserType][] = [
  ["Chromium", chromium],
  ["WebKit", webkit],
];
/* The desktop app's web view at the size a person drags it in. */
const WINDOW = { width: 1412, height: 952 };
let html = "";
const browsers = new Map<string, Browser>();

beforeAll(async () => {
  const states = (await import("../states/ohbox-states.mjs")) as { ohboxStatesPage: () => Promise<string> };
  html = await states.ohboxStatesPage();
  for (const [name, engine] of ENGINES) browsers.set(name, await engine.launch());
}, 120_000);
afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
});

async function ohbox(name: string): Promise<Page> {
  const page = await browsers.get(name)!.newPage({ viewport: WINDOW });
  await page.route(`${ORIGIN}/**`, (route) =>
    route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
  );
  await page.goto(`${ORIGIN}/?open=ben-kiln`);
  /* The open letter's own text, which arrives a moment after its head. */
  await page.locator('.rd-letter[aria-current="true"] .msg-p').first().waitFor();
  return page;
}

/** Where the pointer runs from the handle's middle, point by point. */
type Path = (at: { x: number; y: number }) => [number, number][];

const handleOf = (page: Page, column: "rail" | "list") =>
  page.locator(`.oh-columnhandle[data-column="${column}"]`);
const selected = (page: Page) => page.evaluate(() => String(getSelection()));
const leftOf = async (handle: Locator) => (await handle.boundingBox())!.x;

/** Two points on one line of the open letter's own text, some words apart, in the window's px. */
const letterLine = (page: Page) =>
  page.evaluate(() => {
    const letter = document.querySelector('.rd-letter[aria-current="true"]')!;
    const walk = document.createTreeWalker(letter, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const text = node.textContent ?? "";
      if (text.trim().length < 40) continue;
      const at = (offset: number) => {
        const range = document.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + 1);
        const box = range.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      };
      const from = at(text.search(/\S/));
      const to = at(text.search(/\S/) + 24);
      if (Math.abs(from.y - to.y) < 4 && from.y > 0 && from.y < innerHeight) return { from, to };
    }
    throw new Error("the open letter shows no line of its own text");
  });

/**
 * Presses the handle at its middle, runs the pointer through `path` a few steps at a time (fast, as a hand does), and
 * lets go at the path's last point. Returns the longest text selected at any point of the way and after it.
 */
async function drag(page: Page, handle: Locator, path: Path) {
  const box = (await handle.boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height * 0.55 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  let during = "";
  for (const [x, y] of path(at)) {
    await page.mouse.move(x, y, { steps: 3 });
    const now = await selected(page);
    if (now.length > during.length) during = now;
  }
  await page.mouse.up();
  return { during, after: await selected(page) };
}

const ROUTES: [string, "rail" | "list", Path][] = [
  [
    "the list's handle over the list",
    "list",
    ({ x, y }) => [
      [x - 60, y + 40],
      [x - 200, y + 120],
      [x - 120, y + 200],
    ],
  ],
  [
    "the list's handle over the letter",
    "list",
    ({ x, y }) => [
      [x + 80, y - 60],
      [x + 260, y - 160],
      [x + 200, y + 40],
    ],
  ],
  [
    "the list's handle let go left of the window",
    "list",
    ({ x, y }) => [
      [x - 150, y + 60],
      [x - 250, y - 200],
      [-30, y - 100],
    ],
  ],
  [
    "the list's handle let go right of the window",
    "list",
    ({ x, y }) => [
      [x + 150, y + 60],
      [x + 400, y - 200],
      [WINDOW.width + 30, y - 100],
    ],
  ],
  [
    "the sidebar's handle over the list",
    "rail",
    ({ x, y }) => [
      [x + 120, y + 30],
      [x + 300, y - 100],
      [x + 200, y + 120],
    ],
  ],
];

describe.each(ENGINES.map(([name]) => name))("a column's handle dragged in %s", (name) => {
  it.each(ROUTES)(
    "%s sets the width and selects no text",
    async (_, column, path) => {
      const page = await ohbox(name);
      try {
        const handle = handleOf(page, column);
        const before = await leftOf(handle);
        const seen = await drag(page, handle, path);
        expect(seen).toEqual({ during: "", after: "" });
        expect(Math.abs((await leftOf(handle)) - before)).toBeGreaterThan(40);
        expect(await handle.getAttribute("data-dragging")).toBeNull();
      } finally {
        await page.close();
      }
    },
    30_000,
  );

  it("leaves a person's own selection in the letter as it was, and selecting works after it", async () => {
    const page = await ohbox(name);
    try {
      const line = await letterLine(page);
      await page.mouse.move(line.from.x, line.from.y);
      await page.mouse.down();
      await page.mouse.move(line.to.x, line.to.y, { steps: 4 });
      await page.mouse.up();
      const own = await selected(page);
      expect(own.trim().length).toBeGreaterThan(10);

      const seen = await drag(page, handleOf(page, "list"), ({ x, y }) => [
        [x + 80, y - 60],
        [x - 160, y + 120],
      ]);
      expect(seen).toEqual({ during: own, after: own });

      await page.evaluate(() => getSelection()?.removeAllRanges());
      const moved = await letterLine(page);
      await page.mouse.move(moved.from.x, moved.from.y);
      await page.mouse.down();
      await page.mouse.move(moved.to.x, moved.to.y, { steps: 4 });
      await page.mouse.up();
      expect((await selected(page)).trim().length).toBeGreaterThan(10);
    } finally {
      await page.close();
    }
  }, 30_000);

  it("leaves the focus in the list, and gives the theme's width back on a double press after a drag", async () => {
    const page = await ohbox(name);
    try {
      const handle = handleOf(page, "list");
      const theme = await leftOf(handle);
      await page.locator(".fr-list").focus();
      await drag(page, handle, ({ x, y }) => [[x + 160, y]]);
      expect((await leftOf(handle)) - theme).toBeGreaterThan(100);
      expect(await page.evaluate(() => document.activeElement?.className)).toBe("fr-list");
      await handle.dblclick();
      await expect.poll(() => leftOf(handle)).toBeCloseTo(theme, 0);
      expect(await selected(page)).toBe("");
    } finally {
      await page.close();
    }
  }, 30_000);
});
