/**
 * A STREAM'S CARDS USE THE READING COLUMN AS THE READER'S LETTERS DO. The same letters, once open in the Ohbox and once
 * in News or Receipts, at each desktop width and in both faces: a single card stands at a single letter's insets and
 * spans the scroller's whole content box, a conversation's squares and letters stand where the reader's stand, the
 * marker stays on the paper's edge inside the column, and the action panel is centred where the reader centres it.
 * One difference is the stream's own: paper lifts the card the panel holds on a shadow that reaches `--s4`, and at the
 * window's edge, which leaves a gap, the rest of that room stays inside the card's right edge.
 */
import { chromium, type Browser, type Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readerStatesPage } from "../../../packages/app/test/states/reader-states.mjs";

const ORIGIN = "https://stream-width.states.invalid";
const WIDTHS = [1024, 1280, 1440, 1920, 2560] as const;
const FACES = ["paper", "mono"] as const;
let browser: Browser;
let html: string;

beforeAll(async () => {
  html = await readerStatesPage("apps/webapp/test/stream-edge-page.tsx");
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

type Inset = { left: number; right: number };
interface Column {
  paper: Inset | null;
  squares: Inset | null;
  content: Inset;
  foot: Inset | null;
  panel: Inset | null;
  marker: Inset | null;
  ring: number;
  /** What paper keeps inside the right edge for a lifted card's shadow: `--s4` less the window's `--gap`. */
  lift: number;
  overflow: number;
}

async function open(width: number, query: string, region: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(8000);
  await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
  await page.goto(`${ORIGIN}/?layout&${query}`);
  await page.getByRole("region", { name: region, exact: true }).locator("article").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  return page;
}

/** Every box of the reading column, as its distance from the column's own left and right edges. */
function column(page: Page, region: string, paper: string, squares: string): Promise<Column> {
  return page.getByRole("region", { name: region, exact: true }).evaluate(
    (sheet, [paper, squares]) => {
      const edge = sheet.getBoundingClientRect();
      const inset = (node: Element | null | undefined): Inset | null => {
        if (!node) return null;
        const box = node.getBoundingClientRect();
        return { left: box.left - edge.left, right: edge.right - box.right };
      };
      const scroll = sheet.querySelector<HTMLElement>("[data-reading-scroll]")!;
      const style = getComputedStyle(scroll);
      const start = scroll.getBoundingClientRect().left + scroll.clientLeft;
      const foot = sheet.querySelector(":scope > .oh-sheet-foot");
      return {
        paper: inset(sheet.querySelector(paper!)),
        squares: inset(sheet.querySelector(squares!)),
        content: {
          left: start + parseFloat(style.paddingLeft) - edge.left,
          right: edge.right - (start + scroll.clientWidth - parseFloat(style.paddingRight)),
        },
        foot: inset(foot),
        panel: inset(foot?.querySelector('[role="toolbar"]')),
        marker: inset(sheet.querySelector("[data-stream-marker]:not([hidden])")),
        ring: parseFloat(getComputedStyle(sheet).getPropertyValue("--ringw")) || 0,
        lift:
          document.documentElement.dataset.face === "paper"
            ? parseFloat(getComputedStyle(sheet).getPropertyValue("--s4")) -
              parseFloat(getComputedStyle(sheet).getPropertyValue("--gap"))
            : 0,
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    },
    [paper, squares] as const,
  );
}

async function reading(width: number, query: string, region: string, paper: string, squares = "none") {
  const page = await open(width, query, region);
  try {
    return await column(page, region, paper, squares);
  } finally {
    await page.close();
  }
}

const OHBOX = "Open message";
const NEWS = "News stream";
const RECEIPTS = "Receipts stream";
const middle = (box: Inset) => (box.left - box.right) / 2;

function expectInsets(actual: Inset | null, expected: Inset | null, what: string, lift = 0): void {
  expect(actual, what).not.toBeNull();
  expect(expected, `${what}: the reader's`).not.toBeNull();
  expect.soft(actual!.left, `${what}: left inset`).toBeCloseTo(expected!.left, 0);
  expect.soft(actual!.right, `${what}: right inset`).toBeCloseTo(expected!.right + lift, 0);
}

describe.each(FACES)("in %s", (face) => {
  it.each(WIDTHS)(
    "a stream's cards stand where the Ohbox reader's letters stand at %i px",
    async (width) => {
      const look = `face=${face}&scheme=light`;
      const desk = width > 1024;
      const letter = await reading(width, `${look}&ohbox=news-1`, OHBOX, "article");
      const thread = await reading(
        width,
        `${look}&ohbox=news-2`,
        OHBOX,
        "article",
        '.oh-sheet-gutter .oh-readsquares[data-axis="column"]',
      );

      const page = await open(width, `${look}&linked`, NEWS);
      try {
        const news = page.getByRole("region", { name: NEWS, exact: true });
        const single = await column(page, NEWS, '[data-stream-item="news-1"] article', "none");
        const folded = await column(page, NEWS, "[data-folded] > [data-stream-item]", "none");
        expectInsets(single.paper, letter.paper, "an open News card", single.lift);
        expectInsets(folded.paper, letter.paper, "a folded News card", single.lift);
        expectInsets(single.paper, single.content, "an open News card in the scroller's content box");
        expectInsets(single.foot, letter.foot, "the action panel's row");
        expect(single.panel, "the action panel").not.toBeNull();
        expect.soft(middle(single.panel!), "the action panel's centre").toBeCloseTo(middle(letter.panel!), 0);
        expect(single.marker, "the marker").not.toBeNull();
        expect.soft(single.marker!.left, "the marker stays inside the column").toBeGreaterThanOrEqual(0);
        expect.soft(single.marker!.left - single.paper!.left, "the marker on the paper's edge").toBeCloseTo(single.ring, 0);
        expect.soft(single.overflow, "nothing runs past the window").toBeLessThanOrEqual(0);

        await news.locator('[data-stream-item="news-2"]').getByRole("heading").first().click();
        const card = '[data-stream-item="news-2"] .rd-stream-conversation[data-thread]';
        await news.locator(`${card} .oh-readsquares`).waitFor();
        await expect
          .poll(() => news.locator('[data-stream-item="news-2"][data-marked]').count())
          .toBe(1);
        const conversation = await column(page, NEWS, `${card} article`, `${card} .oh-readsquares`);
        expectInsets(conversation.paper, thread.paper, "a conversation's letter in News", conversation.lift);
        if (desk) expectInsets(conversation.squares, thread.squares, "a conversation's squares in News");
        expect.soft(conversation.marker!.left - conversation.paper!.left, "the marker beside the squares").toBeCloseTo(
          conversation.ring,
          0,
        );
      } finally {
        await page.close();
      }

      const receipts = await open(width, `${look}&geometry=receipts`, RECEIPTS);
      try {
        const receipt = await column(receipts, RECEIPTS, '[data-stream-item="news-0"]', "none");
        expectInsets(receipt.paper, letter.paper, "a receipt", receipt.lift);
        expectInsets(receipt.paper, receipt.content, "a receipt in the scroller's content box");
      } finally {
        await receipts.close();
      }
    },
    90_000,
  );
});
