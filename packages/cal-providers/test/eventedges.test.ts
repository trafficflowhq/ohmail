/**
 * Google may pad its date and clock fields with spaces or a tab. The padded strings name the same
 * day, moment and clock time as the plain ones, so the event keeps its time.
 */
import { floating, intlZones, instant, plainDate, wall } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { googleTimeOf } from "../src/google/convert.js";

const ZONES = intlZones();

describe("padded date and clock fields", () => {
  it("takes the day when the date field is padded with spaces", () => {
    expect(googleTimeOf({ date: " 2026-12-25 " }, ZONES)).toEqual(plainDate(2026, 12, 25));
  });

  it("takes the moment when the dateTime field is padded with spaces", () => {
    expect(googleTimeOf({ dateTime: " 2026-12-26T10:00:00Z " }, ZONES)).toEqual(instant(1798279200000));
  });

  it("takes a floating clock time when the dateTime field ends in a tab", () => {
    expect(googleTimeOf({ dateTime: "2026-12-26T10:00:00\t" }, ZONES)).toEqual(
      floating(wall(2026, 12, 26, 10, 0, 0)),
    );
  });

  it("keeps the day when a real date stands beside a dateTime", () => {
    expect(googleTimeOf({ date: "2026-12-25", dateTime: "2026-12-26T10:00:00Z" }, ZONES)).toEqual(
      plainDate(2026, 12, 25),
    );
  });
});
