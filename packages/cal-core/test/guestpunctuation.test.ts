/** A quoted guest name whose comma is escaped reads as one display name without the stray backslash, and its line writes back as it was read. */
import { describe, expect, it } from "vitest";
import { formatContentLine, paramOf, parseContentLine } from "../src/ical/lines.js";

describe("a quoted guest name with an escaped comma", () => {
  const cases = [
    { line: String.raw`ATTENDEE;CN="Keller\, Mia":urn:uuid:1`, name: "Keller, Mia", who: "attendee" },
    { line: String.raw`ORGANIZER;CN="Roth\, Sam":urn:uuid:2`, name: "Roth, Sam", who: "organizer" },
  ];
  for (const c of cases) {
    it(`reads the ${c.who}'s quoted escaped name clean of the escaping slash`, () => {
      const p = parseContentLine(c.line)!;
      expect(paramOf(p, "CN")).toBe(c.name);
      expect(formatContentLine(p)).toBe(c.line);
    });
  }

  it("keeps a plainly quoted name and its line byte for byte", () => {
    const line = String.raw`ATTENDEE;CN="Keller, Mia":urn:uuid:1`;
    const p = parseContentLine(line)!;
    expect(paramOf(p, "CN")).toBe("Keller, Mia");
    expect(formatContentLine(p)).toBe(line);
  });
});
