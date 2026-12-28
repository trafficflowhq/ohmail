import { describe, expect, it } from "vitest";
import type { CalendarTime } from "@ohmail/wire";
import { sameTime } from "../../src/reader/invitation-change.js";

/**
 * THE SAME SAVED MOMENT written in several forms — with and without seconds, as UTC or as a named
 * offset — names one instant, and the core reads them to one canonical value. A stored copy written
 * another way must therefore not read as a change to save.
 */

const instant = (value: string): CalendarTime => ({ kind: "instant", value });

const savedMorning = instant("20261226T090000Z");

describe("the same stored moment in an invitation spelled another way", () => {
  it("holds for a moment written without seconds", () => {
    expect(sameTime(savedMorning, instant("20261226T0900Z"))).toBe(true);
  });

  it("holds for the same moment written with an offset one hour ahead", () => {
    expect(sameTime(savedMorning, instant("20261226T100000+0100"))).toBe(true);
  });

  it("still differs when the proposed moment is a second later", () => {
    expect(sameTime(savedMorning, instant("20261226T090001Z"))).toBe(false);
  });
});
