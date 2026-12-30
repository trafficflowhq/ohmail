/**
 * ONE TAP ON THE WIDGET'S EVENT LINK: the expiry check and the fragment share a single occurrence lookup, so each
 * mirror table is read once per tap, and the fragment opened is the one the record builder draws.
 */
import { describe, expect, it, vi } from "vitest";
import { followWidget, widgetEventFragment } from "../web/src/calendar-record";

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
  const store = { entries } as unknown as Parameters<typeof followWidget>[3];
  return { entries, store };
}

describe("a tap on the widget's event link", () => {
  it("opens the event with one refresh, two resolves and one read of each table", async () => {
    const { entries, store } = mirror();
    const resolve = vi.fn(async () => ({ event: event.id, startMs }));
    const refresh = vi.fn(async () => {});
    const opened: string[] = [];
    const generation = "a".repeat(64) + "/e/" + event.id + "/" + startMs;
    const clock = vi.spyOn(Date, "now").mockReturnValue(startMs);
    try {
      await followWidget(generation, resolve, refresh, store, "UTC", (fragment) => opened.push(fragment));
    } finally {
      clock.mockRestore();
    }
    expect(opened).toEqual(["#/cal/day/2026-11-16/e/meet"]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledTimes(2);
    const read = (type: string) => entries.mock.calls.filter(([kind]) => kind === type).length;
    expect(read("calendar_event")).toBe(1);
    expect(read("calendar")).toBe(1);
    expect(widgetEventFragment(store, "UTC", { event: event.id, startMs })).toBe(opened[0]);
  });

  it("opens nothing for an occurrence whose half hour has passed, reading each table once", async () => {
    const { entries, store } = mirror();
    const resolve = vi.fn(async () => ({ event: event.id, startMs }));
    const refresh = vi.fn(async () => {});
    const opened: string[] = [];
    const generation = "a".repeat(64) + "/e/" + event.id + "/" + startMs;
    const clock = vi.spyOn(Date, "now").mockReturnValue(startMs + 1800001);
    try {
      await followWidget(generation, resolve, refresh, store, "UTC", (fragment) => opened.push(fragment));
    } finally {
      clock.mockRestore();
    }
    expect(opened).toEqual([]);
    const read = (type: string) => entries.mock.calls.filter(([kind]) => kind === type).length;
    expect(read("calendar_event")).toBe(1);
    expect(read("calendar")).toBe(1);
  });
});
describe("a reminder after the calendar refreshes", () => {
  const selection = "a".repeat(64) + "/r/" + "b".repeat(64) + "/" + startMs;
  const target = { event: event.id, startMs };

  it("opens the meeting even after its half hour", async () => {
    const opened = vi.fn();
    await followWidget(selection, async () => target, async () => {}, mirror().store, "UTC", opened);
    expect(opened).toHaveBeenCalledWith("#/cal/day/2026-11-16/e/meet");
  });

  it("opens the local day for a busy or missing occurrence, and nothing after losing admission", async () => {
    for (const fresh of [{ event: null, startMs }, { event: "gone", startMs }, null]) {
      const opened = vi.fn();
      const resolve = vi.fn().mockResolvedValueOnce(target).mockResolvedValueOnce(fresh);
      await followWidget(selection, resolve, async () => {}, mirror().store, "Pacific/Honolulu", opened);
      expect(resolve).toHaveBeenCalledTimes(2);
      expect(opened.mock.calls).toEqual(fresh ? [["#/cal/day/2026-11-15"]] : []);
    }
  });
});
