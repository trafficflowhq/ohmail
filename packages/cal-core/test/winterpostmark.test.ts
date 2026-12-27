/**
 * Austrian month spellings: a letter that writes "Jän.", "Jaen." or "Feber" must still give its
 * date, exactly as the standard German spellings do.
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
      language: "de",
      place: "ohbox",
    },
    {
      zone: "Europe/Zurich",
      now: { kind: "instant", epochMs: Date.parse("2026-12-01T12:00Z") },
      zones,
    },
  );

const keys = (body: string): string[] => read(body).findings.map((f) => f.key);

describe("Austrian month names", () => {
  it("reads a date written with Jän.", () => {
    expect(keys("12. Jän. 2027 14:00 Uhr")).toEqual(["2027-01-12T14:00"]);
  });

  it("reads a date written with Jaen.", () => {
    expect(keys("12. Jaen. 2027 14:00 Uhr")).toEqual(["2027-01-12T14:00"]);
  });

  it("reads a date written with Feber", () => {
    expect(keys("12. Feber 2027 14:00 Uhr")).toEqual(["2027-02-12T14:00"]);
  });

  it("still reads the standard spelling Jänner", () => {
    expect(keys("12. Jänner 2027 14:00 Uhr")).toEqual(["2027-01-12T14:00"]);
  });
});
