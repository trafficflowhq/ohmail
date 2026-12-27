import { describe, expect, it } from "vitest";
import { instant, intlZones, type EventTime } from "@ohmail/cal-core";
import { agendaDays, monthWeeks } from "../../../src/calendar/spans/index.js";

const zones = intlZones();
const ZONE = "UTC";
const TODAY = "2026-12-27";

type Thing = { id: string; start: EventTime; end: EventTime };

const at = (hour: number, minute: number, second: number): EventTime =>
  instant(Date.UTC(2026, 11, 27, hour, minute, second));

/** Three starts within one clock hour, all ending at 10:00: the last one is really first. */
const items: Thing[] = [
  { id: "0", start: at(9, 0, 50), end: at(10, 0, 0) },
  { id: "1", start: at(9, 0, 10), end: at(10, 0, 0) },
  { id: "2", start: at(9, 0, 10), end: at(10, 0, 0) },
];
const keyOf = (x: Thing) => x.id;

const oneDay = () => agendaDays({ from: TODAY, days: 1, today: TODAY, zone: ZONE, zones, items, keyOf });

const oneMonth = () =>
  monthWeeks({
    month: "2026-12",
    weekStart: 0,
    today: TODAY,
    picked: null,
    zone: ZONE,
    zones,
    weekNumbers: false,
    items,
    keyOf,
    open: null,
  });

describe("appointments starting within one minute of each other", () => {
  it("orders the agenda by the true start, keeping equal starts in input order", () => {
    const rows = oneDay().days[0]!.rows;
    expect(rows.map((r) => r.key)).toEqual(["1", "2", "0"]);
    expect(rows.map((r) => r.startMinute)).toEqual([540, 540, 540]);
  });

  it("orders the month's day the same way", () => {
    const keys = oneMonth().weeks.flatMap((w) => w.pieces.map((p) => p.key));
    expect(keys).toEqual(["1", "2", "0"]);
  });
});
