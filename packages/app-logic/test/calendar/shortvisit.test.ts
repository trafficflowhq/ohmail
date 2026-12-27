/**
 * THE SHORT VISIT: a day drawn alone asks only for what stands near it. A single event that finished
 * long ago and holds only a short length is not handed to the series; one whose length still spans
 * the day is.
 */
import { describe, expect, it, vi } from "vitest";
import { intlZones, type PlainDate } from "@ohmail/cal-core";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarEventRecord } from "@ohmail/wire";
import { occurrencesIn } from "../../src/calendar/index.js";
import * as records from "../../src/calendar/records.js";
import { calendarOf, event } from "./invitations/fixtures.js";

const zones = intlZones();
const DAY: PlainDate = { kind: "date", year: 2026, month: 12, day: 27 };
const MORNING: CalendarEventRecord["start"] = { kind: "instant", value: "20261201T090000Z" };

const hold = (record: CalendarEventRecord): EventWithWrites => ({
  record,
  waiting: null,
  refusal: null,
  refusedWriteId: null,
});

describe("one day far from finished appointments", () => {
  it("works out only the stay, not the visit of an hour", () => {
    const shortVisit = event("short-visit", "20261201", {
      start: MORNING,
      end: null,
      duration: `PT${1}H`,
    });
    const longStay = event("long-stay", "20261201", {
      start: MORNING,
      end: null,
      duration: `P${30}D`,
    });
    const spy = vi.spyOn(records, "seriesOfRecords");
    try {
      const { shown, capped } = occurrencesIn({
        events: [hold(shortVisit), hold(longStay)],
        calendars: [calendarOf()],
        query: { from: DAY, to: DAY },
        zone: "UTC",
        zones,
      });
      const handed = spy.mock.calls[0]?.[0].map((r) => r.id) ?? [];
      expect(handed).toEqual(["long-stay"]);
      expect(shown.map((o) => o.record.id)).toEqual(["long-stay"]);
      expect(capped).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});
