import { describe, expect, it } from "vitest";
import type { CalendarEventRecord, CalendarTime } from "@ohmail/wire";
import { unansweredChange } from "../../src/reader/invitation-change.js";
import type { InvitationLetterProps } from "../../src/reader/InvitationLetterCard.js";

/**
 * A saved rule that only adds WKST=SU to a plain weekly or monthly repeat describes the same series: a week
 * start of Sunday cannot move week numbers, alternate weeks or positions inside the week. A stride or several
 * weekdays can span weeks, so there the difference stays a change.
 */

const instant = (value: string): CalendarTime => ({ kind: "instant", value });

function ask(repeat: string | null, copyRepeat: string[] | null) {
  const props = {
    invitation: { method: "REQUEST", answer: null, sequence: 1, recurrenceId: "" },
    start: instant("20270111T090000Z"),
    end: null,
    repeat,
    copyable: true,
  } as unknown as InvitationLetterProps;
  const copy = {
    sequence: 1,
    recurrenceId: "",
    start: instant("20270111T090000Z"),
    end: null,
    repeat: copyRepeat ? { rules: copyRepeat } : null,
  } as unknown as CalendarEventRecord;
  return unansweredChange(props, copy);
}

describe("a week start added alone", () => {
  it("holds for a weekly Monday when the saved rule says week start Sunday", () => {
    expect(ask("FREQ=WEEKLY;BYDAY=MO", ["FREQ=WEEKLY;BYDAY=MO;WKST=SU"])).toBe(false);
  });

  it("holds for a monthly second Monday when the saved rule says week start Sunday", () => {
    expect(ask("FREQ=MONTHLY;BYDAY=2MO", ["FREQ=MONTHLY;BYDAY=2MO;WKST=SU"])).toBe(false);
  });

  it("still changes when the stride spans weeks and week start differs", () => {
    expect(ask("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU", ["FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU;WKST=SU"])).toBe(
      true,
    );
  });
});
