import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/app-logic/calendar";
import type { CalendarTime } from "@ohmail/wire";
import { eventWhen } from "../../src/calendar/event-words.js";

const zone = "Europe/Zurich";
const zones = intlZones();

const at = (value: string): CalendarTime => ({ kind: "instant", value });

describe("eventWhen over a folded night", () => {
  it("names a folded same-day range with the length it really took", () => {
    expect(
      eventWhen({ start: at("20261025T003000Z"), end: at("20261025T011500Z") }, zone, zones, "en", "dated"),
    ).toBe("Sun 25 Oct, 02:30–02:15 (45 minutes)");
  });

  it("names a folded hour that ends on its start's reading", () => {
    expect(
      eventWhen({ start: at("20261025T003000Z"), end: at("20261025T013000Z") }, zone, zones, "en", true),
    ).toBe("02:30–02:30 (1 hour)");
  });

  it("leaves a plain range before the fold as it was", () => {
    expect(
      eventWhen({ start: at("20261025T003000Z"), end: at("20261025T004500Z") }, zone, zones, "en", true),
    ).toBe("02:30–02:45");
  });
});
