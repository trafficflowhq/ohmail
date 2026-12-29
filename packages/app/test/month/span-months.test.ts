/**
 * THE MONTHS OF A SPAN AGAINST ONE WINDOW: whatever way the span moves, the months put together show on its days what
 * one expansion of the span shows there, once each, and nothing that expansion would not have. A move inside months
 * already worked out expands nothing.
 */
import { afterEach, expect, it, vi } from "vitest";
import { addDays, dayOfIso, daySpanOf, intlZones, occurrencesIn } from "@ohmail/app-logic/calendar";
import type { CalendarEventRecord } from "@ohmail/wire";
import { spanMonths } from "../../src/calendar/span-months.js";
import { calendarOf, event } from "../../../app-logic/test/calendar/invitations/fixtures.js";

vi.mock("@ohmail/app-logic/calendar", async (original) => {
  const real = await original<typeof import("@ohmail/app-logic/calendar")>();
  return { ...real, occurrencesIn: vi.fn(real.occurrencesIn) };
});
afterEach(() => vi.mocked(occurrencesIn).mockClear());

const zones = intlZones();
const calendars = [calendarOf()];
const compact = (day: string): string => day.replaceAll("-", "");
const query = (first: string, last: string) => ({ from: dayOfIso(first)!, to: dayOfIso(last)! });

/** Numbers that look thrown and are the same in every run. */
function numbers(seed: number): (below: number) => number {
  let at = seed;
  return (below) => ((at = (at * 1_103_515_245 + 12_345) & 0x7fffffff) >>> 8) % below;
}

const RULES = [
  "FREQ=DAILY;INTERVAL=3",
  "FREQ=WEEKLY;BYDAY=MO,TH",
  "FREQ=WEEKLY;COUNT=9",
  "FREQ=MONTHLY;BYDAY=-1FR",
  "FREQ=MONTHLY;BYMONTHDAY=31",
];
const PLACES = ["Europe/Zurich", "Pacific/Kiritimati", "Pacific/Pago_Pago", "America/New_York", "Not/AZone"];

/** Whole days, long and short times, in zones far apart and one nobody knows; some repeat, some are hidden. */
function one(id: string, pick: (below: number) => number): CalendarEventRecord {
  const day = addDays("2026-08-20", pick(200));
  const over = addDays(day, pick(6) === 0 ? 1 + pick(50) : 0);
  const repeat = pick(5) === 0 ? { rules: [RULES[pick(RULES.length)]!], excluded: [], added: [] } : null;
  const hidden = pick(8) === 0 ? { hideAttendee: "ada@studio.test", hiddenOccurrences: [""] } : {};
  const zone = PLACES[pick(PLACES.length)]!;
  const hour = 10 + pick(12);
  const [start, end]: CalendarEventRecord["start"][] =
    pick(4) === 0
      ? [
          { kind: "date", value: compact(day) },
          { kind: "date", value: compact(addDays(over, 1)) },
        ]
      : [
          { kind: "zoned", value: `${compact(day)}T${hour}3000`, zone },
          { kind: "zoned", value: `${compact(over)}T${hour + 1}3000`, zone },
        ];
  return event(id, compact(day), { start: start!, end: end!, repeat, ...hidden });
}

const held = (records: readonly CalendarEventRecord[]) =>
  records.map((record) => ({ record, waiting: null, refusal: null, refusedWriteId: null }));

type Made = ReturnType<typeof occurrencesIn>;

/** What of an expansion stands on the days of the span, as words that compare. */
function onDays(made: Made, first: string, last: string, zone: string) {
  const reaches = (time: Parameters<typeof daySpanOf>[0]): boolean => {
    const days = daySpanOf(time, zone, zones);
    return days === null || (days.first <= last && days.last >= first);
  };
  return {
    shown: made.shown
      .filter((o) => reaches(o.occurrence))
      .map((o) => JSON.stringify([o.record.id, o.key, o.day, o.occurrence.start, o.occurrence.end]))
      .sort(),
    busy: made.hiddenBusy
      .filter(reaches)
      .map((item) => JSON.stringify(item))
      .sort(),
  };
}

it.each(["Europe/Zurich", "Pacific/Kiritimati", "America/New_York"])(
  "a span moved about shows on its days what one expansion shows there (%s)",
  (zone) => {
    const pick = numbers(zone.length);
    const input = {
      events: held(Array.from({ length: 120 }, (_, i) => one(`e${i}`, pick))),
      calendars,
      zone,
      zones,
    };
    const expand = spanMonths(input);
    let first = "2026-10-01";
    let [compared, busy] = [0, 0];
    for (let step = 0; step < 40; step += 1) {
      first = addDays(first, (pick(3) === 0 ? -7 : 7) * (1 + pick(4)));
      if (first < "2026-08-01" || first > "2027-03-01") first = "2026-11-02";
      const last = addDays(first, [0, 6, 41, 90][pick(4)]!);
      const got = expand(query(first, last));
      const whole = occurrencesIn({ ...input, query: query(first, last) });
      const want = onDays(whole, first, last, zone);
      expect(onDays(got, first, last, zone), `${first} to ${last}`).toEqual(want);
      // Handed on once each.
      expect(new Set(got.shown.map((o) => JSON.stringify([o.record.id, o.key, o.day]))).size).toBe(
        got.shown.length,
      );
      compared += want.shown.length;
      busy += want.busy.length;
    }
    expect(compared).toBeGreaterThan(500);
    expect(busy).toBeGreaterThan(20);
  },
);

it("a move inside the months already worked out expands nothing, a new month expands that month alone", () => {
  const input = { events: held([event("kiln", "20261116")]), calendars, zone: "Europe/Zurich", zones };
  const expand = spanMonths(input);
  const spans = () => vi.mocked(occurrencesIn).mock.calls.length;
  expect(expand(query("2026-11-02", "2026-12-13")).shown).toHaveLength(1);
  expect(spans()).toBe(2);
  expand(query("2026-11-09", "2026-12-20"));
  expand(query("2026-11-16", "2026-12-27"));
  expect(spans()).toBe(2);
  expect(expand(query("2026-11-23", "2027-01-03")).shown).toHaveLength(0);
  expect(spans()).toBe(3);
});
