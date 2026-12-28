import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/app-logic/calendar";
import type { CalendarTime } from "@ohmail/wire";
import { eventWhen } from "../../src/calendar/event-words.js";

const zones = intlZones();
const at = (value: string): CalendarTime => ({ kind: "instant", value });
const on = (value: string): CalendarTime => ({ kind: "date", value });

describe("eventWhen across new year", () => {
  it("names the end year of a timed invitation", () => {
    expect(
      eventWhen({ start: at("20261231T230000Z"), end: at("20270101T013000Z") }, "UTC", zones, "en"),
    ).toBe("Thu 31 Dec, 23:00–Fri, 1 Jan 2027, 01:30");
  });

  it("names the end year of a dated all-day invitation", () => {
    expect(eventWhen({ start: on("20261231"), end: on("20270103") }, "UTC", zones, "en", "dated")).toBe(
      "Thu 31 Dec–Sat, 2 Jan 2027",
    );
  });

  it("keeps same-year day endings unchanged", () => {
    expect(
      eventWhen({ start: at("20261227T230000Z"), end: at("20261228T013000Z") }, "UTC", zones, "en"),
    ).toBe("Sun 27 Dec, 23:00–Mon 28 Dec, 01:30");
  });
});
