/**
 * Google may indent a recurrence line (" RRULE:...", "\tEXDATE:..."). The indent is not a reason to
 * drop the line: the rule and the excluded day are kept as if the line stood flush.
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

describe("recurrence lines Google indents", () => {
  it("keeps the weekly rule and the excluded day when the lines are indented", () => {
    expect(
      convertEvent(
        { ...raw, recurrence: [" RRULE:FREQ=WEEKLY;COUNT=4", "\tEXDATE;VALUE=DATE:20270111"] },
        zones,
        now,
      ),
    ).toMatchObject(kept);
  });

  it("refuses an indented exclusion whose zone name is too long, as it does a flush one", () => {
    for (const indent of ["", "\t"]) {
      const exdate = `${indent}EXDATE;TZID=${"Z".repeat(256)}:20270111`;
      const out = convertEvent(
        { ...raw, recurrence: [`${indent}RRULE:FREQ=WEEKLY;COUNT=4`, exdate] },
        zones,
        now,
      );
      expect(out).toMatchObject({ kind: "left", left: { reason: "zone_name_too_long" } });
    }
  });

  it("keeps the same rule and exclusion when the lines are not indented", () => {
    expect(
      convertEvent(
        { ...raw, recurrence: ["RRULE:FREQ=WEEKLY;COUNT=4", "EXDATE;VALUE=DATE:20270111"] },
        zones,
        now,
      ),
    ).toMatchObject(kept);
  });
});
