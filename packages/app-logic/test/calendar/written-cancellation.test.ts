/**
 * A reader accepted a meeting written in a custom zone the calendar has read (zonesRead true): the written clock is
 * what stands, so the organizer's cancellation is told instead of vanishing between two samples.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import {
  decideNotices,
  noticeChoicesOf,
  type CalendarSample,
  type Notice,
  type NoticeSample,
} from "@ohmail/client-engine";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarEventRecord } from "@ohmail/wire";
import { calendarLookOf, calendarSampleOf } from "../../src/calendar/alerts/index.js";
import { OWN, ZURICH, calendarOf, invitation } from "./invitations/fixtures.js";

const zones = intlZones();
/** Tuesday 17 November 2026, 09:00 in Zurich. */
const NOW = Date.UTC(2026, 10, 17, 8);
/** A zone the reader's database knows nothing of. */
const CUSTOM = "tzone://Microsoft/Custom";
const ON = { ...noticeChoicesOf(null, null, { ohcalPhone: false }), cal_change: true };

const held = (record: CalendarEventRecord): EventWithWrites => ({
  record,
  waiting: null,
  refusal: null,
  refusedWriteId: null,
});

const turn = (status: CalendarEventRecord["status"]): EventWithWrites =>
  held(
    invitation("class", "20261118", {
      myAnswer: "accepted",
      status,
      start: { kind: "zoned", value: "20261118T090000", zone: CUSTOM },
      end: { kind: "zoned", value: "20261118T093000", zone: CUSTOM },
    }),
  );

/** Two sync turns as the one caller takes them, over a calendar whose zones were read when `zonesRead`. */
function turns(zonesRead: boolean): { sample: CalendarSample; notices: Notice[] }[] {
  let before: NoticeSample | null = null;
  return [turn("confirmed"), turn("cancelled")].map((one) => {
    const events = [one];
    const after: NoticeSample = {
      ohboxUnread: 0,
      screenerWaiting: 0,
      sends: new Map(),
      devices: null,
      calendar: calendarSampleOf(
        {
          events,
          calendars: [calendarOf({ zonesRead })],
          suggestions: [],
          ownAddresses: [OWN],
          zone: ZURICH,
          zones,
        },
        before?.calendar ?? null,
      ),
    };
    const look = calendarLookOf({ events, suggestions: [], zone: ZURICH, zones, nowMs: NOW });
    const notices = decideNotices(before, after, ON, "granted", ["cal_change"], look);
    before = after;
    return { sample: after.calendar, notices };
  });
}

describe("a class meeting in a custom zone, after the calendar read its zones", () => {
  it("stands the written start and tells the cancellation", () => {
    const [first, second] = turns(true);
    expect(first.sample.standing.get("class")).toEqual({
      startMs: Date.UTC(2026, 10, 18, 8),
      status: "confirmed",
      readerTime: { kind: "floating", value: "20261118T090000" },
    });
    const changed = second.notices.filter((n) => n.kind === "cal_change");
    expect(changed).toHaveLength(1);
    expect(changed[0]).toMatchObject({
      change: "cancelled",
      eventId: "class",
      at: { day: "tomorrow", hour: 9, minute: 0 },
    });
  });

  it("stands nothing while the zones are unread, so nothing to compare and nothing to tell", () => {
    const [first, second] = turns(false);
    expect(first.sample.standing.has("class")).toBe(false);
    expect(second.notices).toEqual([]);
  });
});
