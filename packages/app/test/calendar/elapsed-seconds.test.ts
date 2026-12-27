import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/app-logic/calendar";
import type { CalendarTime } from "@ohmail/wire";
import { eventWhen } from "../../src/calendar/event-words.js";

const zone = "Europe/Zurich";
const zones = intlZones();
const at = (value: string): CalendarTime => ({ kind: "instant", value });
const joined = new Intl.ListFormat("en", { type: "unit" }).format(["45 minutes", "10 seconds"]);

describe("eventWhen names a length down to the second", () => {
  it("keeps the seconds of a folded range", () => {
    expect(
      eventWhen({ start: at("20261025T003010Z"), end: at("20261025T011520Z") }, zone, zones, "en", true),
    ).toBe(`02:30–02:15 (${joined})`);
  });

  it("names a length under a minute", () => {
    expect(
      eventWhen({ start: at("20261227T090010Z"), end: at("20261227T090050Z") }, zone, zones, "en", true),
    ).toBe("10:00–10:00 (40 seconds)");
  });

  it("still says a whole hour without seconds", () => {
    expect(
      eventWhen({ start: at("20261025T003000Z"), end: at("20261025T013000Z") }, zone, zones, "en", true),
    ).toBe("02:30–02:30 (1 hour)");
  });
});
