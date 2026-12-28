/** A floating series keeps its full hour when an added date names a moment: the end follows the start's own clock. */
import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, expandSeries, intlZones, readCalendar, seriesOf } from "../src/index.js";
import { oneEvent } from "./support.js";

const zones = intlZones();
const window = {
  startMs: Date.UTC(2027, 0, 2, 9, 15),
  endMs: Date.UTC(2027, 0, 2, 9, 30),
  viewerZone: "Etc/UTC",
};

function expandOver(eventLines: readonly string[]): ReturnType<typeof expandSeries>["occurrences"] {
  const read = readCalendar(oneEvent(eventLines), DEFAULT_LIMITS);
  if (!read.ok) throw new Error(`read failed: ${read.reason}`);
  const [series] = seriesOf(read.calendar.events, zones, DEFAULT_LIMITS);
  if (series === undefined) throw new Error("no series found");
  return expandSeries(series, window, zones).occurrences;
}

describe("a borrowed hour of a floating series", () => {
  it("ends an added date written in UTC a full hour after its start", () => {
    const found = expandOver(["DTSTART:20270101T090000", "DTEND:20270101T100000", "RDATE:20270102T090000Z"]);
    expect(found).toHaveLength(1);
    expect(found[0]!.end).toEqual({ kind: "instant", epochMs: Date.UTC(2027, 0, 2, 10) });
  });

  it("ends an added date without a zone a full hour after its floating start", () => {
    const found = expandOver(["DTSTART:20270101T090000", "DTEND:20270101T100000", "RDATE:20270102T090000"]);
    expect(found).toHaveLength(1);
    const end = found[0]!.end;
    expect(end.kind).toBe("floating");
    if (end.kind !== "floating") return;
    expect(end.wall.hour).toBe(10);
    expect(end.wall.minute).toBe(0);
  });
});
