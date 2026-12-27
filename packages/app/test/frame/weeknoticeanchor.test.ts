import { describe, expect, it } from "vitest";
import { calendarNoticeFragment } from "../../src/frame/notice-route.js";
import { routeOf } from "../../src/frame/route.js";
import type { CalendarPort } from "@ohmail/app-logic/calendar";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";

/** A held repeating event, whole enough for the types; the real resolver runs on it. */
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
      start: { kind: "instant", value: "20261225T120000Z" },
      end: null,
      duration: null,
      startsAt: "2026-12-25T12:00:00Z",
      endsAt: null,
      occurrenceAt: null,
      repeat: { rules: ["FREQ=WEEKLY;COUNT=3"], added: [], excluded: [] },
      busy: false,
      private: false,
      organizer: null,
      myAnswer: null,
      heldBack: false,
      invitees: [],
      alarms: [],
      cut: false,
      writes: [],
      updatedAt: "2026-12-24T00:00:00Z",
    },
    waiting: null,
    refusal: null,
    refusedWriteId: null,
  };
}

function portWith(events: EventWithWrites[]): CalendarPort {
  return { events: () => events } as unknown as CalendarPort;
}

describe("an invitation notice for a repeating event opens the matching card", () => {
  it("derives the moment from the record when the notice carries no start", () => {
    const fragment = calendarNoticeFragment(portWith([heldEvent()]), "cedar", "UTC");
    expect(fragment).not.toBeNull();
    const route = routeOf(fragment as string);
    expect(route.sub).toBe("2026-12-25");
    expect(route.open).toBe("cedar@1798200000000");
  });

  it("keeps an explicit start authoritative and opens that occurrence", () => {
    const at = Date.UTC(2027, 0, 1, 12);
    const fragment = calendarNoticeFragment(portWith([heldEvent()]), "cedar", "UTC", at);
    expect(fragment).not.toBeNull();
    const route = routeOf(fragment as string);
    expect(route.sub).toBe("2027-01-01");
    expect(route.open).toBe(`cedar@${at}`);
  });
});
