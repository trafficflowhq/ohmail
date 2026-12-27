import { describe, expect, it } from "vitest";
import type { CalendarEventRecord, CalendarTime } from "@ohmail/wire";
import { sameTime, unansweredChange } from "../../src/reader/invitation-change.js";
import type { InvitationLetterProps } from "../../src/reader/InvitationLetterCard.js";

/**
 * THE SAME FLOATING CLOCK written in several forms — with and without seconds, with a trailing
 * zero fraction — names one wall time for the whole day, and the calendar core reads them as one.
 * A stored copy must therefore not read as an unanswered change.
 */

const floating = (value: string): CalendarTime => ({ kind: "floating", value });

function ask(proposed: CalendarTime, savedStart: CalendarTime) {
  const props = {
    invitation: { method: "REQUEST", answer: null, sequence: 1, recurrenceId: "" },
    start: proposed,
    end: null,
    repeat: null,
    copyable: true,
  } as unknown as InvitationLetterProps;
  const copy = {
    sequence: 1,
    recurrenceId: "",
    start: savedStart,
    end: null,
    repeat: null,
  } as unknown as CalendarEventRecord;
  return unansweredChange(props, copy);
}

const storedTenThirty = floating("20261227T103000");

describe("the same floating meeting time in an invitation without a time zone", () => {
  it("holds for a clock written without seconds", () => {
    expect(sameTime(storedTenThirty, floating("20261227T1030"))).toBe(true);
  });

  it("holds for a clock written with a trailing zero fraction", () => {
    expect(sameTime(storedTenThirty, floating("20261227T103000.000"))).toBe(true);
  });

  it("reports no unanswered change for both equal writings", () => {
    expect(ask(floating("20261227T1030"), storedTenThirty)).toBe(false);
    expect(ask(floating("20261227T103000.000"), storedTenThirty)).toBe(false);
  });

  it("still changes when the proposed floating clock is a second later", () => {
    expect(sameTime(storedTenThirty, floating("20261227T103001"))).toBe(false);
    expect(ask(floating("20261227T103001"), storedTenThirty)).toBe(true);
  });
});
