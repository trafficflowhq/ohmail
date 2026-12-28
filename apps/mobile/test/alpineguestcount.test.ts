/**
 * A CalDAV calendar that does not auto-schedule cannot answer guests, so the phone's widget must not count
 * such an invitation as one to answer; with auto-schedule on it counts as before. The meeting stays listed.
 */
import { describe, expect, it, vi } from "vitest";
import { calendarChoicesOf } from "../web/src/engine-package";
import { snapshotFromMirror } from "../web/src/calendar-record";

const startMs = Date.UTC(2026, 10, 16, 9);
const event = {
  id: "meet", calendarId: "one", uid: "meet", recurrenceId: "",
  thisAndFuture: false, sequence: 0, status: "confirmed", title: "Budget meeting",
  place: null, notes: null, callLink: null,
  start: { kind: "instant", value: "20261116T090000Z" },
  end: null, duration: "PT30M", startsAt: "2026-11-16T09:00:00.000Z",
  endsAt: "2026-11-16T09:30:00.000Z", occurrenceAt: null, repeat: null,
  busy: true, private: false, organizer: { address: "host@example.test", name: "Host" },
  myAnswer: "none", heldBack: false, invitees: [],
  alarms: [{ minutesBefore: 10, method: "notice" }], writes: [], cut: false,
  updatedAt: "2026-11-16T08:00:00.000Z",
};
const connection = { id: "c1", provider: "caldav", status: "active" };

function mirror(autoSchedule: boolean) {
  const calendar = { id: "one", shown: true, access: "owner", connectionId: "c1", autoSchedule, defaultAlarms: [] };
  const entries = vi.fn((type: string) =>
    type === "calendar_event" ? [{ id: event.id, entity: event, seq: 1 }]
      : type === "calendar" ? [{ id: calendar.id, entity: calendar, seq: 1 }]
        : type === "calendar_connection" ? [{ id: connection.id, entity: connection, seq: 1 }]
          : [],
  );
  const store = { entries } as unknown as NonNullable<Parameters<typeof snapshotFromMirror>[0]>;
  return { entries, store };
}

const choices = calendarChoicesOf({ cal_alert: false }, { ohcalPhone: true });

describe("an invitation the calendar's connection cannot answer", () => {
  it("lists the meeting but asks for no answer when guest replies are not sent", () => {
    const { store } = mirror(false);
    const snapshot = snapshotFromMirror(store, "mb-1", "UTC", choices, startMs - 3_600_000);
    expect(snapshot).not.toBeNull();
    const row = snapshot!.days[0]!.events.find((e) => e.eventId === "meet");
    expect(row).toBeDefined();
    expect(row!.toAnswer).toBe(false);
    expect(snapshot!.toAnswer).toBe(0);
  });

  it("asks for the answer when guest replies are sent", () => {
    const { store } = mirror(true);
    const snapshot = snapshotFromMirror(store, "mb-1", "UTC", choices, startMs - 3_600_000);
    expect(snapshot).not.toBeNull();
    const row = snapshot!.days[0]!.events.find((e) => e.eventId === "meet");
    expect(row).toBeDefined();
    expect(row!.toAnswer).toBe(true);
    expect(snapshot!.toAnswer).toBe(1);
  });
});