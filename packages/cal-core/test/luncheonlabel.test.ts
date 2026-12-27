/**
 * A meeting time written as a word clock on the line after the day ("Time: noon") must be found,
 * exactly as the numeric clock on that line ("Time: 14:00") is.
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

describe("A word clock written on the line after the day", () => {
  it("reads a meeting time written as noon", () => {
    expect(keys("Meeting March 12, 2027\nTime: noon")).toEqual(["2027-03-12T12:00"]);
  });

  it("reads a meeting time written as midday", () => {
    expect(keys("Meeting March 12, 2027\nTime: midday")).toEqual(["2027-03-12T12:00"]);
  });

  it("still reads the numeric clock on that line", () => {
    expect(keys("Meeting March 12, 2027\nTime: 14:00")).toEqual(["2027-03-12T14:00"]);
  });
});
