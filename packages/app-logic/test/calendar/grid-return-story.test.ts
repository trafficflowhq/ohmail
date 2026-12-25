import { describe, expect, it } from "vitest";
import { type PlainDate } from "@ohmail/cal-core";
import { dayOfIso, isoOfDay, stepDays, weekDays } from "../../src/calendar/grid/days.js";

/** The reference week: Monday the twenty-third of February 2026 through the first of March, seven days in a row. */
const referenceWeek = [
  "2026-02-23",
  "2026-02-24",
  "2026-02-25",
  "2026-02-26",
  "2026-02-27",
  "2026-02-28",
  "2026-03-01",
];

/** A day at noon UTC: the clock every expected day is counted on, so the machine zone never enters. */
function noonClock(year: number, month: number, day: number): Date {
  return new Date(Date.UTC(year, month - 1, day, 12));
}

/** A noon clock written `YYYY-MM-DD`. */
function isoOfClock(clock: Date): string {
  const year = String(clock.getUTCFullYear()).padStart(4, "0");
  const month = String(clock.getUTCMonth() + 1).padStart(2, "0");
  const day = String(clock.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** A copy of the clock moved by whole days, counted with the clock's own setter. */
function shiftDays(clock: Date, days: number): Date {
  const moved = new Date(clock.getTime());
  moved.setUTCDate(moved.getUTCDate() + days);
  return moved;
}

/** Monday 0 to Sunday 6, out of the Date's own Sunday 0 to Saturday 6. */
function mondayZero(utcDay: number): number {
  return (utcDay + 6) % 7;
}

/** The first day of the week a day stands in, counted on the clock itself. */
function weekFirstOfClock(clock: Date, weekStart: number): Date {
  const back = (mondayZero(clock.getUTCDay()) - weekStart + 7) % 7;
  return shiftDays(clock, -back);
}

/** The next draw from the walk: one step of the little counter, then a whole number below the number of choices. */
function nextDraw(counter: { state: number }, choices: number): number {
  counter.state = (Math.imul(counter.state, 1664525) + 1013904223) >>> 0;
  return Math.floor((counter.state / 4294967296) * choices);
}

const dayOf = (iso: string): PlainDate => {
  const day = dayOfIso(iso);
  if (day === null) throw new Error(`not a real date: ${iso}`);
  return day;
};

/**
 * One seeded walk. Each step: draw a week start (Monday 0 or Sunday 6) and a direction, step one week, select a drawn
 * column, step one day forward and back, and return to the week on the same column. Continues from the selected day.
 */
function walkFrom(seed: number, startIso: string): void {
  let anchor = dayOf(startIso);
  let clock = noonClock(anchor.year, anchor.month, anchor.day);
  const counter = { state: seed };
  for (let step = 1; step <= 32; step++) {
    const at = `seed ${seed}, step ${step}`;
    const weekStart = nextDraw(counter, 2) * 6;
    const direction: 1 | -1 = nextDraw(counter, 2) === 0 ? 1 : -1;
    const backBy: 1 | -1 = direction === 1 ? -1 : 1;

    anchor = stepDays(anchor, 7, direction);
    clock.setUTCDate(clock.getUTCDate() + 7 * direction);
    expect(isoOfDay(anchor), `${at}: the week step lands`).toBe(isoOfClock(clock));

    const firstDay = isoOfClock(weekFirstOfClock(clock, weekStart));
    const week = weekDays(anchor, weekStart);
    expect(week, `${at}: a week holds seven days`).toHaveLength(7);
    expect(isoOfDay(week[0]), `${at}: the week starts on its first day`).toBe(firstDay);

    const column = nextDraw(counter, 7);
    const selectedIso = isoOfClock(shiftDays(weekFirstOfClock(clock, weekStart), column));
    const selected = week[column];
    expect(isoOfDay(selected), `${at}: the drawn column holds the drawn day`).toBe(selectedIso);

    const forward = stepDays(selected, 1, direction);
    expect(isoOfDay(forward), `${at}: one day forward`).toBe(
      isoOfClock(shiftDays(weekFirstOfClock(clock, weekStart), column + direction)),
    );
    const back = stepDays(forward, 1, backBy);
    expect(isoOfDay(back), `${at}: one day back keeps the day`).toBe(selectedIso);

    // Returning from the day lands back on the selected day; the week it opens must hold that day on the drawn column.
    const restoredWeek = weekDays(back, weekStart);
    expect(
      restoredWeek.findIndex((day) => isoOfDay(day) === selectedIso),
      `${at}: returning to the week finds the drawn column`,
    ).toBe(column);
    expect(isoOfDay(restoredWeek[column]), `${at}: the restored column holds the same day`).toBe(selectedIso);

    // Continue from the selected day, not from the day stepped to.
    const parts = selectedIso.split("-").map(Number);
    anchor = selected;
    clock = noonClock(parts[0], parts[1], parts[2]);
  }
}

describe("keeping the selected day between day and week", () => {
  it("counts a week from its first day, Monday and Sunday starts alike", () => {
    const anchor = dayOfIso("2026-03-01");
    if (anchor === null) throw new Error("the first of March 2026 must be a real date");

    // Monday start: the first of March stands in the week that opened on the twenty-third of February.
    const mondayWeek = weekDays(anchor, 0);
    const mondayClock = noonClock(2026, 2, 23);
    const mondayDays = Array.from({ length: 7 }, (_, i) => isoOfClock(shiftDays(mondayClock, i)));
    expect(mondayWeek.map(isoOfDay), "the Monday week holds the reference week").toEqual(mondayDays);
    expect(isoOfDay(mondayWeek[0]), "the Monday week starts on the twenty-third of February").toBe(
      "2026-02-23",
    );

    // Sunday start: the same day opens its own week on itself.
    const sundayWeek = weekDays(anchor, 6);
    const sundayClock = noonClock(2026, 3, 1);
    const sundayDays = Array.from({ length: 7 }, (_, i) => isoOfClock(shiftDays(sundayClock, i)));
    expect(sundayWeek.map(isoOfDay), "the Sunday week holds its own seven days").toEqual(sundayDays);
    expect(isoOfDay(sundayWeek[0]), "the Sunday week starts on the first of March").toBe("2026-03-01");
    expect(mondayDays.slice(0, 3), "the reference week opens with its first three days").toEqual(
      referenceWeek.slice(0, 3),
    );
  });

  it("the walk keeps the selected day when moving between day and week", () => {
    for (const seed of [21, 22]) {
      walkFrom(seed, "2026-03-01");
    }
    const start = dayOf("2026-03-01");
    expect(weekDays(start, 0, 3).map(isoOfDay), "three days from the reference week's first day").toEqual(
      referenceWeek.slice(0, 3),
    );
  });

  it("the leap day stands in a week that keeps the walk too", () => {
    walkFrom(21, "2028-02-29");
  });
});
