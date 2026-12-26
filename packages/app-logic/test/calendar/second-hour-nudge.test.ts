import { describe, expect, it } from "vitest";
import { instant, intlZones } from "@ohmail/cal-core";

import { reschedule } from "../../src/calendar/reschedule.js";

const zones = intlZones();
const ZURICH = "Europe/Zurich";

describe("a nudge inside the second hour repeated in Zurich", () => {
  it("moves forward and back on the moment, not on the repeated wall clock", () => {
    const start = instant(Date.UTC(2026, 9, 25, 1, 20));
    const end = instant(Date.UTC(2026, 9, 25, 1, 30));
    expect(reschedule(start, end, 0, 15, ZURICH, zones)).toEqual({
      start: { kind: "instant", value: "20261025T013500Z" },
      end: { kind: "instant", value: "20261025T014500Z" },
    });
    expect(reschedule(start, end, 0, -15, ZURICH, zones)).toEqual({
      start: { kind: "instant", value: "20261025T010500Z" },
      end: { kind: "instant", value: "20261025T011500Z" },
    });
  });

  it("keeps the first pass of that hour moving by the plain quarter hours", () => {
    const start = instant(Date.UTC(2026, 9, 25, 0, 20));
    const end = instant(Date.UTC(2026, 9, 25, 0, 30));
    expect(reschedule(start, end, 0, 15, ZURICH, zones)).toEqual({
      start: { kind: "instant", value: "20261025T003500Z" },
      end: { kind: "instant", value: "20261025T004500Z" },
    });
  });

  it("moves an event kept in another zone by the moment too", () => {
    const at = (minute: number) =>
      ({
        kind: "zoned",
        tzid: "UTC",
        wall: { year: 2026, month: 10, day: 25, hour: 1, minute, second: 0 },
      }) as const;
    expect(reschedule(at(20), at(30), 0, 15, ZURICH, zones)?.start.value).toContain("20261025T013500");
    expect(reschedule(at(20), at(30), 0, -15, ZURICH, zones)?.start.value).toContain("20261025T010500");
  });
});
