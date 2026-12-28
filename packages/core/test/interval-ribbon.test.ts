import { describe, expect, it } from "vitest";
import { readLetterInvitation } from "../src/invitation-mail.js";
import type { CalendarPartText } from "../src/ics.js";

/**
 * A counter with a duration the walk cannot parse as written (empty, junk) may still carry a later
 * parseable DURATION line. The proposal keeps the interval, so a DURATION before the good one does
 * not hide it; the first parseable length is the one the interval grows from.
 */

function proposal(extra: string[]) {
  const text = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Test//EN", "METHOD:COUNTER", "BEGIN:VEVENT",
    "UID:trial", "SUMMARY:Lunch", "DTSTART:20261228T100000Z", ...extra,
    "END:VEVENT", "END:VCALENDAR"].map((l) => `${l}\r\n`).join("");
  const part: CalendarPartText = { id: "1", contentType: "text/calendar; method=COUNTER", text };
  return readLetterInvitation([part])?.proposal ?? null;
}

describe("a proposal whose interval comes from a duration the first lines cannot spell", () => {
  it("takes a DURATION after an empty one", () => {
    expect(proposal(["DURATION:", "DURATION:PT45M"])).toEqual({
      start: { kind: "instant", value: "20261228T100000Z" },
      end: { kind: "instant", value: "20261228T104500Z" },
    });
  });

  it("takes a DURATION after an unparseable one", () => {
    expect(proposal(["DURATION:junk", "DURATION:PT45M"])).toEqual({
      start: { kind: "instant", value: "20261228T100000Z" },
      end: { kind: "instant", value: "20261228T104500Z" },
    });
  });

  it("keeps the first parseable length when a later one disagrees", () => {
    expect(proposal(["DURATION:PT20M", "DURATION:PT45M"])).toEqual({
      start: { kind: "instant", value: "20261228T100000Z" },
      end: { kind: "instant", value: "20261228T102000Z" },
    });
  });
});