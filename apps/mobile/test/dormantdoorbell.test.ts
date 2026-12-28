/**
 * A widget's join can linger until the next refresh: a midnight meeting that has become all day, or one that has
 * lost both its end and its length, must offer no join anymore, as the publisher's own widget cell offers none.
 */
import { describe, expect, it, vi } from "vitest";
import { followWidget } from "../web/src/calendar-record";

const startMs = Date.UTC(2026, 10, 16);
const calendar = { id: "one", shown: true, access: "reader", defaultAlarms: [] };
const event = {
  id: "meet", calendarId: "one", uid: "meet", recurrenceId: "",
  thisAndFuture: false, sequence: 0, status: "confirmed", title: "Midnight call",
  place: "Room twelve", notes: "Renewal discussion", callLink: "https://meet.example/Room",
  start: { kind: "instant", value: "20261116T000000Z" },
  end: null, duration: "PT30M", startsAt: "2026-11-16T00:00:00.000Z",
  endsAt: "2026-11-16T00:30:00.000Z", occurrenceAt: null, repeat: null,
  busy: true, private: false, organizer: { address: "organizer", name: "Organizer" },
  myAnswer: "none", heldBack: false, invitees: [{ address: "guest" }],
  alarms: [{ minutesBefore: 10, method: "notice" }], writes: [], cut: false,
  updatedAt: "2026-11-16T00:00:00.000Z",
};

function mirrorWith(current: typeof event) {
  const entries = vi.fn((type: string) =>
    type === "calendar_event" ? [{ id: current.id, entity: current, seq: 1 }]
      : type === "calendar" ? [{ id: calendar.id, entity: calendar, seq: 1 }]
        : [],
  );
  return { entries, store: { entries } as unknown as Parameters<typeof followWidget>[3] };
}

/** One join tap, a minute before the start: refresh changes the mirror, then the tap decides. */
async function tapWith(change: () => void, store: Parameters<typeof followWidget>[3]) {
  const resolve = vi.fn(async () => ({ event: "meet", startMs }));
  const refresh = vi.fn(async () => change());
  const joined: string[] = [];
  const opened: string[] = [];
  const clock = vi.spyOn(Date, "now").mockReturnValue(startMs - 60_000);
  try {
    await followWidget("a".repeat(64) + "/j/meet/" + startMs, resolve, refresh, store, "UTC",
      (fragment) => opened.push(fragment), (href) => joined.push(href), () => true);
  } finally {
    clock.mockRestore();
  }
  return { joined, opened };
}

describe("a widget join when the meeting is no longer joinable", () => {
  it("stays silent when the midnight meeting becomes all day", async () => {
    const current = { ...event };
    const { store } = mirrorWith(current);
    const { joined, opened } = await tapWith(() => {
      Object.assign(current, {
        start: { kind: "date", value: "20261116" }, duration: `P${1}D`, end: null, endsAt: null,
      });
    }, store);
    expect(joined).toEqual([]);
    expect(opened).toEqual([]);
  });

  it("stays silent when the meeting keeps its time but loses its end and its length", async () => {
    const current = { ...event };
    const { store } = mirrorWith(current);
    const { joined, opened } = await tapWith(() => {
      Object.assign(current, { duration: null, end: null, endsAt: null });
    }, store);
    expect(joined).toEqual([]);
    expect(opened).toEqual([]);
  });

  it("joins once while the timed meeting stands", async () => {
    const current = { ...event };
    const { store } = mirrorWith(current);
    const { joined, opened } = await tapWith(() => {}, store);
    expect(joined).toEqual(["https://meet.example/Room"]);
    expect(opened).toEqual([]);
  });
});