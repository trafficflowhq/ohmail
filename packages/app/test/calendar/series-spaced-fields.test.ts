import { describe, expect, it } from "vitest";
import type { CalendarEventRecord } from "@ohmail/app-logic/calendar";
import { patchOnScope } from "../../src/calendar/edit-draft.js";

const date = (value: string) => ({ kind: "date", value }) as const;

function seriesWith(rules: readonly string[]): CalendarEventRecord {
  return {
    start: date("20270115"),
    end: date("20270116"),
    repeat: { rules, added: [], excluded: [] },
  } as unknown as CalendarEventRecord;
}

const moveTo = (start: string, end: string) => ({ start: date(start), end: date(end) });

describe("a repeat imported with spaces around the equals signs", () => {
  it("moves the dates of a yearly rule written with spaces", () => {
    const series = seriesWith(["FREQ=YEARLY;BYMONTH = 1;BYMONTHDAY = 15;COUNT=3"]);
    const scope = { kind: "following", at: String(Date.UTC(2027, 0, 15)), newEventId: "next" } as const;
    expect(patchOnScope(moveTo("20270216", "20270217"), scope, series, series)?.repeat).toBe(
      "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=16;COUNT=3",
    );
  });

  it("moves a spaced UNTIL with a monthly shift", () => {
    const series = seriesWith(["FREQ=MONTHLY;BYMONTHDAY=15;UNTIL = 20270315"]);
    const scope = { kind: "following", at: String(Date.UTC(2027, 0, 15)), newEventId: "next" } as const;
    expect(patchOnScope(moveTo("20270116", "20270117"), scope, series, series)?.repeat).toBe(
      "FREQ=MONTHLY;BYMONTHDAY=16;UNTIL=20270316",
    );
  });

  it("moves a compact UNTIL the same way", () => {
    const series = seriesWith(["FREQ=MONTHLY;BYMONTHDAY=15;UNTIL=20270315"]);
    const scope = { kind: "following", at: String(Date.UTC(2027, 0, 15)), newEventId: "next" } as const;
    expect(patchOnScope(moveTo("20270116", "20270117"), scope, series, series)?.repeat).toBe(
      "FREQ=MONTHLY;BYMONTHDAY=16;UNTIL=20270316",
    );
  });
});
