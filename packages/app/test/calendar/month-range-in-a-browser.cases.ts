import { chromium, webkit, expect as browserExpect, type Locator, type Page } from "@playwright/test";
import { expect, it } from "vitest";
import { openCalRestPage } from "../states/calrest-page-open.js";

const browsers = process.env.TF_CALENDAR_WEBKIT === "1" ? [chromium, webkit] : [chromium];

function watchRange(month: Locator) {
  return month.evaluateHandle((element) => {
    const offsets = [element.scrollTop];
    const record = () => {
      if (element.scrollTop !== offsets.at(-1)) offsets.push(element.scrollTop);
    };
    element.addEventListener("scroll", record);
    return {
      finish() {
        element.removeEventListener("scroll", record);
        record();
        return offsets;
      },
    };
  });
}

type RunWeek = {
  at: number;
  days: number;
  day: string;
  top: number;
  bottom: number;
  height: number;
};
type RunWeeks = { top: number; bottom: number; rows: RunWeek[] };

function readRunWeeks(region: Locator): Promise<RunWeeks> {
  return region.evaluate((element) => {
    const view = element.getBoundingClientRect();
    return {
      top: view.top,
      bottom: view.bottom,
      rows: [...element.querySelectorAll<HTMLElement>(".oh-mo-week")].map((row) => {
        const box = row.getBoundingClientRect();
        const cell = row.querySelector<HTMLElement>("[data-cal-drop-day]");
        return {
          at: Number(getComputedStyle(row).getPropertyValue("--oh-mo-at")),
          days: row.querySelectorAll("[data-cal-drop-day]").length,
          day: cell?.dataset.calDropDay ?? "",
          top: box.top,
          bottom: box.bottom,
          height: box.height,
        };
      }),
    };
  });
}

/** Two identical reads in a row mean the run has finished settling. */
async function settledRunWeeks(region: Locator): Promise<RunWeeks> {
  let last = "";
  let weeks: RunWeeks = { top: 0, bottom: 0, rows: [] };
  const read = async () => {
    const now = await readRunWeeks(region);
    const stamp = JSON.stringify(now);
    const same = stamp === last && now.rows.length > 0;
    last = stamp;
    weeks = now;
    return same ? stamp : null;
  };
  await expect.poll(read, { timeout: 5000 }).not.toBeNull();
  return weeks;
}

function weeksStayWhole(weeks: RunWeeks, label: string) {
  expect(weeks.rows.length, label).toBeGreaterThan(0);
  for (const row of weeks.rows) expect(row.days, label).toBe(7);
  for (let i = 1; i < weeks.rows.length; i += 1) {
    const before = weeks.rows[i - 1]!;
    const row = weeks.rows[i]!;
    expect(row.at, label).toBe(before.at + 1);
    expect((Date.parse(row.day) - Date.parse(before.day)) / 86_400_000, label).toBe(7);
    expect(Math.abs(row.top - before.bottom), label).toBeLessThanOrEqual(1);
  }
  const seen = weeks.rows.filter((row) => row.bottom > weeks.top && row.top < weeks.bottom);
  expect(seen.length, label).toBeGreaterThan(0);
  expect(seen[0]!.top, label).toBeLessThanOrEqual(weeks.top + 1);
  expect(seen.at(-1)!.bottom, label).toBeGreaterThanOrEqual(weeks.bottom - 1);
  expect(weeks.rows.length, label).toBeLessThanOrEqual(seen.length + 6);
  expect(seen[0]!.at - weeks.rows[0]!.at, label).toBeGreaterThanOrEqual(2);
  expect(weeks.rows.at(-1)!.at - seen.at(-1)!.at, label).toBeGreaterThanOrEqual(2);
}

/** Writes an appointment through the Month's own New event panel: a title, a day in the picker, and Add. */
async function addAppointment(
  page: Page,
  title: string,
  cell: RegExp,
  step?: "Previous month" | "Next month",
) {
  await page.getByRole("button", { name: "New event", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "New event" });
  await editor.getByRole("textbox", { name: "New event" }).fill(title);
  await editor.getByRole("button", { name: "Event date" }).click();
  const picker = page.getByRole("dialog", { name: "Event date" });
  if (step) await picker.getByRole("button", { name: step }).click();
  await picker.getByRole("gridcell", { name: cell }).click();
  await browserExpect(picker).toHaveCount(0);
  await editor.getByRole("button", { name: "Add", exact: true }).click();
}

/** Writes an all-day appointment through the same panel: the title, the All day switch, its days in the pickers. */
async function addAllDayAppointment(page: Page, title: string, cell: RegExp, end?: RegExp) {
  await page.getByRole("button", { name: "New event", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "New event" });
  await editor.getByRole("textbox", { name: "New event" }).fill(title);
  await editor.getByRole("switch", { name: "All day" }).click();
  await editor.getByRole("button", { name: "Event date" }).click();
  const picker = page.getByRole("dialog", { name: "Event date" });
  await picker.getByRole("gridcell", { name: cell }).click();
  await browserExpect(picker).toHaveCount(0);
  if (end) {
    await editor.getByRole("button", { name: "End date" }).click();
    const until = page.getByRole("dialog", { name: "End date" });
    await until.getByRole("gridcell", { name: end }).click();
    await browserExpect(until).toHaveCount(0);
  }
  await editor.getByRole("button", { name: "Add", exact: true }).click();
}

/** Scrolls the Month run until the week that starts on `day` stands in the DOM, and hands back its row. */
async function weekRowFor(month: Locator, day: string): Promise<Locator> {
  for (let step = 0; step < 8; step += 1) {
    const weeks = await settledRunWeeks(month);
    const at = weeks.rows.findIndex((row) => row.day === day);
    if (at >= 0) return month.locator(".oh-mo-week").nth(at);
    const first = weeks.rows[0]!;
    const last = weeks.rows.at(-1)!;
    const delta = Date.parse(day) > Date.parse(last.day) ? first.height : -first.height;
    await month.evaluate((element, amount) => {
      element.scrollTop += amount;
    }, delta);
  }
  throw new Error(`The Month never drew the week of ${day}`);
}

/** The name the browser gives a button: what it says to the ear. */
async function saidOf(button: Locator): Promise<string> {
  return (await button.getAttribute("aria-label")) ?? (await button.innerText()).replace(/\s+/gu, " ").trim();
}

export function calendarMonthRangeCases() {
  it.each(browsers.map((browser) => ({ name: browser.name(), browser })))(
    "keeps the visible Month still through a click, a drag and New event in $name",
    async ({ browser: engine }) => {
      const browser = await engine.launch();
      try {
        const page = await browser.newPage({ viewport: { width: 960, height: 560 } });
        const month = page.getByRole("region", { name: "Month", exact: true });
        const create = page.getByRole("button", { name: "New event", exact: true });
        const draft = page.getByRole("textbox", { name: "New event", exact: true });
        await openCalRestPage(page, "screen=month&viewport&day=2026-11-29&state=all");
        await browserExpect(month).toBeVisible();

        const { x, y, width, height } = (await month.boundingBox())!;
        if (engine === chromium) {
          // The Month can stop partway through a week. A native snap would send this small wheel
          // gesture back to the same row even in Chromium, where it does not start a second scroll.
          const offset = await month.evaluate((element) => element.scrollTop);
          await page.mouse.move(x + width / 2, y + height / 2);
          await page.mouse.wheel(0, 12);
          await page.waitForTimeout(350);
          expect(await month.evaluate((element) => element.scrollTop)).toBe(offset + 12);
        }
        const start = { x: x + width * 0.4, y: y + height * 0.61 };
        const gestures = [
          () => create.click(),
          () => page.mouse.click(start.x, start.y),
          async () => {
            await page.mouse.move(start.x, start.y);
            await page.mouse.down();
            await page.mouse.move(start.x + width * 0.2, start.y + height * 0.12, { steps: 6 });
            await page.mouse.up();
          },
          () => page.keyboard.press("c"),
        ];
        for (const gesture of gestures) {
          const range = await watchRange(month);
          await gesture();
          await browserExpect(draft).toBeVisible();
          await page.keyboard.press("Escape");
          await browserExpect(draft).toHaveCount(0);
          // Give the browser a chance to re-snap and dispatch any resulting scroll events.
          await page.waitForTimeout(350);
          const offsets = await range.evaluate((trace) => trace.finish());
          await range.dispose();
          expect(offsets.length, `Month offsets during one gesture: ${offsets.slice(0, 6).join(", ")}`).toBe(
            1,
          );
        }
      } finally {
        await browser.close();
      }
    },
  );

  it("Month prepares the visible weeks and two or three on either side", async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 960, height: 560 } });
      const month = page.getByRole("region", { name: "Month", exact: true });
      const draft = page.getByRole("textbox", { name: "New event", exact: true });
      await openCalRestPage(page, "screen=month&viewport&day=2026-11-29&state=all");
      await browserExpect(month).toBeVisible();

      const opened = await settledRunWeeks(month);
      expect(await month.locator("[data-record]").count()).toBeGreaterThan(0);
      weeksStayWhole(opened, "as the month opens");

      const step = opened.rows[0]!.height * 3;
      for (const amount of [3, 3, -8]) {
        await month.evaluate((element, delta) => {
          element.scrollTop += delta;
        }, amount * step);
        weeksStayWhole(await settledRunWeeks(month), `after ${amount} weeks of scrolling`);
      }

      // A drag that ends in the last visible week still opens the draft.
      const shown = await settledRunWeeks(month);
      const area = (await month.boundingBox())!;
      let last = -1;
      for (let i = shown.rows.length - 1; i >= 0; i -= 1) {
        const row = shown.rows[i]!;
        if (row.top < shown.bottom && row.bottom > shown.top) {
          last = i;
          break;
        }
      }
      expect(last, "a week in view").toBeGreaterThanOrEqual(0);
      const edge = shown.rows[last]!;
      const inside = shown.rows[last - 1] ?? edge;
      const bareCell = (row: { top: number; bottom: number }) =>
        page.evaluate(
          (search) => {
            for (let y = search.y0; y <= search.y1; y += 4) {
              for (let x = search.x0; x <= search.x1; x += 20) {
                const hit = document.elementFromPoint(x, y);
                if (hit instanceof HTMLElement && hit.classList.contains("oh-mo-cell")) return { x, y };
              }
            }
            return null;
          },
          {
            x0: area.x + 8,
            x1: area.x + area.width - 8,
            y0: Math.max(row.top, area.y) + 2,
            y1: Math.min(row.bottom, area.y + area.height) - 2,
          },
        );
      const start = await bareCell(inside);
      const end = await bareCell(edge);
      expect(start, "a bare day cell in the week before the last").not.toBeNull();
      expect(end, "a bare day cell in the last visible week").not.toBeNull();
      await page.mouse.move(start!.x, start!.y);
      await page.mouse.down();
      await page.mouse.move(end!.x, end!.y, { steps: 6 });
      await page.mouse.up();
      await browserExpect(draft).toBeVisible();
      await page.keyboard.press("Escape");
      await browserExpect(draft).toHaveCount(0);

      // A distant day prepares its own weeks, and Back finds the first ones again.
      await openCalRestPage(page, "screen=month&viewport&day=2027-02-14&state=all");
      await expect
        .poll(async () => (await readRunWeeks(month)).rows.some((row) => row.day.startsWith("2027-02")), {
          timeout: 5000,
        })
        .toBe(true);
      weeksStayWhole(await settledRunWeeks(month), "at the distant day");
      await page.goBack();
      await expect
        .poll(async () => (await readRunWeeks(month)).rows.some((row) => row.day.startsWith("2026-11")), {
          timeout: 5000,
        })
        .toBe(true);
      weeksStayWhole(await settledRunWeeks(month), "after Back");

      // A short window keeps the same rule with fewer weeks in view.
      await page.setViewportSize({ width: 960, height: 300 });
      weeksStayWhole(await settledRunWeeks(month), "in a short window");
    } finally {
      await browser.close();
    }
  });

  it("two Month appointments with the same title and time say different dates", async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const month = page.getByRole("region", { name: "Month", exact: true });
      await openCalRestPage(page, "screen=month&viewport&record-times&day=2026-11-12&state=all");
      await browserExpect(month).toBeVisible();
      await addAppointment(page, "Market stall", /Wednesday,? 11 November/);
      await addAppointment(page, "Market stall", /Wednesday,? 25 November/);
      // Each appointment is read in the week that draws it, before the run scrolls on.
      const earlyRow = await weekRowFor(month, "2026-11-09");
      const early = earlyRow.getByRole("button", { name: /Market stall/ });
      await browserExpect(early).toHaveCount(1);
      const names = [await saidOf(early)];
      const drawn = [await early.innerText()];
      const lateRow = await weekRowFor(month, "2026-11-23");
      const late = lateRow.getByRole("button", { name: /Market stall/ });
      await browserExpect(late).toHaveCount(1);
      names.push(await saidOf(late));
      drawn.push(await late.innerText());
      expect(names[0], "the first appointment says its own day").toContain("Wednesday 11 November");
      expect(names[1], "the second says the other").toContain("Wednesday 25 November");
      const times = names.map((name) => /^(\d{2}:\d{2})/.exec(name)?.[1]);
      expect(times[0], `both names start with their time: ${names.join(" | ")}`).not.toBeUndefined();
      expect(times[0]).toBe(times[1]);
      // The drawing stays the chip's own: its time and its title, and no date added to the cells.
      for (let i = 0; i < 2; i += 1) {
        expect(drawn[i]).toContain(times[i]!);
        expect(drawn[i]).toContain("Market stall");
        expect(drawn[i]).not.toContain("November");
      }
    } finally {
      await browser.close();
    }
  }, 60_000);

  it("a Month appointment in the neighbouring month says its own month", async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const month = page.getByRole("region", { name: "Month", exact: true });
      await openCalRestPage(page, "screen=month&viewport&record-times&day=2026-11-12&state=all");
      await browserExpect(month).toBeVisible();
      // The Month drawn is November; this appointment stands on October's last Thursday, in its lead row.
      await addAppointment(page, "Market stall", /Thursday,? 29 October/, "Previous month");
      const dentist = month.getByRole("button", { name: /Dentist/ });
      await browserExpect(dentist).toHaveCount(1);
      expect(await saidOf(dentist)).toContain("Thursday 12 November");
      const row = await weekRowFor(month, "2026-10-26");
      const stall = row.getByRole("button", { name: /Market stall/ });
      await browserExpect(stall).toHaveCount(1);
      expect(await saidOf(stall)).toContain("Thursday 29 October");
    } finally {
      await browser.close();
    }
  }, 60_000);

  it("a cancelled Month appointment still says cancelled", async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const month = page.getByRole("region", { name: "Month", exact: true });
      await openCalRestPage(page, "screen=month&viewport&record-times&day=2026-11-17&state=all");
      await browserExpect(month).toBeVisible();
      const cancelled = month.getByRole("button", { name: /Catalogue weekly/ });
      await browserExpect(cancelled).toHaveCount(1);
      const name = await saidOf(cancelled);
      expect(name, "the day comes with the time and the title").toContain("Tuesday 17 November");
      expect(name).toContain("14:00");
      expect(name).toContain("Catalogue weekly");
      expect(name).toContain("cancelled");
      // The strike is drawn; the word belongs to the ear alone.
      expect(await cancelled.innerText()).not.toContain("cancelled");
    } finally {
      await browser.close();
    }
  }, 30_000);

  it("the spoken date changes when the same weekday is reached by scrolling the Month", async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const month = page.getByRole("region", { name: "Month", exact: true });
      await openCalRestPage(page, "screen=month&viewport&record-times&day=2026-11-12&state=all");
      await browserExpect(month).toBeVisible();
      const dentist = month.getByRole("button", { name: /Dentist/ });
      await browserExpect(dentist).toHaveCount(1);
      const first = await saidOf(dentist);
      expect(first).toContain("Thursday 12 November");
      // One week on, the same column is another Thursday.
      const row = await weekRowFor(month, "2026-11-16");
      const later = row.getByRole("button", { name: /Catalogue shoot, day 2/ });
      await browserExpect(later).toHaveCount(1);
      const second = await saidOf(later);
      expect(second).toContain("Thursday 19 November");
      expect(second).not.toBe(first);
    } finally {
      await browser.close();
    }
  }, 60_000);

  it("two all-day Month appointments with the same title say different dates", async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const month = page.getByRole("region", { name: "Month", exact: true });
      await openCalRestPage(page, "screen=month&viewport&record-times&day=2026-11-12&state=all");
      await browserExpect(month).toBeVisible();
      await addAllDayAppointment(page, "Market stall", /Wednesday,? 11 November/);
      await addAllDayAppointment(page, "Market stall", /Wednesday,? 25 November/);
      // Each appointment is read in the week that draws it, before the run scrolls on.
      const earlyRow = await weekRowFor(month, "2026-11-09");
      const early = earlyRow.getByRole("button", { name: /Market stall/ });
      await browserExpect(early).toHaveCount(1);
      const names = [await saidOf(early)];
      const lateRow = await weekRowFor(month, "2026-11-23");
      const late = lateRow.getByRole("button", { name: /Market stall/ });
      await browserExpect(late).toHaveCount(1);
      names.push(await saidOf(late));
      expect(names[0], "the first appointment says its own day").toContain("Wednesday 11 November");
      expect(names[1], "the second says the other").toContain("Wednesday 25 November");
      expect(names[0], "the two names differ").not.toBe(names[1]);
      // The drawing stays the chip's own: its title, and no date added to the cells.
      for (const chip of [early, late]) {
        const drawn = await chip.innerText();
        expect(drawn).toContain("Market stall");
        expect(drawn).not.toContain("November");
      }
    } finally {
      await browser.close();
    }
  }, 60_000);

  it("a Month appointment over three days says its first and its last day in every week it is drawn in", async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const month = page.getByRole("region", { name: "Month", exact: true });
      await openCalRestPage(page, "screen=month&viewport&record-times&day=2026-11-12&state=all");
      await browserExpect(month).toBeVisible();
      // Saturday to Monday: three days that no single week holds whole.
      await addAllDayAppointment(page, "Market stall", /Saturday,? 28 November/, /Monday,? 30 November/);
      const names: string[] = [];
      for (const start of ["2026-11-23", "2026-11-30"]) {
        const row = await weekRowFor(month, start);
        const chip = row.getByRole("button", { name: /Market stall/ });
        await browserExpect(chip).toHaveCount(1);
        names.push(await saidOf(chip));
      }
      for (const name of names) {
        expect(name, "the appointment's own first day").toContain("Saturday 28 November");
        expect(name, "the appointment's own last day").toContain("Monday 30 November");
      }
    } finally {
      await browser.close();
    }
  }, 60_000);
}
