import { describe, expect, it } from "vitest";
import type { CalendarEventRecord, CalendarTime } from "@ohmail/wire";
import { unansweredChange } from "../../src/reader/invitation-change.js";
import type { InvitationLetterProps } from "../../src/reader/InvitationLetterCard.js";

/**
 * Two invitations spelling the same second Monday differently (BYSETPOS plus weekday, or an ordinal weekday)
 * are one series, not a change. Only an ordinal weekday (or another part of the rule) is a change.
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

describe("the second Monday spelled two ways", () => {
  it("holds when one writes weekday plus position and the other an ordinal weekday", () => {
    expect(ask("FREQ=MONTHLY;BYDAY=MO;BYSETPOS=2", ["FREQ=MONTHLY;BYDAY=2MO"])).toBe(false);
  });

  it("holds when the same rule is written back with an ordinal weekday", () => {
    expect(ask("FREQ=MONTHLY;BYDAY=2MO", ["FREQ=MONTHLY;BYDAY=2MO"])).toBe(false);
  });

  it("still changes when the position differs", () => {
    expect(ask("FREQ=MONTHLY;BYDAY=MO;BYSETPOS=3", ["FREQ=MONTHLY;BYDAY=2MO"])).toBe(true);
  });
});
