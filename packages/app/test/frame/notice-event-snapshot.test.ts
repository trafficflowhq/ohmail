import { beforeEach, describe, expect, it, vi } from "vitest";
import { calendarNoticeFragment } from "../../src/frame/notice-route.js";
import type { CalendarPort } from "@ohmail/app-logic/calendar";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";

const zonesFixture = vi.hoisted(() => ({ offsetAt: () => 0 }));
const resolver = vi.hoisted(() => vi.fn());

vi.mock("@ohmail/app-logic/calendar/alerts", () => ({
  readerZones: () => zonesFixture,
  reminderOccurrence: resolver,
}));

/** A held event, whole enough for the types; the resolver is mocked, so only the id ever matters. */
function heldEvent(id: string): EventWithWrites {
  return {
    record: {
      id,
      calendarId: "cal-one",
      uid: `u-${id}`,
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
      updatedAt: "2026-12-24T00:00:00Z",
    },
    waiting: null,
    refusal: null,
    refusedWriteId: null,
  };
}

/** A port handing out the given arrays in order; the last one stays for later reads. */
function portOf(results: EventWithWrites[][]) {
  let reads = 0;
  const events = () => {
    let out = results[results.length - 1] as EventWithWrites[];
    if (reads < results.length) out = results[reads];
    reads += 1;
    return out;
  };
  return { events, reads: () => reads };
}

describe("a reminder opens through one calendar snapshot", () => {
  beforeEach(() => {
    resolver.mockReset();
  });

  it("reads the events once and hands the resolver the first array", () => {
    resolver.mockReturnValue(null);
    const held = [heldEvent("cedar")];
    const port = portOf([held, []]);
    expect(calendarNoticeFragment(port as unknown as CalendarPort, "cedar", "UTC", 0)).toBeNull();
    expect(resolver.mock.calls[0]?.[0]).toEqual(held);
    expect(resolver).toHaveBeenCalledTimes(1);
    expect(port.reads()).toBe(1);
  });

  it("refuses an id the calendar does not hold, without asking the resolver", () => {
    resolver.mockReturnValue({ day: "2026-12-25", open: "cedar@noon" });
    const port = portOf([[heldEvent("birch")]]);
    expect(calendarNoticeFragment(port as unknown as CalendarPort, "cedar", "UTC", 0)).toBeNull();
    expect(resolver).not.toHaveBeenCalled();
  });

  it("keeps the resolved occurrence's own day and open id in the fragment", () => {
    resolver.mockReturnValue({ day: "2026-12-25", open: "cedar@noon" });
    const port = portOf([[heldEvent("cedar")]]);
    const fragment = calendarNoticeFragment(port as unknown as CalendarPort, "cedar", "UTC", 0);
    expect(fragment).toContain("2026-12-25");
    expect(fragment).toContain("cedar%40noon");
  });
});
