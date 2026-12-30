import { describe, expect, it } from "vitest";
import type { CalendarEventRecord } from "@ohmail/wire";
import { changeScopes } from "../../src/calendar/change-scopes.js";

const weekly = (start: CalendarEventRecord["start"]) =>
  ({
    status: "confirmed",
    start,
    repeat: { rules: ["FREQ=WEEKLY;COUNT=4"], excluded: [], added: [] },
  }) as unknown as CalendarEventRecord;

describe("what a change of a series may reach", () => {
  it("reaches the days from one on where a day has a moment", () => {
    const zoned = weekly({ kind: "zoned", value: "20261102T090000", zone: "Europe/Zurich" });
    expect(changeScopes(zoned, undefined, true)).toEqual(["occurrence", "following", "record"]);
    const wholeDay = weekly({ kind: "date", value: "20261102" });
    expect(changeScopes(wholeDay, undefined, true)).toEqual(["occurrence", "following", "record"]);
  });

  it("reaches one day or all of them where the series stands at a bare clock time", () => {
    const floating = weekly({ kind: "floating", value: "20261102T090000" });
    expect(changeScopes(floating, undefined, true)).toEqual(["occurrence", "record"]);
    expect(changeScopes(floating, undefined, false)).toEqual(["occurrence", "record"]);
  });
});
