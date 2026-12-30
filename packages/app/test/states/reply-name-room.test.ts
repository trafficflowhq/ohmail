/**
 * The folded reply's name keeps its room in the narrow row the report measured: the change press takes the line
 * below the name rather than the name shrinking to a sliver beside it. A desktop pointer at that width is
 * classified as fold, so the compact touch treatment does not apply.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { chromium } from "../support/browser-page.js";
import { writeStatesPage } from "./write-states.mjs";

const ORIGIN = "http://reply-name-room.invalid";
const NAME = "Full Name";
const LONG = `${"Unbroken ".repeat(12)}Name`;
const ADDRESS = "desk@lichtgrat.example";
/* The width at which the fixture's fold row measures the reported 244 px of content. */
const NARROW = 730;

let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
let html = "";

beforeAll(async () => {
  html = await writeStatesPage();
  browser = await chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
});

function replyUrl(name: string, opened?: { to: string; cc: string; bcc: string }): string {
  const people = { told: { to: [{ name, address: ADDRESS, elsewhere: true }], cc: [] }, opened };
  return `${ORIGIN}/?state=draft&device=desktop&inline=reply&people=${encodeURIComponent(JSON.stringify(people))}`;
}

async function openReply(
  name: string,
  viewport: { width: number; height: number },
  opened?: { to: string; cc: string; bcc: string },
) {
  const page = await browser!.newPage({ viewport });
  try {
    await page.route(`${ORIGIN}/**`, (route) =>
      route.fulfill({ contentType: "text/html; charset=utf-8", body: html }),
    );
    await page.goto(replyUrl(name, opened));
    await page.locator('html[data-ready="1"]').waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    return page;
  } catch (error) {
    await page.close();
    throw error;
  }
}

it("draws the whole folded name in the narrow row the report measured", async () => {
  const page = await openReply(NAME, { width: NARROW, height: 480 });
  try {
    const name = page.locator(".oh-recipients-asked-name").first();
    await name.waitFor();
    await name.scrollIntoViewIfNeeded();
    const drawn = await name.evaluate((el) => {
      const row = el.closest(".oh-recipients-line") as HTMLElement;
      const label = row.querySelector(".oh-recipients-label") as HTMLElement;
      const box = el.getBoundingClientRect();
      const labelBox = label.getBoundingClientRect();
      return {
        text: el.textContent,
        cut: el.scrollWidth - el.clientWidth,
        rowWidth: row.clientWidth,
        beside: box.left >= labelBox.right - 1,
        below: box.top >= labelBox.bottom - 1,
        inside: box.left >= 0 && box.right <= window.innerWidth && box.width > 0,
      };
    });
    expect(drawn.text).toBe(NAME);
    expect(drawn.rowWidth, "the narrow row the report measured").toBeGreaterThanOrEqual(230);
    expect(drawn.rowWidth).toBeLessThanOrEqual(260);
    expect(drawn.cut, "the name is drawn whole, not clipped").toBe(0);
    expect(drawn.beside || drawn.below, "the name stands beside or below the label").toBe(true);
    expect(drawn.inside, "the name stays inside the window").toBe(true);
  } finally {
    await page.close();
  }
}, 60_000);

it("keeps the change press operable and a long name bounded", async () => {
  const page = await openReply(LONG, { width: NARROW, height: 480 });
  try {
    const line = page.locator('.oh-recipients-line[data-line="folded"]');
    await line.waitFor();
    await line.scrollIntoViewIfNeeded();
    const laid = await line.evaluate((row) => {
      const press = row.querySelector<HTMLElement>(".oh-recipients-change button")!;
      const pressBox = press.getBoundingClientRect();
      const name = row.querySelector<HTMLElement>(".oh-recipients-asked-name")!;
      const nameBox = name.getBoundingClientRect();
      const sheet = (row.closest(".oh-sheet") as HTMLElement | null)?.getBoundingClientRect();
      return {
        overflow: row.scrollWidth - row.clientWidth,
        pressInside:
          pressBox.left >= 0 &&
          pressBox.right <= window.innerWidth &&
          pressBox.width > 0 &&
          (sheet === undefined || (pressBox.left >= sheet.left - 1 && pressBox.right <= sheet.right + 1)),
        apart: pressBox.left >= nameBox.right - 1 || pressBox.top >= nameBox.bottom - 1,
        pressLabel: press.textContent ?? "",
      };
    });
    expect(laid.overflow, "the row does not overflow sideways").toBe(0);
    expect(laid.pressInside, "the press stays within the composer").toBe(true);
    expect(laid.apart, "the press does not overlap the name").toBe(true);
    expect(laid.pressLabel).toContain("Change recipients");
    await page.getByRole("button", { name: "Change recipients" }).click();
    /* The press opens the people as editable lines: the same person stands in the To line once opened. */
    const opened = await openReply(
      NAME,
      { width: NARROW, height: 480 },
      {
        to: `"${NAME}" <${ADDRESS}>, `,
        cc: "",
        bcc: "",
      },
    );
    try {
      const to = opened.locator('.oh-recipients-line[data-line="people"]').first();
      await to.waitFor();
      expect(await to.textContent()).toContain(ADDRESS);
    } finally {
      await opened.close();
    }
  } finally {
    await page.close();
  }
}, 60_000);

it("keeps the short name and the change press on one row at a wide width", async () => {
  const page = await openReply(NAME, { width: 1440, height: 900 });
  try {
    const line = page.locator('.oh-recipients-line[data-line="folded"]');
    await line.waitFor();
    const shared = await line.evaluate((row) => {
      const name = row.querySelector<HTMLElement>(".oh-recipients-asked-name")!;
      const nameBox = name.getBoundingClientRect();
      const pressBox = row
        .querySelector<HTMLElement>(".oh-recipients-change button")!
        .getBoundingClientRect();
      return {
        sameRow: nameBox.bottom > pressBox.top && pressBox.bottom > nameBox.top,
        cut: name.scrollWidth - name.clientWidth,
      };
    });
    expect(shared.sameRow, "the name and the press share the row").toBe(true);
    expect(shared.cut, "the name is drawn whole").toBe(0);
  } finally {
    await page.close();
  }
}, 60_000);
