/**
 * STARTS ARE READ ONCE: checking many offers against the standing calendar must read each standing record's start at
 * most once, and still lead to the first shown, confirmed event with the same title and start, in input order.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarEventRecord, CalendarSuggestionRecord } from "@ohmail/wire";
import { foundOf } from "../src/calendar/found/index.js";
import { ZURICH, calendarOf, event, suggestion } from "./calendar/invitations/fixtures.js";

const zones = intlZones();

function rowsOf(
  suggestions: readonly CalendarSuggestionRecord[],
  events: readonly EventWithWrites[] = [],
  calendars = [calendarOf()],
) {
  return foundOf({
    suggestions,
    events,
    calendars,
    todayKey: "2026-11-16",
    zone: ZURICH,
    zones,
  });
}

const held = (record: CalendarEventRecord): EventWithWrites => ({
  record,
  waiting: null,
  refusal: null,
  refusedWriteId: null,
});

/** The plan's draw: one LCG step per call, the value taken for n choices. */
function drawer(seed: number) {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return Math.floor((s / 4294967296) * 2);
  };
}

describe("offers read the standing calendar once", () => {
  it("reads each standing start at most once across many suggestions", () => {
    const reads = { n: 0 };
    const counted = (record: CalendarEventRecord): CalendarEventRecord => ({
      ...record,
      get start() {
        reads.n += 1;
        return record.start;
      },
    });
    const events: EventWithWrites[] = [];
    for (let i = 0; i < 2500; i++) {
      events.push(held(counted(event(`ev-one-${i}`, "20261120", { title: "Another" }))));
    }
    for (let i = 0; i < 2500; i++) {
      events.push(held(counted(event(`ev-two-${i}`, "20261121", { title: "Another" }))));
    }
    const batch = (day: string, prefix: string) => {
      const out: CalendarSuggestionRecord[] = [];
      for (let i = 0; i < 50; i++) {
        out.push(
          suggestion(`${prefix}-${i}`, "calendar", {
            proposed: {
              title: "Another",
              start: { kind: "zoned", value: `${day}T190000`, zone: ZURICH },
              end: null,
              place: null,
            },
          }),
        );
      }
      return out;
    };
    const first = rowsOf(batch("20261120", "sg-first"), events);
    expect(first).toHaveLength(50);
    expect(first.filter((r) => r.alreadyOn === null)).toHaveLength(50);
    expect(reads.n).toBeLessThanOrEqual(5000);
    expect(first.map((r) => ({ ...r, alreadyOn: null }))).toEqual(rowsOf(batch("20261120", "sg-first"), []));
    reads.n = 0;
    const second = rowsOf(batch("20261121", "sg-second"), events);
    expect(second).toHaveLength(50);
    expect(second.filter((r) => r.alreadyOn === null)).toHaveLength(50);
    expect(reads.n).toBeLessThanOrEqual(5000);
    expect(second.map((r) => ({ ...r, alreadyOn: null }))).toEqual(
      rowsOf(batch("20261121", "sg-second"), []),
    );
  });

  it("leads to the first shown, confirmed event with the same title and start", () => {
    const draw = drawer(127);
    const draws = Array.from({ length: 24 }, () => draw());
    const dayOf = (step: number) => (draws[step] === 0 ? "20261120" : "20261121");
    const isDate = (step: number) => draws[step] === 0;
    const isHidden = (step: number) => draws[step] === 0;
    const isCancelled = (step: number) => draws[step] === 0;
    // A twin at the offer's own start: shown but hidden-away, or cancelled, so never the one led to.
    const twin = (id: string, over: Partial<CalendarEventRecord>) =>
      event(id, "20261120", {
        title: "Opening",
        start: { kind: "instant", value: "20261120T180000Z" },
        end: { kind: "instant", value: "20261120T190000Z" },
        ...over,
      });
    const drawn = (
      id: string,
      title: string,
      dayStep: number,
      kindStep: number | null,
      shownStep: number | null,
      statusStep: number | null,
    ) => {
      const day = dayOf(dayStep);
      const date = kindStep !== null && isDate(kindStep);
      const start = date
        ? { kind: "date" as const, value: day }
        : { kind: "instant" as const, value: `${day}T100000Z` };
      const end = date
        ? { kind: "date" as const, value: day }
        : { kind: "instant" as const, value: `${day}T110000Z` };
      return held(
        event(id, day, {
          title,
          calendarId: shownStep === null || !isHidden(shownStep) ? "cal-1" : "cal-hidden",
          status: statusStep === null || !isCancelled(statusStep) ? "confirmed" : "cancelled",
          start,
          end,
        }),
      );
    };
    const records: EventWithWrites[] = [
      held(twin("hidden-twin", { calendarId: "cal-hidden" })),
      held(twin("cancelled-twin", { status: "cancelled" })),
      held(twin("match-spaced", { title: "  OPENING  " })),
      held(twin("match-plain", { title: "Opening" })),
      drawn("drawn-other-one", "Other", 0, 1, 2, null),
      drawn("drawn-lower-one", "  opening ", 3, 4, 5, null),
      drawn("drawn-opening-one", "Opening", 6, null, 7, null),
      drawn("drawn-openings-one", "Openings", 8, null, 9, null),
      drawn("drawn-upper-two", "  OPENING", 10, 11, 12, null),
      drawn("drawn-other-two", "Other", 13, 14, 15, null),
      drawn("drawn-lower-two", "  opening  ", 16, 17, 18, 19),
      drawn("drawn-opening-two", "Opening", 20, 21, 22, 23),
    ];
    const found = suggestion("sister", "calendar", {
      proposed: {
        title: "Opening",
        start: { kind: "zoned", value: "20261120T190000", zone: ZURICH },
        end: null,
        place: null,
      },
    });
    const rows = rowsOf([found], records);
    const alone = rowsOf([found]);
    expect(rows, `drawn from seed 127 over 24 steps`).toHaveLength(1);
    expect(
      rows.map((r) => ({ ...r, alreadyOn: null })),
      `drawn from seed 127 over 24 steps`,
    ).toEqual(alone);
    expect(rows[0]!.alreadyOn, `drawn from seed 127 over 24 steps`).toEqual({
      event: "match-spaced",
      occurrence: null,
      day: "2026-11-20",
    });
  });
});
