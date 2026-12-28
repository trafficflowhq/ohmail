/** A clock ending at midnight keeps hour 24: it rolls to the next midnight instead of failing. */
import { describe, expect, it } from "vitest";
import { parseDateTime, parsePeriod } from "../src/ical/values.js";

describe("a clock ending at midnight", () => {
  it("reads a period ending at 24 like the following midnight", () => {
    const late = parsePeriod("20261231T230000Z/20261231T240000Z");
    const next = parsePeriod("20261231T230000Z/20270101T000000Z");
    expect(late).not.toBeNull();
    expect(next).not.toBeNull();
    expect(late!.end).toEqual(next!.end);
    expect(late!.end!.utc).toBe(true);
  });

  it("rolls hour 24 to the next midnight with its offset or without one", () => {
    expect(parseDateTime("20261231T2400+0130")).toEqual(parseDateTime("20261231T223000Z"));
    const floating = parseDateTime("20261231T240000");
    expect(floating).toEqual(parseDateTime("20270101T000000"));
    expect(floating!.utc).toBe(false);
    expect(floating!.wall).toEqual({ year: 2027, month: 1, day: 1, hour: 0, minute: 0, second: 0 });
  });

  it("takes no later hour and no nonzero component at hour 24", () => {
    expect(parseDateTime("20261231T240001")).toBeNull();
    expect(parseDateTime("20261231T250000")).toBeNull();
  });
});
