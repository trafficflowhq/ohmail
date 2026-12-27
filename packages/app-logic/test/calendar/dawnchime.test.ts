/**
 * A device that reports its zone as a bare signed offset ("+05:30") still gets its morning agenda: the record is
 * written with the offset encoded without its colon, so the phone's reader accepts it, and the summary names the
 * right instant. A named zone keeps its own name and the same instant.
 */
import { describe, expect, it, vi } from "vitest";
import { calendarReadsOf } from "../../src/calendar/alerts/index.js";
import { readerZones } from "../../src/calendar/spans/days.js";

const realZoneOptions = new Intl.DateTimeFormat().resolvedOptions();

function readsWithZone(zone: string) {
  const spy = vi
    .spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
    .mockImplementation(() => ({ ...realZoneOptions, timeZone: zone }) as Intl.ResolvedDateTimeFormatOptions);
  try {
    const zones = readerZones();
    return calendarReadsOf({
      liveScope: () => "mb-1",
      ownAddresses: () => [],
      suggestions: () => [],
      events: () => [],
      calendars: () => [],
      zone: () => zone,
      zones,
      showTitles: () => false,
      acts: [],
    });
  } finally {
    spy.mockRestore();
    readerZones();
  }
}

describe("the morning agenda under a numeric device zone", () => {
  it("hands a summary at nine in a device offset written with a colon", () => {
    const reads = readsWithZone("+05:30");
    const result = reads.summary?.("mb-1", Date.UTC(2026, 11, 27, 1), 540);

    expect(result?.zone).toBe("+05:30");
    expect(result?.summary?.atMs).toBe(Date.UTC(2026, 11, 27, 3, 30));
    expect(result?.summary?.agenda).toEqual([]);
  });

  it("hands the same summary under a named zone", () => {
    const reads = readsWithZone("Asia/Kolkata");
    const result = reads.summary?.("mb-1", Date.UTC(2026, 11, 27, 1), 540);

    expect(result?.zone).toBe("Asia/Kolkata");
    expect(result?.summary?.atMs).toBe(Date.UTC(2026, 11, 27, 3, 30));
  });
});
