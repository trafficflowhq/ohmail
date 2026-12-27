/**
 * A meeting declined by mail stops ringing and refuses the widget's tap: the answer the provider mailed is
 * the answer the reader gave, for the alerts ahead and for the fragment a stale widget tap resolves to.
 */
import { describe, expect, it, vi } from "vitest";
import { calendarChoicesOf } from "../web/src/engine-package";
import { snapshotFromMirror, widgetEventFragment } from "../web/src/calendar-record";

const startMs = Date.UTC(2026, 10, 16, 9);
const calendar = { id: "one", shown: true, access: "reader", defaultAlarms: [] };
const event = {
  id: "meet", calendarId: "one", uid: "meet", recurrenceId: "",
  thisAndFuture: false, sequence: 0, status: "confirmed", title: "Budget meeting",
  place: "Room twelve", notes: "Renewal discussion", callLink: null,
  start: { kind: "instant", value: "20261116T090000Z" },
  end: null, duration: "PT30M", startsAt: "2026-11-16T09:00:00.000Z",
  endsAt: "2026-11-16T09:30:00.000Z", occurrenceAt: null, repeat: null,
  busy: true, private: false, organizer: { address: "organizer", name: "Organizer" },
  myAnswer: "none", mailAnswer: "declined", heldBack: false, invitees: [{ address: "guest" }],
  alarms: [{ minutesBefore: 10, method: "notice" }], writes: [], cut: false,
  updatedAt: "2026-11-16T08:00:00.000Z",
};

function mirror(myAnswer: string | null) {
  const record = { ...event, myAnswer };
  const entries = vi.fn((type: string) =>
    type === "calendar_event" ? [{ id: record.id, entity: record, seq: 1 }]
      : type === "calendar" ? [{ id: calendar.id, entity: calendar, seq: 1 }]
        : [],
  );
  const store = { entries } as unknown as NonNullable<Parameters<typeof snapshotFromMirror>[0]>;
  return { entries, store };
}

const choices = calendarChoicesOf({ cal_alert: true }, { ohcalPhone: true });

describe("a meeting declined by mail", () => {
  it.each([
    ["no answer", null],
    ["the word none", "none"],
  ])("rings nothing and refuses the tap when the reader has %s", (_label, myAnswer) => {
    const { store } = mirror(myAnswer);
    const snapshot = snapshotFromMirror(store, "mb-1", "UTC", choices, startMs - 3_600_000);
    expect(snapshot).not.toBeNull();
    expect(snapshot!.days[0]!.events).toEqual([]);
    expect(snapshot!.alerts).toEqual([]);
    expect(widgetEventFragment(store, "UTC", { event: "meet", startMs })).toBeNull();
  });

  it("keeps the meeting and its alarm when the provider's acceptance stands", () => {
    const { store } = mirror("accepted");
    const snapshot = snapshotFromMirror(store, "mb-1", "UTC", choices, startMs - 3_600_000);
    expect(snapshot).not.toBeNull();
    expect(snapshot!.days[0]!.events).toHaveLength(1);
    expect(snapshot!.alerts).toHaveLength(1);
    expect(snapshot!.alerts[0]!.atMs).toBe(startMs - 600_000);
    expect(widgetEventFragment(store, "UTC", { event: "meet", startMs })).toBe("#/cal/day/2026-11-16/e/meet");
  });
});