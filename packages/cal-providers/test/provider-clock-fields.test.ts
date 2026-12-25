/**
 * Clock fields a provider cannot really have must be refused at the door, not repaired into a
 * plausible moment: an offset past ±23 hours or ±59 minutes, and seconds past 60. Seconds 60 (a leap
 * second) stays allowed and keeps the treatment it has: the last second of the minute.
 */
import { floating, intlZones, plainDate, wall } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { googleTimeOf } from "../src/google/convert.js";
import { instantOfRfc3339 } from "../src/json-answers.js";

const ZONES = intlZones();
/** One in the morning, with these seconds and this offset. */
const at = (rest: string) => `2026-03-29${"T"}01:00:${rest}`;

describe("impossible clock fields", () => {
  const refused = [at("00+24:00"), at("00-00:60"), at("61Z"), at("99Z")];

  for (const value of refused) {
    it(`refuses ${value}`, () => {
      expect(instantOfRfc3339(value)).toBeNull();
      expect(googleTimeOf({ dateTime: value }, ZONES)).toBeNull();
    });
  }

  it("refuses a floating time with seconds past sixty", () => {
    expect(googleTimeOf({ dateTime: at("99") }, ZONES)).toBeNull();
    expect(googleTimeOf({ dateTime: at("61") }, ZONES)).toBeNull();
  });

  it("takes an unusual but valid offset", () => {
    const value = at("00+05:45");
    expect(instantOfRfc3339(value)).toBe(Date.parse(value));
  });

  it("keeps a leap second at the last second of its minute", () => {
    expect(instantOfRfc3339(at("60Z"))).toBe(instantOfRfc3339(at("59Z")));
    expect(googleTimeOf({ dateTime: at("60") }, ZONES)).toEqual(floating(wall(2026, 3, 29, 1, 0, 59)));
  });

  it("still takes an ordinary date", () => {
    expect(googleTimeOf({ date: "2026-03-29" }, ZONES)).toEqual(plainDate(2026, 3, 29));
  });
});
