/**
 * A colon after the day does not end the month-first date: only a colon joined to the day and to two
 * minute digits ("21:30") rules the day out. Each sentence is read as a letter sent and read at the
 * same instant, Sunday 15 November 2026 at 10:00 in Zurich.
 */
import { describe, expect, it } from "vitest";
import { readFound } from "@ohmail/cal-core/found/rules";
import type { FoundReading } from "@ohmail/cal-core/found/types";
import { intlZones } from "@ohmail/cal-core/time/zones";

const zones = intlZones();
const at = Date.UTC(2026, 10, 15, 10);

const read = (body: string): FoundReading =>
  readFound(
    { subject: "", body, sentAt: { kind: "instant", epochMs: at }, language: "en", place: "ohbox" },
    { zone: "Europe/Zurich", now: { kind: "instant", epochMs: at }, zones },
  );

describe("a colon after a month-first day", () => {
  it("Meeting November 21: 10:00 am gives one finding", () => {
    const found = read("Meeting November 21: 10:00 am").findings;
    expect(found).toHaveLength(1);
    expect(found[0]!.key).toBe("2026-11-21T10:00");
  });

  it("Meeting November 21st: 3pm gives one finding", () => {
    const found = read("Meeting November 21st: 3pm").findings;
    expect(found).toHaveLength(1);
    expect(found[0]!.key).toBe("2026-11-21T15:00");
  });

  it("Meeting November 21:30 stays without a finding and without a bare_date refusal", () => {
    const r = read("Meeting November 21:30");
    expect(r.findings).toHaveLength(0);
    expect(r.notOffered.some((x) => x.why === "bare_date")).toBe(false);
  });
});
