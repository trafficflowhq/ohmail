/** Guest answers and the range word arrive with spaces around them; the words still count. */
import { describe, expect, it } from "vitest";
import { parseComponents } from "../src/ical/component.js";
import { eventOf } from "../src/ical/event.js";
import { DEFAULT_LIMITS } from "../src/limits.js";

function eventOfLines(lines: string[]) {
  const parsed = parseComponents(lines.join("\r\n") + "\r\n", DEFAULT_LIMITS);
  if (!parsed.ok) throw new Error(`the text was refused: ${parsed.reason}`);
  return eventOf(parsed.components[0]!);
}

describe("guest words with padding", () => {
  it("reads a padded partstat, rsvp, role, kind and range", () => {
    const view = eventOfLines([
      "BEGIN:VEVENT",
      "UID:x",
      "RECURRENCE-ID;RANGE= thisandfuture :20260520T120000Z",
      "ATTENDEE;PARTSTAT= accepted ;RSVP= true ;ROLE= chair ;CUTYPE= room :urn:x",
      "END:VEVENT",
    ]);
    expect(view.thisAndFuture).toBe(true);
    const guest = view.attendees[0]!;
    expect(guest.partstat).toBe("ACCEPTED");
    expect(guest.rsvp).toBe(true);
    expect(guest.role).toBe("CHAIR");
    expect(guest.kind).toBe("ROOM");
  });

  it("keeps a plain guest as written", () => {
    const view = eventOfLines(["BEGIN:VEVENT", "UID:x", "ATTENDEE;PARTSTAT=DECLINED:urn:x", "END:VEVENT"]);
    expect(view.thisAndFuture).toBe(false);
    const guest = view.attendees[0]!;
    expect(guest.partstat).toBe("DECLINED");
    expect(guest.rsvp).toBe(false);
  });
});
