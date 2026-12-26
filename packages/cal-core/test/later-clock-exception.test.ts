/**
 * When Zurich's clock falls back, two meetings an hour apart both show 02:30 on the clock. The
 * earlier one keeps the zoned reading as its id; the later one cannot: its zoned reading would
 * name the earlier moment, so its id is written as the moment itself.
 */
import { describe, expect, it } from "vitest";
import { readCalendar, zonesOf, type CalObject } from "../src/ical/calendar.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { changedOccurrence } from "../src/recur/occurrence.js";
import { occurrenceOf, seriesOf } from "../src/recur/series.js";
import { instantOf } from "../src/time/arith.js";
import { instant, type EventTime } from "../src/time/types.js";
import { intlZones } from "../src/time/zones.js";
import { oneEvent } from "./support.js";

const platform = intlZones();
const lateMs = Date.UTC(2026, 9, 25, 1, 30);
const earlyMs = Date.UTC(2026, 9, 25, 0, 30);

function read(lines: readonly string[]): CalObject {
  const result = readCalendar(oneEvent(lines), DEFAULT_LIMITS);
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return result.calendar;
}

/** The named day of the series as the changed occurrence, with the zones the series was read with. */
function day(want: EventTime) {
  const calendar = read([
    "DTSTART;TZID=Europe/Zurich:20261018T023000",
    "DURATION:PT15M",
    "RRULE:FREQ=WEEKLY;COUNT=2",
    "RDATE:20261025T013000Z",
  ]);
  const zones = zonesOf(calendar, platform);
  const found = occurrenceOf(seriesOf(calendar.events, zones)[0]!, want, zones);
  if (found === null) throw new Error("the series has no such day");
  return { found, changed: changedOccurrence(found, zones), zones };
}

describe("the id of the second meeting when the clock falls back", () => {
  it("keeps the later start's own moment as its id", () => {
    const { changed, zones } = day(instant(lateMs));
    expect(changed.recurrenceId).toEqual(instant(lateMs));
    expect(changed.start).toEqual(instant(lateMs));
    expect(changed.recurrenceId !== null ? instantOf(changed.recurrenceId, zones) : null).toEqual(
      instant(lateMs),
    );
  });

  it("keeps the earlier start's zoned id, which reads back to the earlier moment", () => {
    const { changed, zones } = day(instant(earlyMs));
    const id = changed.recurrenceId;
    expect(id).toMatchObject({ kind: "zoned", tzid: "Europe/Zurich" });
    if (id === null || id.kind !== "zoned") throw new Error("the id is not the zoned reading");
    expect([id.wall.hour, id.wall.minute]).toEqual([2, 30]);
    expect(instantOf(id, zones)).toEqual(instant(earlyMs));
  });
});
