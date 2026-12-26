import { describe, expect, it, vi } from "vitest";
import { floating, intlZones, plainDate, wall, zoned, type EventTime } from "@ohmail/cal-core";
import type { ZoneSource } from "@ohmail/cal-core";
import type { Placed } from "../../../src/calendar/spans/days.js";
import { dayIdOf, dayNumberOf } from "../../../src/calendar/spans/days.js";
import { agendaDays } from "../../../src/calendar/spans/agenda.js";
import * as monthModule from "../../../src/calendar/spans/month.js";

const zones = intlZones();
const ZONE = "Europe/Zurich";
const UNKNOWN_ZONE = "Customized Time Zone";
type Thing = { id: string; start: EventTime; end: EventTime };

/** The day `offset` steps from the first of 2026, as civil parts and its id. */
const dayOf = (offset: number): { year: number; month: number; day: number; id: string } => {
  const d = new Date(Date.UTC(2026, 0, 1 + offset));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    id: d.toISOString().slice(0, 10),
  };
};
const zonedAt = (offset: number, hour: number, minute: number, tz: string = ZONE): EventTime => {
  const d = dayOf(offset);
  return zoned(wall(d.year, d.month, d.day, hour, minute), tz);
};
/** The same seeded draws the plan names, so the fixture never shifts under a reader. */
const seeded = (seed: number) => {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
};

const keyOf = (x: Thing) => x.id;

/** The old loop, kept here as the reference: every day reads every laid first. */
const reference = (q: {
  from: string;
  days: number;
  today: string;
  zone: string;
  zones: ZoneSource;
  items: readonly Thing[];
  keepFirst?: boolean;
}) => {
  const { laid, unplaced } = monthModule.layItems(q.items, keyOf, q.zone, q.zones);
  const from = dayNumberOf(q.from)!;
  const out: { day: string; today: boolean; rows: unknown }[] = [];
  for (let n = from; n < from + q.days; n++) {
    const day = dayIdOf(n);
    const rows = laid
      .filter((x) => x.first <= n && x.last >= n)
      .map((x) => ({
        key: x.key,
        item: x.item,
        allDay: x.run && x.minute === null,
        startMinute: x.first === n ? x.minute : null,
        endMinute: x.endMinute,
        first: x.first === n,
        lastDay: dayIdOf(x.last),
      }))
      .sort((a, b) => (a.startMinute ?? -1) - (b.startMinute ?? -1));
    const today = day === q.today;
    if (rows.length || today || (q.keepFirst && n === from)) out.push({ day, today, rows });
  }
  return { days: out, unplaced };
};

describe("the year's step through day buckets", () => {
  it("reads each laid first far fewer times than the days, and still shows every row", () => {
    const rand = seeded(17);
    const items: Thing[] = Array.from({ length: 5000 }, (_, i) => {
      const d = dayOf(Math.floor(rand() * 365));
      return {
        id: `event-${i}`,
        start: plainDate(d.year, d.month, d.day),
        end: plainDate(d.year, d.month, d.day),
      };
    });
    const original = monthModule.layItems;
    let reads = 0;
    const spy = vi.spyOn(monthModule, "layItems");
    spy.mockImplementation(
      <T extends Placed>(its: readonly T[], f: (item: T) => string, zone: string, zs: ZoneSource) => {
        const out = original(its, f, zone, zs);
        return {
          unplaced: out.unplaced,
          laid: out.laid.map((row) => ({
            ...row,
            get first() {
              reads++;
              return row.first;
            },
          })),
        };
      },
    );
    try {
      const data = agendaDays({
        from: "2026-01-01",
        days: 365,
        today: "2026-12-25",
        zone: ZONE,
        zones,
        items,
        keyOf,
      });
      expect(data.days.reduce((n, d) => n + d.rows.length, 0)).toBe(5000);
      expect(reads).toBeLessThan(8 * 5000);
    } finally {
      spy.mockRestore();
    }
  });

  it("agrees with the old day loop on many small draws across its shapes", () => {
    const rand = seeded(29);
    for (let draw = 0; draw < 30; draw++) {
      const fromOff = Math.floor(rand() * 120) - 10;
      const days = Math.floor(rand() * 61);
      const today = dayOf(fromOff + Math.floor(rand() * 40) - 5).id;
      const items: Thing[] = [];
      const count = Math.floor(rand() * 9);
      for (let i = 0; i < count; i++) {
        const pick = Math.floor(rand() * 5);
        const startOff = fromOff + Math.floor(rand() * 30) - 5;
        if (pick === 0) {
          // A timed day in the reader's zone; sometimes it ends where it starts.
          const hour = Math.floor(rand() * 23);
          const same = rand() < 0.3;
          items.push({
            id: `draw-${draw}-item-${i}`,
            start: zonedAt(startOff, hour, Math.floor(rand() * 60)),
            end: same ? zonedAt(startOff, hour, Math.floor(rand() * 60)) : zonedAt(startOff, hour + 1, 0),
          });
        } else if (pick === 1) {
          // A whole day, or one more day when the end steps once on.
          const s = dayOf(startOff);
          const e = dayOf(rand() < 0.5 ? startOff : startOff + 1);
          items.push({
            id: `draw-${draw}-item-${i}`,
            start: plainDate(s.year, s.month, s.day),
            end: plainDate(e.year, e.month, e.day),
          });
        } else if (pick === 2) {
          // A run that starts before the span and ends after it.
          const a = dayOf(fromOff - 2 - Math.floor(rand() * 4));
          const b = dayOf(fromOff + days + 1 + Math.floor(rand() * 3));
          items.push({
            id: `draw-${draw}-item-${i}`,
            start: plainDate(a.year, a.month, a.day),
            end: plainDate(b.year, b.month, b.day),
          });
        } else if (pick === 3) {
          // A floating time, placed by the reader's zone.
          const d = dayOf(startOff);
          items.push({
            id: `draw-${draw}-item-${i}`,
            start: floating(wall(d.year, d.month, d.day, Math.floor(rand() * 24), 0)),
            end: floating(wall(d.year, d.month, d.day, 23, 59)),
          });
        } else {
          // A time zone this device does not know: it counts as unplaced.
          items.push({
            id: `draw-${draw}-item-${i}`,
            start: zonedAt(startOff, 9, 0, UNKNOWN_ZONE),
            end: zonedAt(startOff, 10, 0, UNKNOWN_ZONE),
          });
        }
      }
      const q = {
        from: dayOf(fromOff).id,
        days,
        today,
        zone: ZONE,
        zones,
        items,
        keyOf,
        keepFirst: rand() < 0.5,
      };
      expect(agendaDays(q)).toEqual(reference(q));
    }
  });
});
