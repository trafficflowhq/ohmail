/** An answer word written blank or bare first must not blind the filled one that follows on the same line. */
import { describe, expect, it } from "vitest";
import { formatContentLine, parseContentLine } from "../src/ical/lines.js";
import { eventOf } from "../src/ical/event.js";

function event(line: string) {
  const parsed = parseContentLine(line);
  expect(parsed).not.toBeNull();
  expect(formatContentLine(parsed!)).toBe(line);
  return eventOf({ name: "VEVENT", properties: [parsed!], components: [] });
}

describe("optional guests and rooms stay distinct", () => {
  it("takes the filled role after a blank first one", () => {
    expect(event("ATTENDEE;ROLE=;role=OPT-PARTICIPANT:urn:uuid:one").attendees[0]?.role).toBe(
      "OPT-PARTICIPANT",
    );
  });

  it("takes the filled kind after a bare first one", () => {
    expect(event("ATTENDEE;CUTYPE;CUTYPE=ROOM:urn:uuid:two").attendees[0]?.kind).toBe("ROOM");
  });

  it("keeps the first filled role when a later one follows", () => {
    expect(event("ATTENDEE;ROLE=REQ-PARTICIPANT;ROLE=OPT-PARTICIPANT:urn:uuid:one").attendees[0]?.role).toBe(
      "REQ-PARTICIPANT",
    );
  });
});
