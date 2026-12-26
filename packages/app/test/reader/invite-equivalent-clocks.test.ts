import { describe, expect, it } from "vitest";
import type { CalendarEventRecord, CalendarTime } from "@ohmail/wire";
import { unansweredChange } from "../../src/reader/invitation-change.js";
import type { InvitationLetterProps } from "../../src/reader/InvitationLetterCard.js";

/**
 * THE SAME APPOINTMENT IN TWO ZONES is not a change: Zurich 10:00 and London 09:00 on the same day
 * are one instant, and a stored copy written in another zone must not hide the saved answer.
 * The equal-times reading holds only for a single occurrence outside any series.
 */

const zoned = (zone: string, value: string): CalendarTime => ({ kind: "zoned", value, zone });
const instant = (value: string): CalendarTime => ({ kind: "instant", value });

function ask(proposed: CalendarTime, savedStart: CalendarTime, copyRepeat: { rules: string[] } | null) {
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
    repeat: copyRepeat,
  } as unknown as CalendarEventRecord;
  return unansweredChange(props, copy);
}

const zurichTen = zoned("Europe/Zurich", "20261226T100000");
const londonNine = zoned("Europe/London", "20261226T090000");

describe("an unanswered change whose times are the same appointment in another zone", () => {
  it("holds when the saved zone and the proposed zone name the same instant", () => {
    expect(ask(londonNine, zurichTen, null)).toBe(false);
  });

  it("holds when the same instant is written with and without seconds", () => {
    expect(ask(instant("20261226T090000Z"), instant("20261226T0900Z"), null)).toBe(false);
  });

  it("still changes when the proposed zone names a second later", () => {
    expect(ask(zoned("Europe/London", "20261226T090001"), zurichTen, null)).toBe(true);
  });

  it("still changes when either side is a weekly series at the two zone times", () => {
    expect(ask(londonNine, zurichTen, { rules: ["FREQ=WEEKLY"] })).toBe(true);
  });
});
