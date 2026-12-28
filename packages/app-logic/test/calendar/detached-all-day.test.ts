/**
 * A timed meeting moved to all day, with only the changed record on the device: the stored key still names its
 * occurrence — read as a moment when the record's own day kind cannot — and the back reference finds the record.
 */
import { describe, expect, it } from "vitest";
import { expandAll, intlZones } from "@ohmail/cal-core";
import { seriesOfRecords } from "../../src/calendar/records.js";
import { event } from "./invitations/fixtures.js";

const zones = intlZones();

/** One changed record alone on the device: a whole-day event standing under the old timed day's key. */
function detached(hour: number) {
  const record = event("course", "20261117", {
    recurrenceId: String(Date.UTC(2026, 10, 16, hour)),
    start: { kind: "date", value: "20261117" },
    end: { kind: "date", value: "20261118" },
  });
  const made = seriesOfRecords([record]);
  const expansion = expandAll(
    made.series,
    { startMs: Date.UTC(2026, 10, 17), endMs: Date.UTC(2026, 10, 18), viewerZone: "Etc/UTC" },
    zones,
  );
  return { made, record, occurrences: expansion.occurrences };
}

describe("a changed record whose series' master never loaded", () => {
  it("keeps the occurrence of a morning key read as the moment it names", () => {
    const { occurrences } = detached(9);
    const [first] = occurrences;
    expect(occurrences).toHaveLength(1);
    expect(first?.key).toEqual({ kind: "instant", epochMs: Date.UTC(2026, 10, 16, 9) });
    expect(first?.start).toEqual({ kind: "date", year: 2026, month: 11, day: 17 });
  });

  it("leads the morning key back to the record it changed", () => {
    const { made, record, occurrences } = detached(9);
    const [first] = occurrences;
    expect(first && made.recordOf(first.event)).toBe(record);
  });

  it("keeps a midnight key a day key", () => {
    const { occurrences } = detached(0);
    const [first] = occurrences;
    expect(occurrences).toHaveLength(1);
    expect(first?.key).toEqual({ kind: "date", date: { kind: "date", year: 2026, month: 11, day: 16 } });
  });
});
