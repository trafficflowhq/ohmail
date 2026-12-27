/** A guest name cut at an escaped comma comes back as one display name, and its line writes back as it was read. */
import { describe, expect, it } from "vitest";
import { formatContentLine, paramOf, parseContentLine } from "../src/ical/lines.js";

describe("a guest name cut at an escaped comma", () => {
  for (const name of ["ATTENDEE", "ORGANIZER"]) {
    it(`reads ${name}'s backslash-escaped name as one display name`, () => {
      const line = String.raw`${name};CN=Keller\, Mia:urn:uuid:1`;
      const p = parseContentLine(line)!;
      expect(paramOf(p, "CN")).toBe("Keller, Mia");
      expect(formatContentLine(p)).toBe(line);
    });
  }

  it("keeps a quoted name and its line byte for byte", () => {
    const line = `ATTENDEE;CN="Keller, Mia":urn:uuid:1`;
    const p = parseContentLine(line)!;
    expect(paramOf(p, "CN")).toBe("Keller, Mia");
    expect(formatContentLine(p)).toBe(line);
  });
});
