/**
 * Some odd servers write the date and the clock time of an appointment with a space instead of the
 * T between them. The moment must be kept for those, and stay the same for the usual T form.
 */
import { intlZones, instant } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { googleTimeOf } from "../src/google/convert.js";

const ZONES = intlZones();
const AT = instant(Date.UTC(2026, 11, 26, 4, 45));

describe("a space between the date and the time", () => {
  it("keeps the appointment when a space separates date and time", () => {
    expect(googleTimeOf({ dateTime: "2026-12-26 10:30:00+05:45" }, ZONES)).toEqual(AT);
  });

  it("gives the same moment for the T form of the same time", () => {
    expect(googleTimeOf({ dateTime: "2026-12-26T10:30:00+05:45" }, ZONES)).toEqual(AT);
  });
});
