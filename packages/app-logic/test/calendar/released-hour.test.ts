import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { CalendarEventRecord } from "@ohmail/wire";
import { occurrencesIn } from "../../src/calendar/window.js";
import { OWN, ZURICH, calendarOf, invitation } from "./invitations/fixtures.js";

const zones = intlZones();

const expand = (over: Partial<CalendarEventRecord>) => {
  const record = invitation("busy-meeting", "20261116", {
    hideAttendee: OWN,
    hiddenOccurrences: [""],
    busy: true,
    ...over,
  });
  return occurrencesIn({
    events: [{ record, waiting: null, refusal: null, refusedWriteId: null }],
    calendars: [calendarOf()],
    query: {
      from: { year: 2026, month: 11, day: 16 },
      to: { year: 2026, month: 11, day: 16 },
    },
    zone: ZURICH,
    zones,
  });
};

describe("a hidden invitation lets its hour go free", () => {
  it("a cancelled hidden meeting holds no busy time", () => {
    const result = expand({ status: "cancelled" });
    expect(result.shown).toEqual([]);
    expect(result.hiddenBusy).toEqual([]);
  });

  it("a declined hidden meeting holds no busy time", () => {
    const result = expand({ myAnswer: "declined" });
    expect(result.shown).toEqual([]);
    expect(result.hiddenBusy).toEqual([]);
  });

  it("an accepted hidden meeting still holds its busy time", () => {
    const result = expand({ myAnswer: "accepted" });
    expect(result.shown).toEqual([]);
    expect(result.hiddenBusy).toHaveLength(1);
    expect(result.hiddenBusy[0]!.id).toBe("busy-meeting");
  });
});
