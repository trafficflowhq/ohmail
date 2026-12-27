/**
 * A series exported with one of a rule's fields written twice still reads as that series when
 * both writings say the same thing; a field written twice with different values stays unreadable.
 */
import { describe, expect, it } from "vitest";
import { parseRRule } from "../src/recur/rrule.js";

describe("one field of a rule written twice", () => {
  it("reads the rule when both writings say the same thing", () => {
    const base = "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO;COUNT=4";
    for (const suffix of [";INTERVAL=2", ";byday= MO", ";COUNT=4"]) {
      expect(parseRRule(base + suffix)).toMatchObject({
        freq: "WEEKLY",
        interval: 2,
        byDay: [{ ordinal: 0, weekday: "MO" }],
        count: 4,
      });
    }
  });

  it("refuses the field written twice with a different value", () => {
    expect(parseRRule("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO;COUNT=4;COUNT=5")).toBeNull();
  });
});
