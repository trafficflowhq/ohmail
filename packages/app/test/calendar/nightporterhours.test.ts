import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/app-logic/calendar";
import type { CalendarTime } from "@ohmail/wire";
import { eventWhen } from "../../src/calendar/event-words.js";

const zones = intlZones();
const zone = "Europe/Zurich";

const at = (value: string): CalendarTime => ({ kind: "instant", value });

describe("eventWhen overnight across a clock change", () => {
  it("names the length a long autumn night held", () => {
    expect(
      eventWhen({ start: at("20261024T213000Z"), end: at("20261025T023000Z") }, zone, zones, "en", true),
    ).toBe("Sat 24 Oct, 23:30–Sun 25 Oct, 03:30 (5 hours)");
  });

  it("names the shorter length a spring-forward night held", () => {
    expect(
      eventWhen({ start: at("20260328T223000Z"), end: at("20260329T013000Z") }, zone, zones, "en", "dated"),
    ).toBe("Sat 28 Mar, 23:30–Sun 29 Mar, 03:30 (3 hours)");
  });

  it("leaves a plain overnight range without a clock change as it was", () => {
    expect(
      eventWhen({ start: at("20261023T213000Z"), end: at("20261024T013000Z") }, zone, zones, "en", true),
    ).toBe("Fri 23 Oct, 23:30–Sat 24 Oct, 03:30");
  });
});
