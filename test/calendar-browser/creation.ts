import { expect, type Page } from "@playwright/test";
import { addDays } from "@ohmail/app-logic/calendar";
import type { Bench } from "../journeys/bench/seam.js";
import {
  browserPerson,
  box,
  failureMessage,
  cellPoint,
  grid,
  hold,
  newEditor,
  pageRoute,
  reachDay,
  timePoint,
  workingWeek,
  type CalendarBrowser,
  type View,
} from "./gestures.js";

const views: Record<View, string> = {
  day: ".cd-day",
  week: ".cw-week",
  month: ".cal-mo",
  year: ".cal-yr",
  agenda: ".cal-ag",
  find: ".cal-sr",
};

async function visibleRange(page: Page) {
  return page.locator(".cal-body-view").evaluate((body) => {
    const grid = body.querySelector(".oh-mo-weeks[data-run], [data-today-scroll]");
    const rect = grid?.getBoundingClientRect();
    const days = [...body.querySelectorAll<HTMLElement>("[data-cal-drop-day]")].flatMap((cell) => {
      const b = cell.getBoundingClientRect();
      return !rect || (b.bottom > rect.top + 4 && b.top < rect.bottom - 4) ? [cell.dataset.calDropDay!] : [];
    });
    const viewport = body.getBoundingClientRect();
    const months = [...body.querySelectorAll<HTMLElement>(".cal-yr-month")].flatMap((section) => {
      const bounds = section.getBoundingClientRect();
      return bounds.bottom > viewport.top && bounds.top < viewport.bottom ? [section.dataset.month!] : [];
    });
    return {
      days: body.querySelector(".cal-mo-pick")
        ? [...body.querySelectorAll(".cal-mo-pick .oh-mini-day")].map((cell) =>
            cell.getAttribute("aria-label"),
          )
        : [...new Set(days)],
      months,
      agendaStart: body.querySelector(".cal-ag .cal-ag-day")?.getAttribute("aria-label") ?? null,
      monthTop: grid?.matches(".oh-mo-weeks") ? grid.scrollTop : null,
    };
  });
}

function calendarHome(view: View, day: string, phone: boolean) {
  const query = view === "find" ? "?q=Event" : view === "week" && !phone ? "?panel=agenda" : "";
  return `#/cal/${view}/${day}${query}`;
}

export async function checkPhoneDayDraftHours(bench: Bench) {
  const { page, go } = await browserPerson(bench, true);
  const day = "2026-12-31";
  const home = calendarHome("day", day, true);
  try {
    await go(home);
    const hours = page.getByRole("region", { name: "The day's hours", exact: true });
    const column = hours.getByRole("group", { name: /31 December/ });
    const scroller = page.locator("[data-today-scroll]");
    const offset = () => scroller.evaluate((element) => element.scrollTop);
    const hourHeight = async () => (await box(column)).height / 24;
    const firstHour = async () => (await offset()) / (await hourHeight());
    await expect(column).toBeVisible();
    const initial = await offset();
    await scroller.evaluate((element) => {
      element.scrollTop += 140;
    });
    await expect.poll(offset).toBe(initial + 140);
    const before = await firstHour();
    const rowHeight = await hourHeight();

    await page.getByRole("button", { name: "New event", exact: true }).click();
    const editor = newEditor(page);
    await expect(editor).toBeVisible();
    await page.setViewportSize({ width: 390, height: 796 });
    await expect.poll(hourHeight).not.toBe(rowHeight);
    await expect.poll(firstHour).toBeCloseTo(before, 1);
    await editor.getByRole("textbox", { name: "New event" }).fill("End of year review");
    await editor.getByRole("button", { name: "Add", exact: true }).click();
    await expect(editor).toHaveCount(0);
    await expect.poll(() => pageRoute(page)).toBe(home);
    await expect.poll(firstHour).toBeCloseTo(before, 1);
  } finally {
    await page.close();
  }
}

export async function checkMonthViewSwitch(bench: Bench) {
  const { page, go, fixture } = await browserPerson(bench, false);
  const cases = [
    {
      day: fixture.date,
      month: new Date(fixture.date).toLocaleDateString("en-US", {
        month: "long",
        year: "numeric",
        timeZone: "UTC",
      }),
    },
    { day: "2030-08-14", month: "August 2030" },
  ];
  const sizes = [
    { width: 1440, height: 900 },
    { width: 1100, height: 700 },
    { width: 960, height: 560 },
  ];
  try {
    for (const size of sizes) {
      await page.setViewportSize(size);
      for (const target of cases) {
        for (const source of ["day", "week", "year"] as const) {
          await go(`#/cal/${source}/${target.day}`);
          const current = { day: "Day", week: "Week", year: "Year" }[source];
          const view = page.getByRole("button", { name: current, exact: true });
          await expect(view).toBeVisible();
          if ((await view.getAttribute("aria-haspopup")) === "menu") {
            await view.click();
            await page.getByRole("menuitemradio", { name: "Month", exact: true }).click();
          } else {
            await page.getByRole("button", { name: "Month", exact: true }).click();
          }
          await expect.poll(() => pageRoute(page)).toBe(`#/cal/month/${target.day}`);
          await expect(page.locator("h1.oh-calhead-title")).toContainText(target.month);
          const month = page.locator(".oh-mo-weeks[data-run]");
          const visibleDays = () =>
            month.evaluate((element) => {
              const viewport = element.getBoundingClientRect();
              return [...element.querySelectorAll<HTMLElement>("[data-cal-drop-day]")]
                .filter((cell) => {
                  const bounds = cell.getBoundingClientRect();
                  return bounds.bottom > viewport.top && bounds.top < viewport.bottom;
                })
                .map((cell) => cell.dataset.calDropDay);
            });
          await expect
            .poll(() => visibleDays().then((days) => days.some((day) => day?.startsWith(target.day.slice(0, 7)))))
            .toBe(true);
          await page.setViewportSize({ width: size.width - 80, height: size.height - 40 });
          await expect.poll(() => pageRoute(page)).toBe(`#/cal/month/${target.day}`);
          await expect(page.locator("h1.oh-calhead-title")).toContainText(target.month);
          await expect
            .poll(() => visibleDays().then((days) => days.some((day) => day?.startsWith(target.day.slice(0, 7)))))
            .toBe(true);
        }
      }
    }
  } finally {
    await page.close();
  }
}

async function checkDayDragHours(browser: CalendarBrowser, day: string) {
  const { page, go } = browser;
  const home = calendarHome("day", day, browser.phone);
  const draft = newEditor(page);
  await go(home);
  await expect(grid(page, "time", day)).toBeVisible();
  await page.getByRole("button", { name: "New event", exact: true }).press("Enter");
  await expect(draft, "the Day toolbar opens the first draft").toBeVisible();
  await page.keyboard.press("Escape");
  await expect(draft).toHaveCount(0);
  const scroller = page.locator("[data-today-scroll]");
  const scrollTop = () => scroller.evaluate((el) => el.scrollTop);
  for (const across of [false, true]) {
    await scroller.evaluate((el) => {
      el.scrollTop = 145;
    });
    const from = await timePoint(page, day, 603);
    await expect.poll(scrollTop).toBe(145);
    const drag = await hold(browser, from);
    const end = across ? addDays(day, 1) : day;
    if (across) await reachDay(browser, drag.move, "day", day, 1, from.y);
    await drag.move(await timePoint(page, end, 660));
    await expect(grid(page, "time", end).locator('[data-drag="copy"]')).toBeVisible();
    await drag.release();
    await expect(draft, `the ${across ? "next-day" : "same-day"} selection opens a draft`).toBeVisible();
    await expect(grid(page, "time", day)).toBeVisible();
    expect(pageRoute(page).split("?")[0]).toBe(home);
    await expect.poll(scrollTop).toBe(145);
    await page.keyboard.press("Escape");
    await expect(draft).toHaveCount(0);
    await expect.poll(() => pageRoute(page)).toBe(home);
    await expect.poll(scrollTop).toBe(145);
  }
}

export async function createInEveryView(bench: Bench) {
  const failures: string[] = [];
  for (const phone of [false, true]) {
    const browser = await browserPerson(bench, phone);
    const { account, fixture, page, go, follow } = browser;
    const workday = addDays(workingWeek(fixture.date), 2);
    const [mail] = await account.planter.plant({
      conversations: [
        {
          from: { name: "Rail planner", address: ["planner", "example.test"].join("@") },
          subject: "Rail itinerary",
          pile: "ohbox",
          text: "A rail trip next week",
        },
      ],
    });
    const letter = "#/ohbox/m/" + mail!.messageIds[0];
    await checkDayDragHours(browser, addDays(workday, -7));
    const editor = newEditor(page);
    const monthHome = calendarHome("month", workday, phone);
    await go(monthHome);
    if (phone) {
      const cell = grid(page, "month", workday);
      await cell.scrollIntoViewIfNeeded();
      await cell.click({ position: { x: 5, y: 8 } });
      await expect(page.locator(".cal-mo-day")).toBeVisible();
    }
    const initialMonth = await visibleRange(page);
    if (!phone) {
      expect(initialMonth.monthTop).toBeGreaterThan(1000);
      await page.getByRole("button", { name: "New event", exact: true }).click();
      await expect(editor).toBeVisible();
      await expect.poll(() => visibleRange(page)).toEqual(initialMonth);
      await page.keyboard.press("Escape");
      await expect(editor).toHaveCount(0);
      await expect.poll(() => pageRoute(page)).toBe(monthHome);
      await expect.poll(() => visibleRange(page)).toEqual(initialMonth);
    } else {
      const picked = page.locator(".cal-mo-day");
      const previous = await picked.getAttribute("aria-label");
      expect(previous).toBeTruthy();
      const start = addDays(workday, 2);
      const end = addDays(workday, 4);
      const openRange = async () => {
        const drag = await hold(browser, await blankMonthPoint(page, start, true));
        await drag.move(await blankMonthPoint(page, end, true));
        await drag.release();
      };
      await openRange();
      await expect(editor).toBeVisible();
      await expect(picked).not.toHaveAttribute("aria-label", previous!);
      await page.keyboard.press("Escape");
      await expect(editor).toHaveCount(0);
      await expect.poll(() => pageRoute(page)).toBe(monthHome);
      await expect.poll(() => visibleRange(page)).toEqual(initialMonth);
      await expect(picked)
        .toHaveAttribute("aria-label", previous!)
        .catch((error) => {
          failures.push("phone Month restores the picked-day agenda after discard: " + failureMessage(error));
        });
      await openRange();
      const title = "Trip picked from the Month grid";
      await editor.getByRole("textbox", { name: "New event" }).fill(title);
      await editor.getByRole("button", { name: "Add", exact: true }).press("Enter");
      await expect(editor).toHaveCount(0);
      await expect.poll(() => pageRoute(page)).toBe(monthHome);
      await expect(picked.getByText(title, { exact: true })).toBeVisible();
      await grid(page, "month", workday).click();
      await expect(picked).toHaveAttribute("aria-label", previous!);
    }
    for (const view of Object.keys(views) as View[]) {
      const day = view === "month" ? addDays(workday, -14) : view === "week" ? addDays(workday, -7) : workday;
      const home = calendarHome(view, day, phone);
      const previousFailures = failures.length;
      const actions = creationActions(browser, view, day, async () => {
        await follow(letter);
        await expect(page.getByRole("heading", { name: "Rail itinerary" })).toBeVisible();
      });
      for (const [label, open, allDay, prepare] of actions) {
        await go(home);
        await prepare?.();
        const before = await visibleRange(page);
        const agenda = page.locator(".cal-body-panel");
        const panels = await agenda.count();
        try {
          await open();
          await expect(editor).toBeVisible();
          await expect(page.locator(views[view]).first()).toBeVisible();
          await expect(agenda).toHaveCount(panels);
          await expect.poll(() => visibleRange(page)).toEqual(before);
          if (allDay) await expect(editor.getByRole("switch", { name: "All day" })).toBeChecked();
          if (label === "button") {
            await page.keyboard.press("Escape");
            await expect(editor).toHaveCount(0);
            await expect.poll(() => pageRoute(page)).toBe(home);
            await expect.poll(() => visibleRange(page)).toEqual(before);
            await open();
          }
          const title = `Event ${view} ${label}`;
          await editor.getByRole("textbox", { name: "New event" }).fill(title);
          const add = editor.getByRole("button", { name: "Add", exact: true });
          await expect(add).toBeEnabled();
          await add.press("Enter");
          await expect(editor).toHaveCount(0);
          await expect.poll(() => pageRoute(page)).toBe(home);
          await expect(agenda).toHaveCount(panels);
          await expect.poll(() => visibleRange(page)).toEqual(before);
        } catch (error) {
          const detail = `${phone ? "phone" : "desktop"} ${view} ${label}: ${failureMessage(error)}`;
          failures.push(detail);
          console.info(detail);
          await page.keyboard.press("Escape");
        }
      }
      console.info(
        `${view} at ${phone ? "phone" : "desktop"} width retained its range for ${actions.length - (failures.length - previousFailures)} of ${actions.length} entry points`,
      );
    }
    await page.close();
  }
  if (failures.length) throw new Error(failures.join("\n\n"));
}

async function blankMonthPoint(page: Page, day: string, phone: boolean) {
  const cell = grid(page, "month", day);
  if (phone) return cellPoint(cell, 0.5);
  return cell.evaluate((el) => {
    const r = el.getBoundingClientRect();
    for (const y of [r.bottom - 8, r.top + r.height * 0.7, r.top + r.height * 0.5]) {
      for (const x of [r.x + r.width / 2, r.x + r.width * 0.73]) {
        if (document.elementFromPoint(x, y)?.closest("[data-cal-drop-kind=month]") === el) return { x, y };
      }
    }
    throw new Error("There is no blank point in the displayed Month date");
  });
}

async function blankTimePoint(page: Page, day: string, preferred: number, phone: boolean) {
  for (const minute of [preferred, preferred + 60, preferred - 60, preferred + 120]) {
    const point = await timePoint(page, day, minute);
    const blank = await page.evaluate(
      ({ point, day, phone }) => {
        // A touch close to a chip can be targeted at the chip even when its centre is in the grid.
        const offsets = phone ? [-24, 0, 24] : [0];
        return offsets.every((dy) => {
          const hit = document.elementFromPoint(point.x, point.y + dy);
          return (
            !hit?.closest("button, a") &&
            hit?.closest<HTMLElement>('[data-cal-drop-kind="time"]')?.dataset.calDropDay === day
          );
        });
      },
      { point, day, phone },
    );
    if (blank) return point;
  }
  throw new Error("There is no blank point in the displayed time column");
}

type Creation = [
  label: string,
  open: () => Promise<unknown>,
  allDay?: boolean,
  prepare?: () => Promise<void>,
];
function creationActions(browser: CalendarBrowser, view: View, day: string, openLetter: () => Promise<void>) {
  const { page, phone } = browser;
  const next = addDays(day, 1);
  const actions: Creation[] = [
    ["button", () => page.getByRole("button", { name: "New event", exact: true }).click()],
    [
      "shortcut",
      async () => {
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await page.keyboard.press("c");
      },
    ],
    [
      "from letter shortcut",
      async () => {
        await openLetter();
        await page.keyboard.press("v");
      },
    ],
    [
      "from letter menu",
      async () => {
        await openLetter();
        await page.getByRole("button", { name: "More", exact: true }).last().click();
        await page.getByRole("menuitem", { name: "Add to calendar", exact: true }).click();
      },
    ],
  ];
  if (view === "day" || view === "week") {
    actions.splice(
      2,
      0,
      [
        "grid click",
        async () => {
          const point = await blankTimePoint(page, day, 900, phone);
          if (phone) {
            await browser.device.send("Input.dispatchTouchEvent", {
              type: "touchStart",
              touchPoints: [point],
            });
            await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
            await browser.device.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          } else await page.mouse.click(point.x, point.y);
        },
      ],
      [
        "grid keyboard",
        async () => {
          await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          await page.keyboard.press("ArrowDown");
          await expect(page.locator(".oh-tg-cursor")).toBeVisible();
          await page.keyboard.press("ArrowDown");
          await page.keyboard.press("Enter");
        },
      ],
      [
        "drag",
        async () => {
          const from = await blankTimePoint(page, day, phone ? 725 : 965, phone);
          const drag = await hold(browser, from);
          await reachDay(browser, drag.move, view, day, 1, from.y);
          await drag.move(await timePoint(page, next, phone ? 750 : 990));
          await expect(grid(page, "time", next).locator('[data-drag="copy"]')).toBeVisible();
          await drag.release();
        },
      ],
    );
  }
  if (!phone && (view === "day" || view === "week")) {
    actions.splice(4, 0, [
      "time menu",
      async () => {
        const { x, y } = await blankTimePoint(page, day, 690, false);
        await page.mouse.click(x, y, { button: "right" });
        await page.getByRole("menuitem", { name: "New event", exact: true }).click();
      },
    ]);
  }
  if (view === "month") {
    if (phone)
      actions.push([
        "selected date",
        actions[0]![1],
        false,
        async () => {
          await browser.go(calendarHome(view, addDays(day, -1), phone));
          const point = await cellPoint(grid(page, "month", day), 0.5);
          await browser.device.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
          await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
          await browser.device.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          await expect.poll(() => pageRoute(page)).toBe(calendarHome(view, day, phone));
        },
      ]);
    if (!phone) {
      actions.splice(
        2,
        0,
        [
          "date cell",
          async () => {
            const { x, y } = await blankMonthPoint(page, addDays(day, -2), phone);
            await page.mouse.click(x, y);
          },
        ],
        [
          "date menu",
          async () => {
            const { x, y } = await blankMonthPoint(page, addDays(day, -1), phone);
            await page.mouse.click(x, y, { button: "right" });
            await page.getByRole("menuitem", { name: "New event", exact: true }).click();
          },
        ],
      );
    }
    actions.splice(
      2,
      0,
      [
        "one held date",
        async () => {
          const p = await blankMonthPoint(page, day, phone);
          const drag = await hold(browser, p);
          if (!phone) await drag.move({ x: p.x + 8, y: p.y });
          await drag.release();
          if (phone) await page.getByRole("menuitem", { name: "New event", exact: true }).click();
        },
        true,
      ],
      [
        "range",
        async () => {
          const drag = await hold(browser, await blankMonthPoint(page, next, phone));
          await drag.move(await blankMonthPoint(page, addDays(next, 1), phone));
          await drag.release();
        },
      ],
    );
  }
  return actions;
}
