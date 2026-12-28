import { describe, it, expect } from "vitest";
import { parseIcsEvent } from "../src/ics.js";
import { icsWithDuration } from "./fixtures/invite-shapes.js";

/**
 * RFC 5545 letters are case insensitive, and some mailers write durations in mixed or lower case
 * (`pt1h30m`, `p2d`). The preview must keep the end of such invitations.
 */

describe("durations written in mixed or lower case", () => {
  it("a lower case time duration still gives the end", () => {
    const ev = parseIcsEvent(icsWithDuration("DTSTART:20261227T120000Z", `pt${1}H30m`));
    expect(ev, "the event was dropped").not.toBeNull();
    expect(ev!.end, "a lower case duration lost the end").not.toBeNull();
    expect(ev!.end!.epochMs).toBe(Date.UTC(2026, 11, 27, 13, 30));
  });

  it("a lower case days duration stays an all-day end", () => {
    const ev = parseIcsEvent(icsWithDuration("DTSTART:20261227", `p${2}d`));
    expect(ev, "the event was dropped").not.toBeNull();
    expect(ev!.end, "a lower case days duration lost the end").not.toBeNull();
    expect(ev!.end!.allDay).toBe(true);
    expect(ev!.end!.epochMs).toBe(Date.UTC(2026, 11, 29));
  });

  it("control: the upper case days duration is unchanged", () => {
    const ev = parseIcsEvent(icsWithDuration("DTSTART:20261227", `P${2}D`));
    expect(ev!.end!.allDay).toBe(true);
    expect(ev!.end!.epochMs).toBe(Date.UTC(2026, 11, 29));
  });
});