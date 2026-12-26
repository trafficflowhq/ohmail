import { describe, expect, it, vi } from "vitest";
import { formattedFields, zonedFields } from "../src/zone.js";

/**
 * A reader on UTC must not pay for a single `formatToParts` call: the wall clock of a UTC instant
 * is the instant itself, so `zonedFields` answers offset zero without any Intl round trip. The
 * results must still equal what the platform formats, and every other zone keeps its offset read.
 */

describe("zonedFields for a reader on UTC", () => {
  it("answers a draw of UTC instants without calling formatToParts", () => {
    const instants = [
      new Date("1969-12-31T23:59:59.999Z"),
      new Date("2024-02-29T00:00:00Z"),
      new Date("2026-12-26T12:25:00Z"),
      new Date("2027-01-01T00:00:01Z"),
    ];
    const reference = instants.map((d) => formattedFields(d, "UTC"));
    const spy = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
    try {
      for (let i = 0; i < instants.length; i++) {
        expect(zonedFields(instants[i], "UTC"), instants[i].toISOString()).toEqual(reference[i]);
      }
      expect(spy.mock.calls.length).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  it("still shifts the wall clock for a zone with an offset", () => {
    const f = zonedFields(new Date("2026-12-26T12:25:00Z"), "Asia/Kathmandu");
    expect(f.hour).toBe(18);
    expect(f.minute).toBe(10);
  });
});