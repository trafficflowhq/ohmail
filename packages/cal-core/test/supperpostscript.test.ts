/** A dotted or fullwidth-colon reply prefix keeps its old subject out of the suggestions. */
import { describe, expect, it } from "vitest";
import { readFound } from "@ohmail/cal-core/found/rules";
import { subjectTitle } from "@ohmail/cal-core/found/text";
import { intlZones } from "@ohmail/cal-core/time/zones";

const zones = intlZones();
const when = Date.UTC(2026, 10, 9, 10);

const read = (subject: string) =>
  readFound(
    { subject, body: "Thanks", sentAt: { kind: "instant", epochMs: when }, language: "en", place: "ohbox" },
    { zone: "Europe/Zurich", now: { kind: "instant", epochMs: when }, zones },
  );

describe("a dotted or fullwidth reply prefix no longer feeds its old subject to the suggestions", () => {
  for (const prefix of ["Antw.: ", "Re\uff1a"]) {
    it(`the marked prefix ${JSON.stringify(prefix.trimEnd())} keeps the old subject out`, () => {
      const subject = `${prefix}Dinner tomorrow at 19:30`;
      const r = read(subject);
      expect(r.findings).toEqual([]);
      expect(subjectTitle(subject, 80)).toBe("Dinner tomorrow at 19:30");
    });
  }

  it("the same subject without a mark still gives the proposal", () => {
    const r = read("Dinner tomorrow at 19:30");
    expect(r.findings.map((f) => f.key)).toEqual(["2026-11-10T19:30"]);
  });
});
