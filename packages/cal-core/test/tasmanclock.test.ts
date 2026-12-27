/**
 * A meeting written with a New Zealand or Australian clock (NZDT, NZST, AWST, ACST, ACDT) is a time on
 * another person's clock: it is not offered as the reader's own appointment, like AEST already is.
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

const antipodeanClocks = ["NZDT", "NZST", "AWST", "ACST", "ACDT"];

describe("A meeting timed in New Zealand or Australia", () => {
  for (const zone of antipodeanClocks) {
    it(`offers no appointment for a clock said in ${zone}`, () => {
      const r = read(`Meeting March 12, 2027 at 14:00 ${zone}`);
      expect(r.findings).toEqual([]);
      expect(r.askable).toEqual([]);
      expect(r.notOffered.map((x) => x.why)).toEqual(["other_zone"]);
    });
  }

  it("still reads the same meeting with no zone word", () => {
    const found = read("Meeting March 12, 2027 at 14:00");
    expect(found.findings.map((f) => f.key)).toEqual(["2027-03-12T14:00"]);
  });
});
