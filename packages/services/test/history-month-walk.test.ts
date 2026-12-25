import { describe, expect, it } from "vitest";
import { zonedMonth, zonedMonthOf } from "../src/reader-clock.js";

/**
 * History assigns each letter to a month in the reader's zone, then reads it back through that
 * month's UTC window. Checked around a clock change and New Year: the assignment agrees with a
 * formatter built here alone, every instant sits inside the window of the month it was assigned
 * to, and stepping to the next month finds exactly those letters and no neighbour's.
 */

/** Numbers from a seed (mulberry), the way the last-words test draws its orders. */
const numbers = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const MONTHS = [
  { zone: "Europe/Zurich", year: 2026, month: 3 },
  { zone: "Europe/Zurich", year: 2026, month: 10 },
  { zone: "Europe/Zurich", year: 2026, month: 12 },
  { zone: "Asia/Kathmandu", year: 2027, month: 1 },
] as const;

const SEEDS = [51, 52] as const;

/** The year and month an instant reads as in a zone, typed from the parts of one formatter. */
function readPair(fmt: Intl.DateTimeFormat, at: Date): [number, number] {
  let year = 0;
  let month = 0;
  for (const p of fmt.formatToParts(at)) {
    if (p.type === "year") year = Number(p.value);
    if (p.type === "month") month = Number(p.value);
  }
  return [year, month];
}

describe("history month walk", () => {
  for (const seed of SEEDS) {
    for (const place of MONTHS) {
      const { zone, year, month } = place;
      const label = `seed ${seed}, ${zone}, year ${year}, month ${month}`;
      it(`letters in ${zone} year ${year} month ${month} are found again stepping on`, () => {
        const random = numbers(seed);
        // An independent formatter for the zone: its parts name whichever year-month an instant reads as.
        const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit" });
        const window = zonedMonth(year, month, zone);
        expect(window.month, label).toBe(`${year}-${String(month).padStart(2, "0")}`);

        const drawn: number[] = [];
        for (let i = 0; i < 20; i++) {
          drawn.push(Date.UTC(year, month - 1, 1) + Math.floor((random() * 96 - 48) * 3600000));
        }
        const edges = [window.start.getTime() - 1, window.start.getTime(), window.end.getTime() - 1, window.end.getTime()];
        const instants = [...drawn, ...edges].sort((a, b) => b - a);

        for (const ms of instants) {
          const at = new Date(ms);
          const assigned = zonedMonthOf(at, zone);
          expect(assigned, `${label}: assignment of ${ms}`).toEqual(readPair(fmt, at));
          const own = zonedMonth(assigned[0], assigned[1], zone);
          expect(ms >= own.start.getTime() && ms < own.end.getTime(), `${label}: window of ${ms}`).toBe(true);
        }

        // The step: the next month's start is this month's end to the millisecond.
        const next = month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
        expect(zonedMonth(next.year, next.month, zone).start.getTime(), label).toBe(window.end.getTime());

        const found = instants.filter((ms) => ms >= window.start.getTime() && ms < window.end.getTime());
        const byFormatter = instants.filter((ms) => {
          const [y, m] = readPair(fmt, new Date(ms));
          return y === year && m === month;
        });
        expect(found, label).toEqual(byFormatter);
      });
    }
  }
});