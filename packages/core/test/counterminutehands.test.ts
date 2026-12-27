import { describe, expect, it } from "vitest";
import { readLetterInvitation } from "../src/invitation-mail.js";
import type { CalendarPartText } from "../src/ics.js";

/**
 * A COUNTER or DECLINECOUNTER may spell its times to the minute, with no seconds. The proposal
 * keeps the interval, so the minute-shaped pair expands its seconds to :00 before it is read.
 */

function counter(start: string, end: string) {
  const text = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Test//EN", "METHOD:COUNTER", "BEGIN:VEVENT",
    "UID:trial", `DTSTART:${start}`, `DTEND:${end}`, "END:VEVENT", "END:VCALENDAR"].map((l) => `${l}\r\n`).join("");
  const part: CalendarPartText = { id: "1", contentType: "text/calendar; method=COUNTER", text };
  return readLetterInvitation([part])?.proposal ?? null;
}

describe("a proposed interval whose invitation omits seconds", () => {
  it("keeps a minute-shaped UTC pair as an instant proposal", () => {
    expect(counter("20261228T1000Z", "20261228T1045Z")).toEqual({
      start: { kind: "instant", value: "20261228T100000Z" },
      end: { kind: "instant", value: "20261228T104500Z" },
    });
  });

  it("keeps a minute-shaped floating pair as a floating proposal", () => {
    expect(counter("20261228T1000", "20261228T1045")).toEqual({
      start: { kind: "floating", value: "20261228T100000" },
      end: { kind: "floating", value: "20261228T104500" },
    });
  });

  it("leaves a pair that names seconds alone", () => {
    expect(counter("20261228T100009Z", "20261228T104509Z")).toEqual({
      start: { kind: "instant", value: "20261228T100009Z" },
      end: { kind: "instant", value: "20261228T104509Z" },
    });
  });
});