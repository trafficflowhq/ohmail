/**
 * A QUEUED TAP WINS: while the first tap waits for its refresh, a second calendar tap supersedes it. The join and
 * the navigation of the old tap must then stay silent, judged by what the page itself holds as current.
 */
import { describe, expect, it, vi } from "vitest";
import { followWidget } from "../web/src/calendar-record";

const startMs = Date.UTC(2026, 10, 16, 9);
const calendar = { id: "one", shown: true, access: "reader", defaultAlarms: [] };
const event = {
  id: "meet", calendarId: "one", uid: "meet", recurrenceId: "",
  thisAndFuture: false, sequence: 0, status: "confirmed", title: "Budget meeting",
  place: "Room twelve", notes: "Renewal discussion", callLink: "https://meet.example/Room",
  start: { kind: "instant", value: "20261116T090000Z" },
  end: null, duration: "PT30M", startsAt: "2026-11-16T09:00:00.000Z",
  endsAt: "2026-11-16T09:30:00.000Z", occurrenceAt: null, repeat: null,
  busy: true, private: false, organizer: { address: "organizer", name: "Organizer" },
  myAnswer: "none", heldBack: false, invitees: [{ address: "guest" }],
  alarms: [{ minutesBefore: 10, method: "notice" }], writes: [], cut: false,
  updatedAt: "2026-11-16T08:00:00.000Z",
};

function mirror() {
  const entries = vi.fn((type: string) =>
    type === "calendar_event" ? [{ id: event.id, entity: event, seq: 1 }]
      : type === "calendar" ? [{ id: calendar.id, entity: calendar, seq: 1 }]
        : [],
  );
  return { entries, store: { entries } as unknown as Parameters<typeof followWidget>[3] };
}

describe("a superseded widget join", () => {
  it.each(["j", "e"])("stays silent when a queued tap arrived during the refresh, action %s", async (action) => {
    const { store } = mirror();
    const resolve = vi.fn(async () => ({ event: event.id, startMs }));
    let pending: string | null = null;
    const refresh = vi.fn(async () => {
      pending = "a".repeat(64) + "/d2026-12-28";
    });
    const joined: string[] = [];
    const opened: string[] = [];
    const generation = "a".repeat(64) + "/" + action + "/meet/" + startMs;
    const clock = vi.spyOn(Date, "now").mockReturnValue(startMs);
    try {
      await followWidget(generation, resolve, refresh, store, "UTC",
        (fragment) => opened.push(fragment), (href) => joined.push(href), () => pending === null);
    } finally {
      clock.mockRestore();
    }
    expect(joined).toEqual([]);
    expect(opened).toEqual([]);
  });

  it("joins once with no tap pending", async () => {
    const { store } = mirror();
    const resolve = vi.fn(async () => ({ event: event.id, startMs }));
    const refresh = vi.fn(async () => {});
    const joined: string[] = [];
    const opened: string[] = [];
    const generation = "a".repeat(64) + "/j/meet/" + startMs;
    const clock = vi.spyOn(Date, "now").mockReturnValue(startMs);
    try {
      await followWidget(generation, resolve, refresh, store, "UTC",
        (fragment) => opened.push(fragment), (href) => joined.push(href), () => true);
    } finally {
      clock.mockRestore();
    }
    expect(joined).toEqual(["https://meet.example/Room"]);
    expect(opened).toEqual([]);
  });
});