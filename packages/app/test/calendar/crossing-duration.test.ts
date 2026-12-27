import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/app-logic/calendar";
import type { CalendarTime } from "@ohmail/wire";
import { eventWhen } from "../../src/calendar/event-words.js";

const zone = "Europe/Zurich";
const zones = intlZones();

const at = (value: string): CalendarTime => ({ kind: "instant", value });

describe("eventWhen across a clock change", () => {
  it("names the length a folded morning really held", () => {
    expect(
      eventWhen({ start: at("20261025T001500Z"), end: at("20261025T014500Z") }, zone, zones, "en", true),
    ).toBe("02:15–02:45 (1 hour, 30 minutes)");
  });

  it("names the length a skipped hour really held", () => {
    expect(
      eventWhen({ start: at("20260329T003000Z"), end: at("20260329T013000Z") }, zone, zones, "en", true),
    ).toBe("01:30–03:30 (1 hour)");
  });

  it("leaves a plain range before the fold as it was", () => {
    expect(
      eventWhen({ start: at("20261025T001500Z"), end: at("20261025T004500Z") }, zone, zones, "en", true),
    ).toBe("02:15–02:45");
  });
});
