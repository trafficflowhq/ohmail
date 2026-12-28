import { describe, expect, it, vi } from "vitest";
import { formattedFields, zonedFields } from "../src/zone.js";

/**
 * A STEADY OFFSET. A bare signed HH:MM zone names one offset that never changes: no transition can
 * fall inside it, so the day bucket for the epoch — one key, probed once — answers every instant.
 * Four instants spanning months still equal the platform's reading and still cost two probes; a
 * named zone keeps its per-hour reading around its spring switch.
 */

const DAY_MS = 86_400_000;
const FIRST = Date.parse("2026-01-01T19:00:00Z");
const INSTANTS = [0, 1, 90, 240].map((days) => new Date(FIRST + days * DAY_MS));

function expectSteady(zone: string): void {
  const wanted = INSTANTS.map((d) => formattedFields(d, zone));
  const spy = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
  try {
    INSTANTS.forEach((d, i) => {
      expect(zonedFields(d, zone), d.toISOString()).toEqual(wanted[i]);
    });
    expect(spy.mock.calls.length).toBe(2);
  } finally {
    spy.mockRestore();
  }
}

describe("a fixed offset is read once", () => {
  it("an eastern bare offset reads four instants with two probes", () => {
    expectSteady("+05:30");
  });

  it("a western bare offset reads the same instants with two probes", () => {
    expectSteady("-03:30");
  });

  it("a named zone still reads each hour as formatToParts does", () => {
    // The spring switch falls at 01:00 UTC in Zurich, inside the day's first hour.
    const before = new Date("2026-03-29T00:55:00Z");
    const after = new Date("2026-03-29T01:05:00Z");
    const zone = "Europe/Zurich";
    expect(zonedFields(before, zone)).toEqual(formattedFields(before, zone));
    expect(zonedFields(after, zone)).toEqual(formattedFields(after, zone));
  });
});