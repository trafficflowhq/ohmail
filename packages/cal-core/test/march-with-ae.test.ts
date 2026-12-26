/**
 * German month names typed without their umlaut: a letter that writes "Maerz" or "Jaenner" must
 * still give its date, exactly as the umlaut spelling does.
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
      sentAt: { kind: "instant", epochMs: Date.parse("2026-11-10T08:00:00Z") },
      language: "de",
      place: "ohbox",
    },
    {
      zone: "Europe/Zurich",
      now: { kind: "instant", epochMs: Date.parse("2026-11-10T09:00:00Z") },
      zones,
    },
  );

const keys = (body: string): string[] => read(body).findings.map((f) => f.key);

describe("German month names without the umlaut", () => {
  it("reads a date written with Maerz", () => {
    expect(keys("am 21. Maerz 2027 um 19:30")).toEqual(["2027-03-21T19:30"]);
  });

  it("reads a date written with Jaenner", () => {
    expect(keys("am 21. Jaenner 2027 um 19:30")).toEqual(["2027-01-21T19:30"]);
  });

  it("still reads the umlaut spelling Maerz replaces", () => {
    expect(keys("am 21. März 2027 um 19:30")).toEqual(["2027-03-21T19:30"]);
  });
});
