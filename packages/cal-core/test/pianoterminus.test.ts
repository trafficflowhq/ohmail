/**
 * An export whose END:VCALENDAR line carries one stray NUL terminator still reads; a NUL with more
 * text after it, or on any other component's end, is still refused.
 */
import { describe, expect, it } from "vitest";
import { readCalendar } from "../src/ical/calendar.js";
import { DEFAULT_LIMITS } from "../src/limits.js";

const body =
  "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:lesson\r\nDTSTART:20261229T100000Z\r\nSUMMARY:Piano\r\nEND:VEVENT\r\n";

describe("an export closed with a NUL terminator", () => {
  it.each([
    ["without a final CRLF", `${body}END:VCALENDAR\u0000`],
    ["with a final CRLF", `${body}END:VCALENDAR\u0000\r\n`],
  ])("reads whole %s", (_name, source) => {
    const result = readCalendar(source, DEFAULT_LIMITS);
    expect(result).toMatchObject({ ok: true, dropped: [] });
    if (!result.ok) return;
    expect(result.calendar.events.length).toBe(1);
    expect(result.calendar.events[0]!.uid).toBe("lesson");
    expect(result.calendar.events[0]!.summary).toBe("Piano");
  });

  it("keeps the ordinary close whole", () => {
    const result = readCalendar(`${body}END:VCALENDAR\r\n`, DEFAULT_LIMITS);
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(result.calendar.events[0]!.summary).toBe("Piano");
  });

  it.each(["tail", " "])("refuses a NUL that is not the last character of the line: %j after it", (after) => {
    expect(readCalendar(`${body}END:VCALENDAR\u0000${after}\r\n`, DEFAULT_LIMITS)).toEqual({
      ok: false,
      reason: "unbalanced",
    });
  });
});
