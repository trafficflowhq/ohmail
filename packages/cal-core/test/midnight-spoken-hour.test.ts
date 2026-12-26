/** A spoken midnight ("12 o'clock am") keeps midnight; the plain "12 o'clock" stays noon. */
import { describe, expect, it } from "vitest";
import { readFound } from "../src/found/rules.js";
import type { FoundLanguage, FoundReading } from "../src/found/types.js";
import { intlZones } from "../src/time/zones.js";

const zones = intlZones();

const read = (language: FoundLanguage, body: string): FoundReading =>
  readFound(
    {
      subject: "",
      body,
      sentAt: { kind: "instant", epochMs: Date.parse("2026-11-10T08:00:00Z") },
      language,
      place: "ohbox",
    },
    {
      zone: "Europe/Zurich",
      now: { kind: "instant", epochMs: Date.parse("2026-11-10T09:00:00Z") },
      zones,
    },
  );

const keys = (r: FoundReading): readonly string[] => r.findings.map((f) => f.key);

describe("the midnight an English letter speaks", () => {
  for (const words of ["12 o'clock am", "12 o'clock a.m."]) {
    it(`keeps midnight in "Saturday at ${words}"`, () => {
      expect(keys(read("en", `Saturday at ${words}`))).toEqual(["2026-11-14T00:00"]);
    });
  }

  it('keeps noon in the plain "Saturday at 12 o\'clock"', () => {
    expect(keys(read("en", "Saturday at 12 o'clock"))).toEqual(["2026-11-14T12:00"]);
  });
});
