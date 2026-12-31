/**
 * The ordinary folded reply's name — one person told at their own address, no distinct Reply-To — keeps its room
 * in the narrow row the report measured: the name asks for the room its words take and the change press wraps
 * below it, rather than the name shrinking to a sliver beside the press. A desktop pointer at that width is not
 * touch or phone, so the compact treatment does not apply.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { chromium } from "../support/browser-page.js";
import { writeStatesPage } from "./write-states.mjs";

const ORIGIN = "http://ordinary-reply-name.invalid";
const NAME = "Full Name";
const LONG = `${"Unbroken ".repeat(12)}Name`;
const ADDRESS = "desk@lichtgrat.example";
/* The width at which the fixture's fold row measures the reported ~244 px of content, as in the sister case. */
const NARROW = 730;
const PLAIN = '.oh-recipients-line[data-line="folded"] .oh-recipients-names:not([data-asked])';

let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
let html = "";

beforeAll(async () => {
  html = await writeStatesPage();
  browser = await chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
});

function replyUrl(name: string): string {
  /* No `elsewhere`: the name stands in the folded line as the plain names span, not among the asked ones. */
  const people = { told: { to: [{ name, address: ADDRESS }], cc: [] } };
  return `${ORIGIN}/?state=draft&device=desktop&inline=reply&people=${encodeURIComponent(JSON.stringify(people))}`;
}

async function openReply(name: string, viewport: { width: number; height: number }) {
  const page = await browser!.newPage({ viewport });
  try {
    await page.route(`${ORIGIN}/**`, (route) =>
      route.fulfill({ contentType: "text/html; charset=utf-8", body: html }),
    );
    await page.goto(replyUrl(name));
    await page.locator('html[data-ready="1"]').waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    return page;
  } catch (error) {
    await page.close();
    throw error;
  }
}

it("draws the whole plain folded name in the narrow row", async () => {
  const page = await openReply(NAME, { width: NARROW, height: 480 });
  try {
    const name = page.locator(PLAIN);
    await name.waitFor();
    await name.scrollIntoViewIfNeeded();
    const drawn = await name.evaluate((el) => {
      const row = el.closest(".oh-recipients-line") as HTMLElement;
      return {
        text: el.textContent ?? "",
        cut: el.scrollWidth - el.clientWidth,
        rowWidth: row.clientWidth,
        inside: el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= window.innerWidth,
      };
    });
    expect(drawn.text, "the whole name stands in the DOM").toContain(NAME);
    expect(drawn.rowWidth, "the narrow row the report measured").toBeGreaterThanOrEqual(230);
    expect(drawn.rowWidth).toBeLessThanOrEqual(260);
    expect(drawn.cut, "the name is drawn whole, not clipped").toBe(0);
    expect(drawn.inside, "the name stays inside the window").toBe(true);
  } finally {
    await page.close();
  }
}, 60_000);

it("keeps the change press operable and a long unbroken name bounded", async () => {
  const page = await openReply(LONG, { width: NARROW, height: 480 });
  try {
    const line = page.locator('.oh-recipients-line[data-line="folded"]');
    await line.waitFor();
    await line.scrollIntoViewIfNeeded();
    const laid = await line.evaluate((row) => {
      const press = row.querySelector<HTMLElement>(".oh-recipients-change button")!;
      const pressBox = press.getBoundingClientRect();
      const name = row.querySelector<HTMLElement>(".oh-recipients-names")!;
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
    expect(laid.overflow, "the row does not widen sideways").toBe(0);
    expect(laid.pressInside, "the press stays within the composer").toBe(true);
    expect(laid.apart, "the press does not overlap the name").toBe(true);
    expect(laid.pressLabel).toContain("Change recipients");
    /* The press answers the pointer where it stands: the click reaches it without a covering element. */
    await page.getByRole("button", { name: "Change recipients" }).click();
  } finally {
    await page.close();
  }
}, 60_000);

it("keeps the short name and the change press on one row at a wide width", async () => {
  const page = await openReply(NAME, { width: 1440, height: 960 });
  try {
    const line = page.locator('.oh-recipients-line[data-line="folded"]');
    await line.waitFor();
    const shared = await line.evaluate((row) => {
      const name = row.querySelector<HTMLElement>(".oh-recipients-names")!;
      const nameBox = name.getBoundingClientRect();
      const pressBox = row
        .querySelector<HTMLElement>(".oh-recipients-change button")!
        .getBoundingClientRect();
      return {
        sameRow: nameBox.bottom > pressBox.top && pressBox.bottom > nameBox.top,
        cut: name.scrollWidth - name.clientWidth,
        basis: getComputedStyle(name).flexBasis,
      };
    });
    expect(shared.sameRow, "the name and the press share the row").toBe(true);
    expect(shared.cut, "the name is drawn whole").toBe(0);
    expect(shared.basis, "the desktop name asks its natural width").toBe("auto");
  } finally {
    await page.close();
  }
}, 60_000);

it("keeps the compact touch row untouched", async () => {
  const page = await openReply(NAME, { width: NARROW, height: 480 });
  try {
    await page.evaluate(() => document.documentElement.setAttribute("data-device", "phone"));
    const basis = await page.locator(PLAIN).evaluate((el) => getComputedStyle(el).flexBasis);
    expect(basis, "the phone row keeps its zero basis").toBe("0px");
  } finally {
    await page.close();
  }
}, 60_000);
