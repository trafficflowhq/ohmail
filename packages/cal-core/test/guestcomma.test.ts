/** A name carried unquoted with a comma in it stays whole: one display string, not cut at the comma. */
import { describe, expect, it } from "vitest";
import { formatContentLine, parseContentLine } from "../src/ical/lines.js";
import { eventOf } from "../src/ical/event.js";

function event(line: string) {
  const parsed = parseContentLine(line);
  expect(parsed).not.toBeNull();
  expect(formatContentLine(parsed!)).toBe(line);
  return eventOf({ name: "VEVENT", properties: [parsed!], components: [] });
}

describe("a CN with an unquoted comma", () => {
  it("keeps the full organizer name", () => {
    expect(event("ORGANIZER;CN=Roth, Sam:urn:uuid:one").organizer?.name).toBe("Roth, Sam");
  });

  it("keeps the full attendee name before a following parameter", () => {
    const e = event("ATTENDEE;CN=Lee, Jo, Jr.;ROLE=REQ-PARTICIPANT:urn:uuid:two");
    expect(e.attendees[0]?.name).toBe("Lee, Jo, Jr.");
    expect(e.attendees[0]?.role).toBe("REQ-PARTICIPANT");
  });

  it("still takes the quoted name behind a blank first CN", () => {
    expect(event('ORGANIZER;CN=;cn="Roth, Sam":urn:uuid:one').organizer?.name).toBe("Roth, Sam");
  });
});
