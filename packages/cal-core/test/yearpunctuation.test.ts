/**
 * The year before a colon is still a year: in "March 12, 2028: 14:00" the four digits after the
 * day name the year, and the colon belongs to the walk that follows, not to the year.
 */
import { describe, expect, it } from "vitest";
import { readFound } from "../src/found/rules.js";
import type { FoundReading } from "../src/found/types.js";
import { intlZones } from "../src/time/zones.js";

const zones = intlZones();

const read = (body: string): FoundReading =>
  readFound(
    {
      subject: "",
      body,
      sentAt: { kind: "instant", epochMs: Date.parse("2026-12-01T12:00Z") },
      language: "en",
      place: "ohbox",
    },
    {
      zone: "Europe/Zurich",
      now: { kind: "instant", epochMs: Date.parse("2026-12-01T12:00Z") },
      zones,
    },
  );

const keys = (body: string): string[] => read(body).findings.map((f) => f.key);

describe("the printed year before a colon", () => {
  it("keeps the year in March 12, 2028: 14:00", () => {
    expect(keys("March 12, 2028: 14:00")).toEqual(["2028-03-12T14:00"]);
  });

  it("keeps the year in 12 March 2028: 14:00", () => {
    expect(keys("12 March 2028: 14:00")).toEqual(["2028-03-12T14:00"]);
  });

  it("still reads 12 March 2028 14:00 without the colon", () => {
    expect(keys("12 March 2028 14:00")).toEqual(["2028-03-12T14:00"]);
  });
});
