/** A CN whose surname piece is empty still keeps the given name that follows. */
import { describe, expect, it } from "vitest";
import { formatContentLine, parseContentLine } from "../src/ical/lines.js";
import { eventOf } from "../src/ical/event.js";

function event(line: string) {
  const parsed = parseContentLine(line);
  expect(parsed).not.toBeNull();
  expect(formatContentLine(parsed!)).toBe(line);
  return eventOf({ name: "VEVENT", properties: [parsed!], components: [] });
}

describe("a CN with an empty first piece", () => {
  it("keeps the attendee's given name", () => {
    expect(event("ATTENDEE;CN=, Mara:urn:uuid:one").attendees[0]?.name).toBe("Mara");
  });

  it("keeps the organizer name after a whitespace-only first piece", () => {
    expect(event("ORGANIZER;CN= , Jo, Jr.:urn:uuid:two").organizer?.name).toBe("Jo, Jr.");
  });

  it("takes a whole later CN over a blank first one", () => {
    expect(event("ATTENDEE;CN=, Mara;CN=Roth, Mara:urn:uuid:one").attendees[0]?.name).toBe("Roth, Mara");
  });
});
