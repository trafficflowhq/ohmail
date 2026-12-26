/** A calendar attachment whose first CN parameter is blank or bare: the name is recovered from the next one that has it. */
import { describe, expect, it } from "vitest";
import { formatContentLine, parseContentLine } from "../src/ical/lines.js";
import { eventOf } from "../src/ical/event.js";

function organizerName(line: string): string | null | undefined {
  const parsed = parseContentLine(line);
  expect(parsed).not.toBeNull();
  expect(formatContentLine(parsed!)).toBe(line);
  return eventOf({ name: "VEVENT", properties: [parsed!], components: [] }).organizer?.name;
}

describe("an organizer name behind an empty or bare first CN", () => {
  it("takes the quoted name of the second CN when the first is empty", () => {
    expect(organizerName('ORGANIZER;CN=;cn="Roth, Sam":urn:uuid:one')).toBe("Roth, Sam");
  });

  it("takes the name of the second CN when the first is bare", () => {
    expect(organizerName("ORGANIZER;CN;CN=Lee:urn:uuid:one")).toBe("Lee");
  });

  it("keeps the first CN when it has a name", () => {
    expect(organizerName("ORGANIZER;CN=Pat;CN=Lee:urn:uuid:one")).toBe("Pat");
  });
});
