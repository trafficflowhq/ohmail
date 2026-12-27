/**
 * Google may write a timestamp or an impossible day into the date field of a timed event. Only a
 * readable day there wins; anything else the event keeps the moment its dateTime names.
 */
import { intlZones, instant, plainDate } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { googleTimeOf } from "../src/google/convert.js";

const ZONES = intlZones();

describe("a timed event beside a timestamp in the date field", () => {
  it("keeps the moment when the date field holds a timestamp", () => {
    expect(googleTimeOf({ date: "2026-12-26T00:00:00Z", dateTime: "2026-12-26T10:00:00Z" }, ZONES)).toEqual(
      instant(1798279200000),
    );
  });

  it("keeps the moment when the date field names an impossible day", () => {
    expect(googleTimeOf({ date: "2026-02-30", dateTime: "2026-12-26T10:00:00Z" }, ZONES)).toEqual(
      instant(1798279200000),
    );
  });

  it("still takes a readable day from the date field beside a dateTime", () => {
    expect(googleTimeOf({ date: "2026-12-25", dateTime: "2026-12-26T10:00:00Z" }, ZONES)).toEqual(
      plainDate(2026, 12, 25),
    );
  });
});
