import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/app-logic/calendar";
import type { CalendarTime } from "@ohmail/wire";
import { eventWhen } from "../../src/calendar/event-words.js";

const zones = intlZones();
const at = (value: string): CalendarTime => ({ kind: "instant", value });

describe("eventWhen at a point in time", () => {
  it("names a start alone with no invented end, dated", () => {
    expect(eventWhen({ start: at("20261226T090000Z") }, "UTC", zones, "en", "dated")).toBe(
      "Sat 26 Dec, 09:00",
    );
  });

  it("names a start alone as just its clock", () => {
    expect(eventWhen({ start: at("20261226T090000Z") }, "UTC", zones, "en", true)).toBe("09:00");
  });

  it("names a start with an equal end the same way, dated", () => {
    expect(
      eventWhen({ start: at("20261226T090000Z"), end: at("20261226T090000Z") }, "UTC", zones, "en", "dated"),
    ).toBe("Sat 26 Dec, 09:00");
  });

  it("names a start with an equal end as just its clock", () => {
    expect(
      eventWhen({ start: at("20261226T090000Z"), end: at("20261226T090000Z") }, "UTC", zones, "en", true),
    ).toBe("09:00");
  });

  it("keeps the real repeated-hour range", () => {
    expect(
      eventWhen(
        { start: at("20261025T003000Z"), end: at("20261025T013000Z") },
        "Europe/Zurich",
        zones,
        "en",
        true,
      ),
    ).toBe("02:30–02:30 (1 hour)");
  });
});
