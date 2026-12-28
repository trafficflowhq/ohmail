/**
 * Google may fold a long rule with a bare carriage return, and end a line with one. A bare CR ends a
 * line like any other; a line break with one space or tab after it is a fold and stays one line.
 */
import { intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { convertEvent } from "../src/google/convert.js";

const raw = {
  id: "one",
  iCalUID: "one",
  start: { date: "2027-01-04" },
  end: { date: "2027-01-05" },
};
const zones = intlZones();
const now = Date.UTC(2027, 0, 1);
const kept = {
  kind: "item",
  item: {
    kind: "upsert",
    event: {
      rules: [{ rule: { freq: "WEEKLY", count: 4 } }],
      excluded: [{ kind: "date", year: 2027, month: 1, day: 11 }],
    },
  },
};

describe("recurrence lines Google folds with a bare carriage return", () => {
  it("keeps the weekly rule and the excluded day when the rule folds after a bare carriage return", () => {
    expect(
      convertEvent(
        { ...raw, recurrence: ["RRULE:FREQ=WEEKLY;\r COUNT=4", "EXDATE;VALUE=DATE:20270111"] },
        zones,
        now,
      ),
    ).toMatchObject(kept);
  });

  it("keeps the weekly rule and the excluded day when the exclusion ends with a bare carriage return", () => {
    expect(
      convertEvent(
        { ...raw, recurrence: ["RRULE:FREQ=WEEKLY;COUNT=4", "EXDATE;VALUE=DATE:20270111\r"] },
        zones,
        now,
      ),
    ).toMatchObject(kept);
  });

  it("refuses a bare carriage return with no fold space as unreadable", () => {
    expect(
      convertEvent({ ...raw, recurrence: ["RRULE:FREQ=WEEKLY\rEXDATE;VALUE=DATE:20270111"] }, zones, now),
    ).toMatchObject({ kind: "left", left: { reason: "unreadable" } });
  });
});
