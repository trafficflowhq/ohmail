import { describe, expect, it } from "vitest";
import { intlZones, plainDate } from "@ohmail/cal-core";
import { agendaDays } from "../../../src/calendar/spans/agenda.js";

/**
 * Walking the agenda across two pages. A thing that crosses the seam between pages stands once on each
 * of its days, and the joined pages equal one long view. The record of what must stand is drawn from
 * the day numbers apart from the view, so a wrong boundary shows; failures name the seed and the day.
 */
const ZONE = "Europe/Zurich";
const zones = intlZones();
const keyOf = (x: { id: string }) => x.id;
const day = (n: number) => `2026-11-${String(n).padStart(2, "0")}`;

/** Numbers from a seed (mulberry). */
const numbers = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** A thing by whole-day numbers: it stands from its start day up to but not through its end. */
interface Plan {
  readonly key: string;
  readonly start: number;
  readonly end: number;
}

const KEYS = [
  "amber",
  "birch",
  "cedar",
  "dune",
  "ember",
  "fern",
  "grove",
  "harbor",
  "ivory",
  "jasper",
  "kelp",
  "larch",
];

function planOf(seed: number): Plan[] {
  const rand = numbers(seed);
  const plan: Plan[] = [{ key: "bridge", start: 8, end: 10 }];
  for (let i = 0; i < KEYS.length; i++) {
    const start = 1 + Math.floor(rand() * 14);
    plan.push({ key: KEYS[i]!, start, end: start + 1 + Math.floor(rand() * 4) });
  }
  return plan;
}

describe("the agenda walked across two pages", () => {
  for (const seed of [41, 42]) {
    it(`the pages joined equal one long walk, seed ${seed}`, () => {
      const plan = planOf(seed);
      const items = plan.map((p) => ({
        id: p.key,
        start: plainDate(2026, 11, p.start),
        end: plainDate(2026, 11, p.end),
      }));
      const ask = (from: number, days: number) =>
        agendaDays({
          from: day(from),
          days,
          today: day(11),
          zone: ZONE,
          zones,
          items,
          keyOf,
          keepFirst: false,
        });
      const firstPage = ask(2, 7);
      const secondPage = ask(9, 7);
      const single = ask(2, 14);
      expect(firstPage.unplaced, `seed ${seed}, first page`).toBe(0);
      expect(secondPage.unplaced, `seed ${seed}, second page`).toBe(0);
      expect(single.unplaced, `seed ${seed}`).toBe(0);

      const walked = [...firstPage.days, ...secondPage.days];
      const shape = (ds: typeof single.days) =>
        ds.map((d) => [d.day, d.today, d.rows.map((r) => [r.key, r.first, r.lastDay])]);
      expect(shape(walked), `seed ${seed}: pages joined`).toEqual(shape(single.days));

      /* The record from the day numbers, not from the view: a day holds the things whose span covers it. */
      const record: Array<{ day: string; keys: string[] }> = [];
      for (let n = 2; n <= 15; n++) {
        const keys = plan
          .filter((p) => p.start <= n && n < p.end)
          .map((p) => p.key)
          .sort();
        if (keys.length || n === 11) record.push({ day: day(n), keys });
      }
      expect(
        record.map((r) => r.day),
        `seed ${seed}: the days`,
      ).toEqual(walked.map((d) => d.day));
      for (const r of record) {
        const found = walked.find((d) => d.day === r.day)!;
        expect(found.rows.map((row) => row.key).sort(), `seed ${seed}, day ${r.day}`).toEqual(r.keys);
      }
      /* The first flag stands only on the true start day; the last day is the end less one, past the page too. */
      for (const d of walked) {
        for (const row of d.rows) {
          const p = plan.find((x) => x.key === row.key)!;
          expect(row.first, `seed ${seed}, day ${d.day}, ${row.key}`).toBe(d.day === day(p.start));
          expect(row.lastDay, `seed ${seed}, day ${d.day}, ${row.key}`).toBe(day(p.end - 1));
        }
      }
    });
  }
});
