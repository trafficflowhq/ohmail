/**
 * A reminder for an imported meeting whose zone stayed unknown opens its card once the calendar's zones
 * were read: the reminder then resolves the start by the wall time the views show, as the views do.
 */
import { describe, expect, it } from "vitest";
import { calendarNoticeFragment } from "../../src/frame/notice-route.js";
import { routeOf } from "../../src/frame/route.js";
import type { CalendarPort } from "@ohmail/app-logic/calendar";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";

/** The meeting's own moment: nine in the morning on the sixteenth in the reader's zone. */
const START_MS = 1794816000000;

/** A held single event at nine in a zone nobody knows, whole enough for the types. */
function heldEvent(): EventWithWrites {
  return {
    record: {
      id: "cedar",
      calendarId: "cal-one",
      uid: "u-cedar",
      recurrenceId: "",
      thisAndFuture: false,
      sequence: 1,
      status: "confirmed",
      title: "cedar",
      notes: null,
      place: null,
      callLink: null,
      start: { kind: "zoned", value: "20261116T090000", zone: "Customized Time Zone" },
      end: { kind: "zoned", value: "20261116T093000", zone: "Customized Time Zone" },
      duration: null,
      startsAt: "2026-11-16T08:00:00Z",
      endsAt: "2026-11-16T08:30:00Z",
      occurrenceAt: null,
      repeat: null,
      busy: false,
      private: false,
      organizer: null,
      myAnswer: null,
      heldBack: false,
      invitees: [],
      alarms: [],
      cut: false,
      writes: [],
      updatedAt: "2026-11-15T00:00:00Z",
    },
    waiting: null,
    refusal: null,
    refusedWriteId: null,
  };
}

function portWith(events: EventWithWrites[], zonesRead?: (id: string) => boolean): CalendarPort {
  return { events: () => events, ...(zonesRead && { zonesRead }) } as unknown as CalendarPort;
}

describe("a reminder for a meeting whose zone stayed unknown", () => {
  it("opens its card at that moment once the calendar's zones were read", () => {
    const fragment = calendarNoticeFragment(
      portWith([heldEvent()], (id) => id === "cal-one"),
      "cedar",
      "Europe/Zurich",
      START_MS,
    );
    expect(fragment).not.toBeNull();
    const route = routeOf(fragment as string);
    expect(route.place).toBe("week");
    expect(route.sub).toBe("2026-11-16");
    expect(route.open).toBe("cedar");
  });

  it("stays closed where the zones were not read, and at another moment", () => {
    const unread = portWith([heldEvent()]);
    expect(calendarNoticeFragment(unread, "cedar", "Europe/Zurich", START_MS)).toBeNull();
    const read = portWith([heldEvent()], (id) => id === "cal-one");
    expect(calendarNoticeFragment(read, "cedar", "Europe/Zurich", START_MS - 10 * 60_000)).toBeNull();
  });
});
