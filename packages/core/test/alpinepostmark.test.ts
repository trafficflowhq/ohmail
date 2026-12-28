/**
 * An invitation that repeats an empty parameter before the real value: the empty first entry
 * must not win. A duplicated TZID must resolve, a duplicated CN must name someone.
 */
import { describe, expect, it } from "vitest";
import { parseContentLine, parseIcsEvent } from "../src/ics.js";

describe("a repeated empty parameter yields to the filled one", () => {
  it("reads the zone and the name when the first entry is empty", () => {
    const text = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "SUMMARY:Team",
      "DTSTART;TZID=;tzid=Europe/Zurich:20261228T090000",
      "ORGANIZER;CN=;cn=Lee:mailto:lee@example.org",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\n");
    const ev = parseIcsEvent(text);
    expect(ev).not.toBeNull();
    expect(ev!.start.tzid).toBe("Europe/Zurich");
    expect(ev!.start.epochMs).toBe(1798444800000);
    expect(ev!.organizer?.name).toBe("Lee");
  });

  it("keeps the first filled value when both entries carry one", () => {
    const text = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "SUMMARY:Team",
      "DTSTART;TZID=Europe/Zurich;TZID=Europe/London:20261228T090000",
      "ORGANIZER;CN=Lee;cn=Sam:mailto:lee@example.org",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\n");
    const ev = parseIcsEvent(text);
    expect(ev).not.toBeNull();
    expect(ev!.start.tzid).toBe("Europe/Zurich");
    expect(ev!.organizer?.name).toBe("Lee");
  });

  it("keeps the empty entry for every other key, including an empty first one", () => {
    const line = parseContentLine("ATTENDEE;PARTSTAT=;PARTSTAT=ACCEPTED:urn:a");
    expect(line).not.toBeNull();
    expect(line!.params.get("PARTSTAT")).toBe("");
  });
});