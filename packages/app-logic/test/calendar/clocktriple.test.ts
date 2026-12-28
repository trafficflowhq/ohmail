/**
 * The series step parses a stored time once and reuses it while the stored triple is untouched;
 * a changed zone is parsed again, and everything else comes back the same.
 */
import { describe, expect, it, vi } from "vitest";
import { eventTimeOf } from "@ohmail/cal-core";
import type { CalendarEventRecord } from "@ohmail/wire";
import { seriesOfRecords } from "../../src/calendar/records.js";

vi.mock("@ohmail/cal-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/cal-core")>();
  return { ...actual, eventTimeOf: vi.fn(actual.eventTimeOf) };
});

const ZURICH = "Europe/Zurich";
const UPDATED = "2026-11-01T08:00:00.000Z";

function event(id: string, over: Partial<CalendarEventRecord> = {}): CalendarEventRecord {
  return {
    id,
    calendarId: "cal-1",
    uid: `${id}@studio.test`,
    recurrenceId: "",
    thisAndFuture: false,
    sequence: 0,
    status: "confirmed",
    title: "Standup",
    notes: null,
    place: null,
    callLink: null,
    start: { kind: "zoned", value: "20261102T090000", zone: ZURICH },
    end: { kind: "zoned", value: "20261102T093000", zone: ZURICH },
    duration: null,
    startsAt: "2026-11-02T08:00:00.000Z",
    endsAt: "2026-11-23T08:30:00.000Z",
    occurrenceAt: null,
    repeat: null,
    busy: true,
    private: false,
    organizer: null,
    myAnswer: null,
    heldBack: false,
    invitees: [],
    alarms: [],
    cut: false,
    writes: [],
    updatedAt: UPDATED,
    ...over,
  };
}

const morningOf = () =>
  event("first", {
    start: { kind: "zoned", value: "20261102T080000", zone: ZURICH },
    end: { kind: "zoned", value: "20261102T083000", zone: ZURICH },
  });
const afternoonOf = () =>
  event("second", {
    start: { kind: "zoned", value: "20261102T090000", zone: ZURICH },
    end: { kind: "zoned", value: "20261102T093000", zone: ZURICH },
  });

const spy = vi.mocked(eventTimeOf);

describe("the series step parses each stored time once", () => {
  it("reuses the parsed time when the same records come back", () => {
    const [morning, afternoon] = [morningOf(), afternoonOf()];
    spy.mockClear();
    const firstBuild = seriesOfRecords([morning, afternoon]);
    expect(spy).toHaveBeenCalledTimes(4);
    const secondBuild = seriesOfRecords([morning, afternoon]);
    expect(spy).toHaveBeenCalledTimes(4);
    expect(secondBuild.series).toEqual(firstBuild.series);
    for (const r of [morning, afternoon]) {
      const s = secondBuild.series.find((x) => x.uid === r.uid)!;
      expect(secondBuild.recordOf(s.master!)).toBe(r);
      expect(secondBuild.masterOf(s.master!)).toBe(r);
    }
  });

  it("parses again when only the zone changes", () => {
    const [morning, afternoon] = [morningOf(), afternoonOf()];
    const firstBuild = seriesOfRecords([morning, afternoon]);
    const firstStart = firstBuild.series[0]!.master!.start;
    spy.mockClear();
    morning.start.zone = "Europe/London";
    const changed = seriesOfRecords([morning, afternoon]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(changed.series[0]!.master!.start).toEqual({ ...firstStart, tzid: "Europe/London" });
    expect(changed.series[1]).toEqual(firstBuild.series[1]);
  });
});
