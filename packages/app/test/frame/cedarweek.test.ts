/**
 * An invitation without a reminder timestamp opens the week at the day and occurrence the views show, once the
 * calendar's zones were read and the start stands by the wall time written in it.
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

const weekly = (): EventWithWrites => {
  const base = heldEvent();
  return {
    ...base,
    record: { ...base.record, repeat: { rules: ["FREQ=WEEKLY;COUNT=3"], added: [], excluded: [] } },
  };
};

describe("an invitation opened at the week without a reminder timestamp", () => {
  it("opens the sixteenth for a single meeting whose zone stayed unknown", () => {
    const read = portWith([heldEvent()], (id) => id === "cal-one");
    const fragment = calendarNoticeFragment(read, "cedar", "Europe/Zurich");
    expect(fragment).not.toBeNull();
    const route = routeOf(fragment as string);
    expect(route.place).toBe("week");
    expect(route.sub).toBe("2026-11-16");
    expect(route.open).toBe("cedar");
  });

  it("opens the same day and the occurrence of a weekly series, as with an explicit moment", () => {
    const read = portWith([weekly()], (id) => id === "cal-one");
    const plain = routeOf(calendarNoticeFragment(read, "cedar", "Europe/Zurich") as string);
    expect(plain.sub).toBe("2026-11-16");
    expect(plain.open).toBe("cedar@Customized Time Zone|20261116T0900|false");
    expect(plain).toEqual(
      routeOf(calendarNoticeFragment(read, "cedar", "Europe/Zurich", START_MS) as string),
    );
  });

  it("stays closed at a moment the occurrence does not have", () => {
    const read = portWith([heldEvent()], (id) => id === "cal-one");
    expect(calendarNoticeFragment(read, "cedar", "Europe/Zurich", START_MS - 10 * 60_000)).toBeNull();
  });
});
