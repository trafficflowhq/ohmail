import { chromium, type Browser, type Page } from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import { openCalRestPage } from "../states/calrest-page-open.js";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
});

/** Stands the hours at the day's start, so the later events lie below and the signs stand. */
async function hoursAtDayStart(page: Page): Promise<void> {
  await page.locator(".oh-tg").waitFor();
  await page.locator(".oh-tg-scroll").evaluate((el) => {
    el.scrollTop = 0;
  });
}

/** For every visible button of the open event's bar: its middle must hit the button, and its words stay whole. */
function barFaults(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const name = (el: Element | null): string => {
      if (el === null) return "nothing";
      const label = el.closest("button")?.getAttribute("aria-label");
      return label ? `${el.getAttribute("class")} (${label})` : `${el.getAttribute("class")}`;
    };
    const bar = document.querySelector(".cal-event-panel [role=toolbar]");
    if (bar === null) return ["the bar is not drawn"];
    const faults: string[] = [];
    if (bar.scrollWidth > bar.clientWidth + 1) faults.push("the bar is wider than its place");
    for (const button of bar.querySelectorAll<HTMLElement>("button")) {
      if (button.offsetParent === null) continue;
      const word = button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "button";
      if (button.scrollWidth > button.clientWidth + 1) faults.push(`${word}: its words are cut`);
      const box = button.getBoundingClientRect();
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      if (top !== button && !button.contains(top)) faults.push(`${word} lies under ${name(top)}`);
    }
    return faults;
  });
}

it("keeps every button of the open event's bar clear of the grid at 720 by 480", async () => {
  const page = await browser.newPage({ viewport: { width: 720, height: 480 } });
  try {
    await openCalRestPage(page, "screen=week&viewport&day=2026-11-17&open=ev-studio-monday");
    await page.locator(".cal-event-panel [role=toolbar]").waitFor();
    await hoursAtDayStart(page);
    const signs = page.locator('.oh-tg-edge[data-side="below"] button.oh-oos');
    // The last day's sign stands for the whole set, drawn in one pass.
    await page.locator('.oh-tg-edge[data-side="below"] button.oh-oos[aria-label*="Friday"]').waitFor();
    // The events further down stand on more than one day.
    expect(await signs.count()).toBeGreaterThanOrEqual(2);
    expect(await barFaults(page)).toEqual([]);
  } finally {
    await page.close();
  }
});

it("keeps every button of the open event's bar clear of the grid at 1440 by 900", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await openCalRestPage(page, "screen=week&viewport&day=2026-11-17&open=ev-studio-monday");
    await page.locator(".cal-event-panel [role=toolbar]").waitFor();
    await hoursAtDayStart(page);
    const signs = page.locator('.oh-tg-edge[data-side="below"] button.oh-oos');
    await page.locator('.oh-tg-edge[data-side="below"] button.oh-oos[aria-label*="Friday"]').waitFor();
    expect(await signs.count()).toBeGreaterThanOrEqual(2);
    expect(await barFaults(page)).toEqual([]);
  } finally {
    await page.close();
  }
});

it("leaves the grid's signs working while no event is open", async () => {
  const page = await browser.newPage({ viewport: { width: 720, height: 480 } });
  try {
    // The week of today: its own day draws the now line beside the sign.
    await openCalRestPage(page, "screen=week&viewport&day=2026-11-10");
    await hoursAtDayStart(page);
    const sign = page.locator('.oh-tg-edge[data-side="below"] button.oh-oos').first();
    await sign.waitFor();
    const scroll = page.locator(".oh-tg-scroll");
    const before = await scroll.evaluate((el) => el.scrollTop);
    await sign.click();
    // The press brings the nearest event below into view: the hours move.
    await expect.poll(async () => await scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(before);
    // The heads, the lane of whole days and the now line stand where they stood.
    const clear = await page.evaluate(() => {
      const at = (el: Element | null) => {
        if (el === null) return false;
        const box = el.getBoundingClientRect();
        const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return el === top || el.contains(top);
      };
      return {
        head: at(document.querySelector(".oh-tg-day")),
        allDay: at(document.querySelector(".oh-allday")),
        now: document.querySelector(".oh-now") !== null,
      };
    });
    expect(clear).toEqual({ head: true, allDay: true, now: true });
  } finally {
    await page.close();
  }
});
